import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { FileBlobs } from '../../adapters/storage/file-blobs.ts'
import { FileRecords } from '../../adapters/storage/file-records.ts'
import { headName, provenance, refName, toolName } from '../../core/block.ts'
import { createMessageBlock, decodeMessage } from '../../core/message.ts'
import { loadSeed } from '../../composition/seed.ts'
import { Machine, type MachineEvent } from '../../machine/machine.ts'
import type { Llm, LlmContext, LlmEvent } from '../../ports/llm.ts'

class ScriptedLlm implements Llm {
  readonly contexts: LlmContext[] = []
  private pass = 0

  async *generate(_config: never, context: LlmContext): AsyncIterable<LlmEvent> {
    this.contexts.push(context)
    this.pass += 1
    if (this.pass === 1) {
      yield { kind: 'text', text: 'artifact' }
      yield { kind: 'tool_start', id: 'one', name: 'sys_ref' }
      yield { kind: 'tool_input', id: 'one', fragment: '{"name":"answer"}' }
      yield { kind: 'tool_end', id: 'one' }
      return
    }
    yield { kind: 'text', text: 'done' }
  }
}

class CaptureLlm implements Llm {
  context: LlmContext | undefined

  async *generate(_config: never, context: LlmContext): AsyncIterable<LlmEvent> {
    this.context = context
    yield { kind: 'text', text: 'done' }
  }
}

class ThrowingLlm implements Llm {
  async *generate(): AsyncIterable<LlmEvent> {
    throw new Error('provider failed')
  }
}

class RepeatingFaultLlm implements Llm {
  passes = 0

  async *generate(): AsyncIterable<LlmEvent> {
    this.passes += 1
    yield { kind: 'tool_start', id: `repeat-${this.passes}`, name: 'sys_bind' }
    yield {
      kind: 'tool_input',
      id: `repeat-${this.passes}`,
      fragment: '{"key":"tools/demo","value":"","at":{"ref":"missing"}}',
    }
    yield { kind: 'tool_end', id: `repeat-${this.passes}` }
  }
}

