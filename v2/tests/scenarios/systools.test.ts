import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { FileBlobs } from '../../adapters/storage/file-blobs.ts'
import { FileRecords } from '../../adapters/storage/file-records.ts'
import { headName, provenance, refName } from '../../core/block.ts'
import { foldBindings } from '../../core/binding.ts'
import { projectTools } from '../../core/binding-view.ts'
import { createMessageBlock, decodeMessage } from '../../core/message.ts'
import { Machine } from '../../machine/machine.ts'
import type { Llm, LlmContext, LlmEvent } from '../../ports/llm.ts'

test('the initial waist contains exactly nine orthogonal systool contracts', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'berry-v2-systool-table-'))
  try {
    const machine = new Machine({
      records: new FileRecords(join(dir, 'records.jsonl')),
      blobs: new FileBlobs(join(dir, 'blobs')),
      llm: new EmptyLlm(),
    })
    assert.deepEqual(
      machine.table.contracts().map((contract) => [contract.name, contract.success]),
      [
        ['sys_read', 'parts'],
        ['sys_ref', 'ref'],
        ['sys_bind', 'binding'],
        ['sys_run', 'head'],
        ['sys_exec', 'process'],
        ['sys_send', 'enqueued'],
        ['sys_stdin', 'written'],
        ['sys_close', 'closed'],
        ['sys_stop', 'stopped'],
      ],
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('systool requirements hide Computer operations when composition supplies no Computer', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'berry-v2-systool-requirements-'))
  try {
    const machine = new Machine({
      records: new FileRecords(join(dir, 'records.jsonl')),
      blobs: new FileBlobs(join(dir, 'blobs')),
      llm: new EmptyLlm(),
    })
    const root = await machine.boot({ system: 'test', llm: { model: { provider: 'test', model: 'requirements' } } })
    const path = await machine.readPath(root)
    const bindings = foldBindings(path, (id) => path.find((block) => block.id === id))
    assert.deepEqual(projectTools(bindings).bindings.map((entry) => entry.kind === 'sys' ? entry.name : entry.tool.name), [
      'sys_bind', 'sys_close', 'sys_read', 'sys_ref', 'sys_run', 'sys_send',
    ])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a call that fails admission remains pinned as inert targets null and settles as a fault', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'berry-v2-inert-call-'))
  try {
    const records = new FileRecords(join(dir, 'records.jsonl'))
    const machine = new Machine({ records, blobs: new FileBlobs(join(dir, 'blobs')), llm: new InvalidReadLlm() })
    const root = await machine.boot({ system: 'test', llm: { model: { provider: 'test', model: 'invalid' } } })
    await machine.run(root)

    const messages = await pathMessages(records, root)
    const call = messages.find((message) => message.role === 'tool_call' && message.tool === 'sys_read')
    assert.ok(call && call.role === 'tool_call')
    assert.equal(call.targets, null)
    assert.ok(call.targets === null)
    const result = messages.find((message) => message.role === 'tool_result' && message.call === callBlockId(messages, call))
    assert.ok(result && result.role === 'tool_result')
    assert.equal(result.status, 'fault')
    if (call.targets === null) assert.deepEqual(result.fault, call.fault)
    const snapshot = await records.snapshot()
    assert.equal(await records.getRef(snapshot, refName('must-not-apply')), undefined)
    const terminal = messages.filter((message) => message.role === 'tool_result').slice(-2)
    assert.deepEqual(terminal.map((message) => message.role === 'tool_result' ? message.status : ''), ['fault', 'cancelled'])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('sys_bind rejects a malformed projected tool before it can poison BindingView', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'berry-v2-invalid-tool-binding-'))
  try {
    const records = new FileRecords(join(dir, 'records.jsonl'))
    const machine = new Machine({ records, blobs: new FileBlobs(join(dir, 'blobs')), llm: new InvalidBindLlm() })
    const root = await machine.boot({ system: 'test', llm: { model: { provider: 'test', model: 'invalid-bind' } } })
    await machine.run(root)

    const messages = await pathMessages(records, root)
    const call = messages.find((message) => message.role === 'tool_call'
      && message.tool === 'sys_bind'
      && typeof message.input === 'object'
      && message.input !== null
      && 'key' in message.input
      && message.input.key === 'tools/broken')
    assert.ok(call && call.role === 'tool_call' && call.targets === null)
    const callId = callBlockId(messages, call)
    const result = messages.find((message) => message.role === 'tool_result' && message.call === callId)
    assert.ok(result && result.role === 'tool_result' && result.status === 'fault')
    assert.equal(result.fault.code, 'invalid_tool_schema')
    assert.deepEqual(result.fault.detail, {
      path: '$.required', expected: 'array of unique property names', actual: 'object',
    })
    assert.equal(messages.at(-1)?.role, 'assistant')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('sys_bind rejects every malformed reserved projection before commit', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'berry-v2-invalid-known-bindings-'))
  try {
    const records = new FileRecords(join(dir, 'records.jsonl'))
    const machine = new Machine({ records, blobs: new FileBlobs(join(dir, 'blobs')), llm: new InvalidKnownBindingsLlm() })
    const root = await machine.boot({ system: 'test', llm: { model: { provider: 'test', model: 'invalid-known-bindings' } } })
    await machine.run(root)

    const messages = await pathMessages(records, root)
    const calls = messages.flatMap((message) => message.role === 'tool_call'
      && message.tool === 'sys_bind'
      && typeof message.input === 'object'
      && message.input !== null
      && 'key' in message.input ? [message] : [])
      .slice(-3)
    assert.deepEqual(calls.map((message) => message.role === 'tool_call' ? message.targets : {}), [null, null, null])
    const firstId = callBlockId(messages, calls[0]!)
    const first = messages.find((message) => message.role === 'tool_result' && message.call === firstId)
    assert.ok(first && first.role === 'tool_result' && first.status === 'fault')
    assert.equal(messages.at(-1)?.role, 'assistant')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('sys_run followed by sys_send in one output creates one LLM Head and delivers FIFO input', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'berry-v2-run-send-'))
  try {
    const records = new FileRecords(join(dir, 'records.jsonl'))
    const prompt = createMessageBlock({
      role: 'system',
      parts: [{ kind: 'text', text: 'CHILD_ENTRY' }],
    }, provenance('adapter', {}))
    const input = createMessageBlock({
      role: 'user',
      parts: [{ kind: 'text', text: 'CHILD_INPUT' }],
    }, provenance('adapter', {}))
    await records.commit({ blocks: [prompt, input], applyRefs: [], headChanges: [] })
    const llm = new RunSendLlm(prompt.id, input.id)
    const machine = new Machine({ records, blobs: new FileBlobs(join(dir, 'blobs')), llm })
    const root = await machine.boot({ system: 'test', llm: { model: { provider: 'test', model: 'routing' } } })
    await machine.run(root)
    await machine.settled()

    const snapshot = await records.snapshot()
    const heads = []
    for await (const head of records.listHeads(snapshot)) heads.push(head)
    assert.deepEqual(heads.map((head) => head.name), [headName('child'), headName('root')])
    assert.equal(heads.find((head) => head.name === headName('child'))!.inputQueue.length, 0)
    assert.ok(llm.childContexts.some((context) => JSON.stringify(context).includes(input.id)))

    const rootMessages = await pathMessages(records, root)
    const send = rootMessages.find((message) => message.role === 'tool_result' && 'enqueued' in message)
    assert.ok(send && send.role === 'tool_result' && send.status === 'ok')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('self sys_close commits once, fences the Head and terminalizes only later calls', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'berry-v2-self-close-'))
  try {
    const records = new FileRecords(join(dir, 'records.jsonl'))
    const machine = new Machine({ records, blobs: new FileBlobs(join(dir, 'blobs')), llm: new CloseLlm() })
    const root = await machine.boot({ system: 'test', llm: { model: { provider: 'test', model: 'close' } } })
    await machine.run(root)

    const snapshot = await records.snapshot()
    const head = (await records.getHead(snapshot, root))!
    assert.equal(head.status, 'closed')
    assert.equal(head.epoch, 1)
    const messages = await pathMessages(records, root)
    const results = messages.filter((message) => message.role === 'tool_result').slice(-2)
    assert.deepEqual(results.map((message) => message.role === 'tool_result' ? message.status : ''), ['ok', 'cancelled'])
    assert.equal(results.filter((message) => message.role === 'tool_result' && message.status === 'ok' && 'closed' in message).length, 1)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

class EmptyLlm implements Llm {
  async *generate(): AsyncIterable<LlmEvent> {}
}

class InvalidReadLlm implements Llm {
  private pass = 0

  async *generate(): AsyncIterable<LlmEvent> {
    this.pass += 1
    if (this.pass !== 1) {
      yield { kind: 'text', text: 'done' }
      return
    }
    yield { kind: 'tool_start', id: 'bad', name: 'sys_read' }
    yield { kind: 'tool_input', id: 'bad', fragment: '{"at":{"head":"root"}}' }
    yield { kind: 'tool_end', id: 'bad' }
    yield* call('later', 'sys_ref', { name: 'must-not-apply', at: null })
  }
}

class InvalidBindLlm implements Llm {
  private pass = 0

  async *generate(): AsyncIterable<LlmEvent> {
    this.pass += 1
    if (this.pass === 1) {
      yield* call('bad-bind', 'sys_bind', {
        key: 'tools/broken',
        value: {
          description: 'broken',
          input: { type: 'object', properties: { query: { type: 'string' } }, required: { query: '' } },
        },
        at: { ref: 'tool/broken' },
      })
      return
    }
    yield { kind: 'text', text: 'recovered' }
  }
}

class InvalidKnownBindingsLlm implements Llm {
  private pass = 0

  async *generate(): AsyncIterable<LlmEvent> {
    this.pass += 1
    if (this.pass === 1) {
      yield* call('bad-prefix', 'sys_bind', { key: 'prefix/broken', value: 'not an address' })
      yield* call('bad-window', 'sys_bind', { key: 'window/after', value: 1 })
      yield* call('bad-config', 'sys_bind', { key: 'llm/config', value: { model: 'not a model ref' } })
      return
    }
    yield { kind: 'text', text: 'recovered' }
  }
}

class RunSendLlm implements Llm {
  readonly childContexts: LlmContext[] = []
  private rootPass = 0
  private readonly prompt: string
  private readonly input: string

  constructor(prompt: string, input: string) {
    this.prompt = prompt
    this.input = input
  }

  async *generate(_config: never, context: LlmContext): AsyncIterable<LlmEvent> {
    if (JSON.stringify(context).includes('CHILD_ENTRY')) {
      this.childContexts.push(context)
      yield { kind: 'text', text: 'child-done' }
      return
    }
    this.rootPass += 1
    if (this.rootPass === 1) {
      yield* call('run', 'sys_run', { at: { block: this.prompt }, name: 'child' })
      yield* call('send', 'sys_send', { to: 'child', at: { block: this.input } })
      return
    }
    yield { kind: 'text', text: 'root-done' }
  }
}

class CloseLlm implements Llm {
  async *generate(): AsyncIterable<LlmEvent> {
    yield* call('close', 'sys_close', { head: 'root' })
    yield* call('later', 'sys_read', { at: { ref: 'never-resolved' } })
  }
}

function* call(id: string, name: string, input: unknown): Iterable<LlmEvent> {
  yield { kind: 'tool_start', id, name }
  yield { kind: 'tool_input', id, fragment: JSON.stringify(input) }
  yield { kind: 'tool_end', id }
}

type Decoded = ReturnType<typeof decodeMessage>

async function pathMessages(records: FileRecords, name: ReturnType<typeof headName>): Promise<Decoded[]> {
  const snapshot = await records.snapshot()
  const head = (await records.getHead(snapshot, name))!
  const reverse: Decoded[] = []
  let next = head.tip
  for (;;) {
    const block = (await records.getBlock(snapshot, next))!
    if (block.type === 'message') reverse.push(decodeMessage(block.payload))
    if (block.parents[0] === undefined) break
    next = block.parents[0]
  }
  return reverse.reverse()
}

function callBlockId(messages: readonly Decoded[], target: Decoded): string {
  const index = messages.indexOf(target)
  const result = messages.slice(index + 1).find((message) => message.role === 'tool_result')
  assert.ok(result && result.role === 'tool_result')
  return result.call
}
