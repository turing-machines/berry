import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { FileBlobs } from '../../adapters/storage/file-blobs.ts'
import { FileRecords } from '../../adapters/storage/file-records.ts'
import { provenance, toolName } from '../../core/block.ts'
import { createMessageBlock, decodeMessage } from '../../core/message.ts'
import { createProcessBlock, processId } from '../../core/process.ts'
import { Machine } from '../../machine/machine.ts'
import type { Computer, Process } from '../../ports/computer.ts'
import type { Llm, LlmContext, LlmEvent } from '../../ports/llm.ts'

class EmptyLlm implements Llm {
  async *generate(_config: never, _context: LlmContext): AsyncIterable<LlmEvent> {}
}

test('recovery terminalizes a committed pure call before any later LLM pass', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'berry-v2-recover-call-'))
  try {
    const file = join(dir, 'records.jsonl')
    const records = new FileRecords(file)
    const machine = new Machine({ records, blobs: new FileBlobs(join(dir, 'blobs')), llm: new EmptyLlm() })
    const root = await machine.boot({ system: 'test', llm: { model: { provider: 'test', model: 'empty' } } })
    const snapshot = await records.snapshot()
    const head = (await records.getHead(snapshot, root))!
    const call = createMessageBlock({
      role: 'tool_call', tool: toolName('sys_read'), input: { at: { block: head.tip } }, targets: { at: head.tip },
    }, provenance('llm', {}), head.tip)
    await records.commit({
      blocks: [call], applyRefs: [],
      headChanges: [{ name: root, advance: { expectedTip: head.tip, expectedEpoch: head.epoch, nextTip: call.id, dequeueCount: 0 } }],
    })

    const recovered = new Machine({
      records: new FileRecords(file),
      blobs: new FileBlobs(join(dir, 'blobs')),
      llm: new EmptyLlm(),
    })
    await recovered.recover()
    await recovered.settled()

    const after = await recovered.records.snapshot()
    const tip = (await recovered.records.getHead(after, root))!.tip
    const result = decodeMessage((await recovered.records.getBlock(after, tip))!.payload)
    assert.equal(result.role, 'tool_result')
    if (result.role === 'tool_result') assert.equal(result.status, 'cancelled')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('recovery preserves the exact fault of an inert call that failed admission', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'berry-v2-recover-inert-call-'))
  try {
    const file = join(dir, 'records.jsonl')
    const records = new FileRecords(file)
    const machine = new Machine({ records, blobs: new FileBlobs(join(dir, 'blobs')), llm: new EmptyLlm() })
    const root = await machine.boot({ system: 'test', llm: { model: { provider: 'test', model: 'empty' } } })
    const snapshot = await records.snapshot()
    const head = (await records.getHead(snapshot, root))!
    const call = createMessageBlock({
      role: 'tool_call',
      tool: toolName('missing'),
      input: { value: 1 },
      targets: null,
      fault: { code: 'tool_unavailable', detail: { tool: 'missing' } },
    }, provenance('llm', {}), head.tip)
    await records.commit({
      blocks: [call],
      applyRefs: [],
      headChanges: [{ name: root, advance: { expectedTip: head.tip, expectedEpoch: head.epoch, nextTip: call.id, dequeueCount: 0 } }],
    })

    const recovered = new Machine({
      records: new FileRecords(file),
      blobs: new FileBlobs(join(dir, 'blobs')),
      llm: new EmptyLlm(),
    })
    await recovered.recover()
    await recovered.settled()

    const after = await recovered.records.snapshot()
    const tip = (await recovered.records.getHead(after, root))!.tip
    const result = decodeMessage((await recovered.records.getBlock(after, tip))!.payload)
    if (result.role !== 'tool_result' || result.status === 'ok') assert.fail('expected failed tool result')
    assert.equal(result.status, 'fault')
    assert.deepEqual(result.fault, { code: 'tool_unavailable', detail: { tool: 'missing' } })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('recovery continues after an LLM tool result and ignores a malformed historical tool binding', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'berry-v2-recover-binding-'))
  try {
    const file = join(dir, 'records.jsonl')
    const records = new FileRecords(file)
    const initial = new Machine({ records, blobs: new FileBlobs(join(dir, 'blobs')), llm: new EmptyLlm() })
    const root = await initial.boot({ system: 'test', llm: { model: { provider: 'test', model: 'recover-binding' } } })
    const snapshot = await records.snapshot()
    const head = (await records.getHead(snapshot, root))!
    const binding = {
      key: 'tools/broken',
      value: { at: { ref: 'tool/broken' }, description: 'broken', input: { type: 'object' } },
    }
    const call = createMessageBlock({
      role: 'tool_call', tool: toolName('sys_bind'), input: binding, targets: {},
    }, provenance('llm', {}), head.tip)
    const result = createMessageBlock(decodeMessage({
      role: 'tool_result', call: call.id, status: 'ok', binding,
    }), provenance('machine', {}), call.id)
    await records.commit({
      blocks: [call, result], applyRefs: [],
      headChanges: [{ name: root, advance: { expectedTip: head.tip, expectedEpoch: head.epoch, nextTip: result.id, dequeueCount: 0 } }],
    })

    const llm = new NoticeLlm()
    const recovered = new Machine({
      records: new FileRecords(file), blobs: new FileBlobs(join(dir, 'blobs')), llm,
    })
    await recovered.recover()
    await recovered.settled()

    assert.ok(llm.context)
    assert.match(JSON.stringify(llm.context), /binding_fault/)
    assert.doesNotMatch(JSON.stringify(llm.context.tools), /broken/)
    const after = await recovered.records.snapshot()
    const tip = (await recovered.records.getHead(after, root))!.tip
    const answer = decodeMessage((await recovered.records.getBlock(after, tip))!.payload)
    assert.equal(answer.role, 'assistant')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('recovery records lost for an unrecoverable persistent process and never fabricates exit', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'berry-v2-recover-process-'))
  try {
    const file = join(dir, 'records.jsonl')
    const records = new FileRecords(file)
    const machine = new Machine({ records, blobs: new FileBlobs(join(dir, 'blobs')), llm: new EmptyLlm() })
    const root = await machine.boot({ system: 'test', llm: { model: { provider: 'test', model: 'empty' } } })
    const snapshot = await records.snapshot()
    const head = (await records.getHead(snapshot, root))!
    const program = createMessageBlock({ role: 'assistant', parts: [{ kind: 'text', text: '#!/bin/sh\nexit 0' }] }, provenance('llm', {}), head.tip)
    const call = createMessageBlock({
      role: 'tool_call', tool: toolName('sys_exec'), input: { at: { block: program.id } }, targets: { at: program.id },
    }, provenance('llm', {}), program.id)
    const id = processId(root, call.id)
    const result = createMessageBlock(decodeMessage({
      role: 'tool_result', call: call.id, status: 'ok', process: id,
    }), provenance('machine', {}), call.id)
    await records.commit({
      blocks: [program, call, result], applyRefs: [],
      headChanges: [{ name: root, advance: { expectedTip: head.tip, expectedEpoch: head.epoch, nextTip: result.id, dequeueCount: 0 } }],
    })

    const recovered = new Machine({
      records: new FileRecords(file),
      blobs: new FileBlobs(join(dir, 'blobs')),
      llm: new EmptyLlm(),
    })
    await recovered.recover()
    await recovered.settled()

    const after = await recovered.records.snapshot()
    const queue = (await recovered.records.getHead(after, root))!.inputQueue
    assert.equal(queue.length, 1)
    const terminal = (await recovered.records.getBlock(after, queue[0]!))!.payload as { event: string }
    assert.equal(terminal.event, 'lost')
    assert.notEqual(terminal.event, 'exit')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('recovery settles a committed stop from its durable exit without replaying Computer', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'berry-v2-recover-stop-'))
  try {
    const file = join(dir, 'records.jsonl')
    const records = new FileRecords(file)
    const initial = new Machine({ records, blobs: new FileBlobs(join(dir, 'blobs')), llm: new EmptyLlm() })
    const root = await initial.boot({ system: 'test', llm: { model: { provider: 'test', model: 'empty' } } })
    const snapshot = await records.snapshot()
    const head = (await records.getHead(snapshot, root))!
    const program = createMessageBlock({
      role: 'assistant', parts: [{ kind: 'text', text: '#!/bin/sh\nexit 0' }],
    }, provenance('llm', {}), head.tip)
    const launch = createMessageBlock({
      role: 'tool_call', tool: toolName('sys_exec'), input: { at: { block: program.id } }, targets: { at: program.id },
    }, provenance('llm', {}), program.id)
    const id = processId(root, launch.id)
    const launched = createMessageBlock(decodeMessage({
      role: 'tool_result', call: launch.id, status: 'ok', process: id,
    }), provenance('machine', {}), launch.id)
    const stop = createMessageBlock({
      role: 'tool_call', tool: toolName('sys_stop'), input: { process: id }, targets: {},
    }, provenance('llm', {}), launched.id)
    const exit = createProcessBlock({ process: id, event: 'exit', code: 0, signal: null }, provenance('process', {}))
    await records.commit({
      blocks: [program, launch, launched, stop, exit],
      applyRefs: [],
      headChanges: [{
        name: root,
        advance: { expectedTip: head.tip, expectedEpoch: head.epoch, nextTip: stop.id, dequeueCount: 0 },
        enqueue: [exit.id],
      }],
    })

    const computer = new NoReplayComputer()
    const recovered = new Machine({
      records: new FileRecords(file),
      blobs: new FileBlobs(join(dir, 'blobs')),
      llm: new EmptyLlm(),
      computer,
    })
    await recovered.recover()
    await recovered.settled()

    const after = await recovered.records.snapshot()
    const tip = (await recovered.records.getHead(after, root))!.tip
    const result = decodeMessage((await recovered.records.getBlock(after, tip))!.payload)
    assert.ok(result.role === 'tool_result' && result.status === 'ok')
    if (result.role === 'tool_result' && result.status === 'ok') assert.equal(result.stopped, id)
    assert.equal(computer.execs, 0)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('recovery marks an unreconciled Computer call indeterminate and never replays it', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'berry-v2-recover-effect-'))
  try {
    const file = join(dir, 'records.jsonl')
    const records = new FileRecords(file)
    const initial = new Machine({ records, blobs: new FileBlobs(join(dir, 'blobs')), llm: new EmptyLlm() })
    const root = await initial.boot({ system: 'test', llm: { model: { provider: 'test', model: 'empty' } } })
    const snapshot = await records.snapshot()
    const head = (await records.getHead(snapshot, root))!
    const call = createMessageBlock({
      role: 'tool_call', tool: toolName('sys_exec'), input: { at: { block: head.tip } }, targets: { at: head.tip },
    }, provenance('llm', {}), head.tip)
    await records.commit({
      blocks: [call], applyRefs: [],
      headChanges: [{ name: root, advance: { expectedTip: head.tip, expectedEpoch: head.epoch, nextTip: call.id, dequeueCount: 0 } }],
    })
    const computer = new NoReplayComputer()
    const recovered = new Machine({
      records: new FileRecords(file), blobs: new FileBlobs(join(dir, 'blobs')), llm: new EmptyLlm(), computer,
    })
    await recovered.recover()
    await recovered.settled()

    const after = await recovered.records.snapshot()
    const tip = (await recovered.records.getHead(after, root))!.tip
    const result = decodeMessage((await recovered.records.getBlock(after, tip))!.payload)
    assert.ok(result.role === 'tool_result' && result.call === call.id)
    assert.equal(result.status, 'indeterminate')
    assert.equal(computer.execs, 0)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

class NoReplayComputer implements Computer {
  execs = 0

  async exec(): Promise<Process> {
    this.execs += 1
    throw new Error('must not replay')
  }
}

class NoticeLlm implements Llm {
  context: LlmContext | undefined

  async *generate(_config: never, context: LlmContext): AsyncIterable<LlmEvent> {
    this.context = context
    yield { kind: 'text', text: 'binding fault handled' }
  }
}