test('boot keeps identity and operational guidance in separate prefix blocks', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'berry-v2-prefix-'))
  try {
    const seed = await loadSeed()
    const computerGuide = seed.prefix.find((entry) => entry.key === 'prefix/computer')
    assert.ok(computerGuide)
    const llm = new CaptureLlm()
    const machine = new Machine({
      records: new FileRecords(join(dir, 'records.jsonl')),
      blobs: new FileBlobs(join(dir, 'blobs')),
      llm,
    })
    const root = await machine.boot({
      llm: { model: { provider: 'test', model: 'capture' } },
      system: seed.identity,
      prefix: [{ key: computerGuide.key, text: '# Previous workspace guide' }],
    })
    assert.deepEqual(await machine.seedPrefix(root, [computerGuide]), [computerGuide.key])
    assert.deepEqual(await machine.seedPrefix(root, [computerGuide]), [])
    await machine.run(root)

    assert.ok(llm.context)
    assert.equal(llm.context.messages[0]?.role, 'system')
    assert.match(JSON.stringify(llm.context.messages[0]?.content), /You are Berry/)
    assert.equal(llm.context.messages[1]?.role, 'system')
    assert.match(JSON.stringify(llm.context.messages[1]?.content), /Working in the Computer workspace/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('scheduler reports a runtime fault and returns the Head to observable idle', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'berry-v2-scheduler-fault-'))
  try {
    const events: MachineEvent[] = []
    const machine = new Machine({
      records: new FileRecords(join(dir, 'records.jsonl')),
      blobs: new FileBlobs(join(dir, 'blobs')),
      llm: new ThrowingLlm(),
      observe: (event) => events.push(event),
    })
    const root = await machine.boot({ system: 'test', llm: { model: { provider: 'test', model: 'throwing' } } })
    machine.schedule(root)
    await machine.settled()

    assert.ok(events.some((event) => event.kind === 'fault' && event.fault.code === 'internal_fault'))
    const last = events.at(-1)
    assert.ok(last?.kind === 'status' && last.status === 'idle')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('scheduler fences an unchanged call after two identical terminal faults', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'berry-v2-repeated-fault-'))
  try {
    const events: MachineEvent[] = []
    const llm = new RepeatingFaultLlm()
    const machine = new Machine({
      records: new FileRecords(join(dir, 'records.jsonl')),
      blobs: new FileBlobs(join(dir, 'blobs')),
      llm,
      observe: (event) => events.push(event),
    })
    const root = await machine.boot({ system: 'test', llm: { model: { provider: 'test', model: 'repeat' } } })
    machine.schedule(root)
    await machine.settled()

    assert.equal(llm.passes, 3)
    assert.ok(events.some((event) => event.kind === 'fault' && event.fault.code === 'repeated_tool_fault'))
    const path = await machine.readPath(root)
    const calls = path.filter((block) => block.type === 'message'
      && block.provenance.kind === 'llm'
      && (block.payload as { role?: string }).role === 'tool_call')
    const results = path.filter((block) => block.type === 'message'
      && (block.payload as { role?: string; call?: string }).role === 'tool_result'
      && calls.some((call) => call.id === (block.payload as { call?: string }).call))
    assert.equal(calls.length, 2)
    assert.equal(results.length, 2)
    const last = events.at(-1)
    assert.ok(last?.kind === 'status' && last.status === 'idle')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('Machine lands FIFO input, pins default assistant, applies sys_ref and continues after its result', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'berry-v2-machine-'))
  try {
    const records = new FileRecords(join(dir, 'records.jsonl'))
    const llm = new ScriptedLlm()
    const machine = new Machine({
      records,
      blobs: new FileBlobs(join(dir, 'blobs')),
      llm,
    })
    const root = await machine.boot({
      system: 'test',
      llm: { model: { provider: 'test', model: 'scripted' } },
    })
    const input = createMessageBlock({ role: 'user', parts: [{ kind: 'text', text: 'hello' }] }, provenance('adapter', {}))
    await records.commit({ blocks: [input], applyRefs: [], headChanges: [] })
    await machine.enqueue(root, input.id)
    await machine.settled()

    const snapshot = await records.snapshot()
    const answer = await records.getRef(snapshot, refName('answer'))
    assert.ok(answer)
    const block = await records.getBlock(snapshot, answer.block)
    assert.equal((block!.payload as { role: string }).role, 'assistant')
    assert.equal(llm.contexts.length, 2)
    assert.ok(llm.contexts[0]!.messages.some((message) => message.role === 'user'))
    assert.ok(llm.contexts[1]!.messages.some((message) => message.role === 'tool_result'))
    assert.deepEqual((await records.getHead(snapshot, headName('root')))!.inputQueue, [])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('interrupt persists the epoch fence and terminalizes an unfinished pure call', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'berry-v2-interrupt-'))
  try {
    const records = new FileRecords(join(dir, 'records.jsonl'))
    const machine = new Machine({ records, blobs: new FileBlobs(join(dir, 'blobs')), llm: new ScriptedLlm() })
    const root = await machine.boot({ system: 'test', llm: { model: { provider: 'test', model: 'scripted' } } })
    const before = await records.snapshot()
    const head = (await records.getHead(before, root))!
    const call = createMessageBlock({
      role: 'tool_call',
      tool: toolName('sys_read'),
      input: { at: { block: head.tip } },
      targets: { at: head.tip },
    }, provenance('llm', {}), head.tip)
    await records.commit({
      blocks: [call],
      applyRefs: [],
      headChanges: [{
        name: root,
        advance: { expectedTip: head.tip, expectedEpoch: head.epoch, nextTip: call.id, dequeueCount: 0 },
      }],
    })

    await machine.interrupt(root)
    const after = await records.snapshot()
    const fenced = (await records.getHead(after, root))!
    assert.equal(fenced.epoch, head.epoch + 1)
    const result = decodeMessage((await records.getBlock(after, fenced.tip))!.payload)
    assert.equal(result.role, 'tool_result')
    if (result.role === 'tool_result') {
      assert.equal(result.call, call.id)
      assert.equal(result.status, 'cancelled')
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
