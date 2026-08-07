import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { FileBlobs } from '../../adapters/storage/file-blobs.ts'
import { FileRecords } from '../../adapters/storage/file-records.ts'
import { headName, provenance, refName, toolName, type Block } from '../../core/block.ts'
import { createMessageBlock, decodeMessage } from '../../core/message.ts'
import { Machine } from '../../machine/machine.ts'
import type { Llm, LlmContext, LlmEvent } from '../../ports/llm.ts'

class GateLlm implements Llm {
  readonly contexts: LlmContext[] = []
  readonly started: Promise<void>
  private start!: () => void
  private release!: () => void
  private readonly gate: Promise<void>
  private readonly first: (context: LlmContext) => AsyncIterable<LlmEvent>

  constructor(first: (context: LlmContext) => AsyncIterable<LlmEvent>) {
    this.started = new Promise((resolve) => { this.start = resolve })
    this.gate = new Promise((resolve) => { this.release = resolve })
    this.first = first
  }

  open(): void {
    this.release()
  }

  async *generate(_config: never, context: LlmContext): AsyncIterable<LlmEvent> {
    this.contexts.push(context)
    if (this.contexts.length === 1) {
      this.start()
      await this.gate
      yield* this.first(context)
      return
    }
    yield { kind: 'text', text: `pass-${this.contexts.length}` }
  }
}

test('a Step resolves a Ref from its captured snapshot, never from a concurrent rebind', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'berry-v2-ref-race-'))
  try {
    const records = new FileRecords(join(dir, 'records.jsonl'))
    const first = createMessageBlock({ role: 'user', parts: [{ kind: 'text', text: 'first' }] }, provenance('adapter', {}))
    const second = createMessageBlock({ role: 'user', parts: [{ kind: 'text', text: 'second' }] }, provenance('adapter', {}))
    await records.commit({ blocks: [first, second], applyRefs: [], headChanges: [] })
    await applyRef(records, 'moving', first)
    const llm = new GateLlm(async function* () {
      yield { kind: 'tool_start', id: 'read', name: 'sys_read' }
      yield { kind: 'tool_input', id: 'read', fragment: '{"at":{"ref":"moving"}}' }
      yield { kind: 'tool_end', id: 'read' }
    })
    const machine = new Machine({ records, blobs: new FileBlobs(join(dir, 'blobs')), llm })
    const root = await machine.boot({ system: 'test', llm: { model: { provider: 'test', model: 'race' } } })

    const running = machine.run(root)
    await llm.started
    await applyRef(records, 'moving', second)
    llm.open()
    await running

    const path = await headPath(records, root)
    const call = path.map((block) => decodeMessage(block.payload)).find((message) => message.role === 'tool_call' && message.tool === 'sys_read')
    assert.ok(call && call.role === 'tool_call')
    assert.equal(call.targets!.at, first.id)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('late provider completion cannot advance a Head after an interrupt epoch fence', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'berry-v2-epoch-race-'))
  try {
    const records = new FileRecords(join(dir, 'records.jsonl'))
    const llm = new GateLlm(async function* () { yield { kind: 'text', text: 'late' } })
    const machine = new Machine({ records, blobs: new FileBlobs(join(dir, 'blobs')), llm })
    const root = await machine.boot({ system: 'test', llm: { model: { provider: 'test', model: 'race' } } })
    const before = await records.snapshot()
    const tip = (await records.getHead(before, root))!.tip

    const running = machine.step(root)
    await llm.started
    await machine.interrupt(root)
    llm.open()
    assert.equal((await running).settled, false)

    const after = await records.snapshot()
    const head = (await records.getHead(after, root))!
    assert.equal(head.tip, tip)
    assert.equal(head.epoch, 1)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('new admitted message atomically queues input and fences the running Step', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'berry-v2-ingress-race-'))
  try {
    const records = new FileRecords(join(dir, 'records.jsonl'))
    const llm = new GateLlm(async function* () { yield { kind: 'text', text: 'late' } })
    const machine = new Machine({ records, blobs: new FileBlobs(join(dir, 'blobs')), llm })
    const root = await machine.boot({ system: 'test', llm: { model: { provider: 'test', model: 'race' } } })

    const stale = machine.step(root)
    await llm.started
    const input = await machine.admitMessage(root, [{ kind: 'text', text: 'new' }])
    const fenced = await records.snapshot()
    const state = (await records.getHead(fenced, root))!
    assert.equal(state.epoch, 1)
    assert.deepEqual(state.inputQueue, [input])

    llm.open()
    assert.equal((await stale).settled, false)
    await machine.settled()
    assert.equal(llm.contexts.length, 2)
    assert.match(JSON.stringify(llm.contexts[1]), new RegExp(input))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a second message during streaming wakes a replacement Step after fencing the first', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'berry-v2-stream-ingress-'))
  try {
    const records = new FileRecords(join(dir, 'records.jsonl'))
    const llm = new GateLlm(async function* () { yield { kind: 'text', text: 'late' } })
    const machine = new Machine({ records, blobs: new FileBlobs(join(dir, 'blobs')), llm })
    const root = await machine.boot({ system: 'test', llm: { model: { provider: 'test', model: 'race' } } })

    const first = await machine.admitMessage(root, [{ kind: 'text', text: 'hello' }])
    await llm.started
    const second = await machine.admitMessage(root, [{ kind: 'text', text: 'make a tool' }])
    llm.open()
    await machine.settled()

    assert.equal(llm.contexts.length, 2)
    assert.match(JSON.stringify(llm.contexts[1]), new RegExp(first))
    assert.match(JSON.stringify(llm.contexts[1]), new RegExp(second))
    const snapshot = await records.snapshot()
    assert.deepEqual((await records.getHead(snapshot, root))!.inputQueue, [])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('enqueue during a running Step remains as FIFO tail for the next captured pass', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'berry-v2-queue-race-'))
  try {
    const records = new FileRecords(join(dir, 'records.jsonl'))
    const llm = new GateLlm(async function* () { yield { kind: 'text', text: 'first-pass' } })
    const machine = new Machine({ records, blobs: new FileBlobs(join(dir, 'blobs')), llm })
    const root = await machine.boot({ system: 'test', llm: { model: { provider: 'test', model: 'race' } } })
    const first = createMessageBlock({ role: 'user', parts: [{ kind: 'text', text: 'one' }] }, provenance('adapter', {}))
    const second = createMessageBlock({ role: 'user', parts: [{ kind: 'text', text: 'two' }] }, provenance('adapter', {}))
    await records.commit({ blocks: [first, second], applyRefs: [], headChanges: [{ name: root, enqueue: [first.id] }] })

    const running = machine.run(root)
    await llm.started
    await records.commit({ blocks: [], applyRefs: [], headChanges: [{ name: root, enqueue: [second.id] }] })
    llm.open()
    await running

    assert.equal(llm.contexts.length, 2)
    assert.match(JSON.stringify(llm.contexts[0]), new RegExp(first.id))
    assert.doesNotMatch(JSON.stringify(llm.contexts[0]), new RegExp(second.id))
    assert.match(JSON.stringify(llm.contexts[1]), new RegExp(second.id))
    const snapshot = await records.snapshot()
    assert.deepEqual((await records.getHead(snapshot, root))!.inputQueue, [])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('two FileRecords instances racing the same Head CAS produce one complete winner', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'berry-v2-store-race-'))
  try {
    const file = join(dir, 'records.jsonl')
    const left = new FileRecords(file)
    const right = new FileRecords(file)
    const root = createMessageBlock({ role: 'system', parts: [{ kind: 'text', text: 'root' }] }, provenance('machine', {}))
    await left.commit({
      blocks: [root],
      applyRefs: [],
      headChanges: [{ name: headName('root'), create: { name: headName('root'), tip: root.id, epoch: 0, status: 'open', inputQueue: [] } }],
    })
    const a = createMessageBlock({ role: 'assistant', parts: [{ kind: 'text', text: 'a' }] }, provenance('llm', {}), root.id)
    const b = createMessageBlock({ role: 'assistant', parts: [{ kind: 'text', text: 'b' }] }, provenance('llm', {}), root.id)
    const change = (block: Block) => ({
      blocks: [block],
      applyRefs: [],
      headChanges: [{
        name: headName('root'),
        advance: { expectedTip: root.id, expectedEpoch: 0, nextTip: block.id, dequeueCount: 0 },
      }],
    })

    const outcomes = await Promise.allSettled([left.commit(change(a)), right.commit(change(b))])
    assert.equal(outcomes.filter((outcome) => outcome.status === 'fulfilled').length, 1)
    assert.equal(outcomes.filter((outcome) => outcome.status === 'rejected').length, 1)
    const snapshot = await left.snapshot()
    const winner = (await left.getHead(snapshot, headName('root')))!.tip
    const loser = winner === a.id ? b.id : a.id
    assert.equal(await left.getBlock(snapshot, loser), undefined)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('two stores racing one tool call commit exactly one terminal result', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'berry-v2-result-race-'))
  try {
    const file = join(dir, 'records.jsonl')
    const left = new FileRecords(file)
    const right = new FileRecords(file)
    const root = createMessageBlock({ role: 'system', parts: [{ kind: 'text', text: 'root' }] }, provenance('machine', {}))
    const call = createMessageBlock({
      role: 'tool_call', tool: toolName('sys_read'), input: { at: { block: root.id } }, targets: { at: root.id },
    }, provenance('machine', {}), root.id)
    await left.commit({
      blocks: [root, call],
      applyRefs: [],
      headChanges: [{ name: headName('root'), create: { name: headName('root'), tip: call.id, epoch: 0, status: 'open', inputQueue: [] } }],
    })
    const first = createMessageBlock(decodeMessage({
      role: 'tool_result', call: call.id, status: 'fault', fault: { code: 'first' },
    }), provenance('machine', {}), call.id)
    const second = createMessageBlock(decodeMessage({
      role: 'tool_result', call: call.id, status: 'fault', fault: { code: 'second' },
    }), provenance('machine', {}), call.id)
    const change = (block: Block) => ({
      blocks: [block],
      applyRefs: [],
      headChanges: [{
        name: headName('root'),
        advance: { expectedTip: call.id, expectedEpoch: 0, nextTip: block.id, dequeueCount: 0 },
      }],
    })

    const outcomes = await Promise.allSettled([left.commit(change(first)), right.commit(change(second))])
    assert.equal(outcomes.filter((outcome) => outcome.status === 'fulfilled').length, 1)
    const snapshot = await left.snapshot()
    const winner = (await left.getHead(snapshot, headName('root')))!.tip
    const loser = winner === first.id ? second.id : first.id
    assert.equal(await left.getBlock(snapshot, loser), undefined)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('interrupting an LLM-backed user tool closes its temporary Head and fences late output', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'berry-v2-tool-interrupt-'))
  try {
    const records = new FileRecords(join(dir, 'records.jsonl'))
    const implementation = createMessageBlock({
      role: 'system', parts: [{ kind: 'text', text: 'INTERRUPT_TOOL' }],
    }, provenance('adapter', {}))
    await records.commit({ blocks: [implementation], applyRefs: [], headChanges: [] })
    const llm = new InterruptToolLlm(implementation.id)
    const machine = new Machine({ records, blobs: new FileBlobs(join(dir, 'blobs')), llm })
    const root = await machine.boot({ system: 'test', llm: { model: { provider: 'test', model: 'interrupt' } } })
    const running = machine.run(root)
    await llm.childStarted
    await machine.interrupt(root).catch((error: unknown) => {
      throw new Error(`interrupt failed: ${String(error)}`, { cause: error })
    })
    llm.open()
    await running.catch((error: unknown) => {
      throw new Error(`source run failed: ${String(error)}`, { cause: error })
    })
    await new Promise<void>((resolve) => setTimeout(resolve, 0))

    const snapshot = await records.snapshot()
    const heads = []
    for await (const head of records.listHeads(snapshot)) heads.push(head)
    const temporary = heads.find((head) => head.name !== root)
    assert.ok(temporary)
    assert.equal(temporary.status, 'closed')
    const rootTip = decodeMessage((await records.getBlock(snapshot, (await records.getHead(snapshot, root))!.tip))!.payload)
    assert.ok(rootTip.role === 'tool_result' && rootTip.status === 'indeterminate')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

class InterruptToolLlm implements Llm {
  readonly childStarted: Promise<void>
  private start!: () => void
  private release!: () => void
  private readonly gate: Promise<void>
  private readonly implementation: string
  private rootPass = 0

  constructor(implementation: string) {
    this.implementation = implementation
    this.childStarted = new Promise((resolve) => { this.start = resolve })
    this.gate = new Promise((resolve) => { this.release = resolve })
  }

  open(): void {
    this.release()
  }

  async *generate(_config: never, context: LlmContext): AsyncIterable<LlmEvent> {
    if (JSON.stringify(context).includes('INTERRUPT_TOOL')) {
      this.start()
      await this.gate
      yield { kind: 'text', text: 'late-tool-output' }
      return
    }
    this.rootPass += 1
    if (this.rootPass === 1) {
      yield { kind: 'tool_start', id: 'bind', name: 'sys_bind' }
      yield { kind: 'tool_input', id: 'bind', fragment: JSON.stringify({
        key: 'tools/demo', value: { description: 'demo', input: { type: 'object' } }, at: { block: this.implementation },
      }) }
      yield { kind: 'tool_end', id: 'bind' }
      return
    }
    yield { kind: 'tool_start', id: 'demo', name: 'demo' }
    yield { kind: 'tool_input', id: 'demo', fragment: '{}' }
    yield { kind: 'tool_end', id: 'demo' }
  }
}

async function applyRef(records: FileRecords, name: string, target: Block): Promise<void> {
  const call = createMessageBlock({
    role: 'tool_call',
    tool: toolName('sys_ref'),
    input: { name: refName(name), at: { block: target.id } },
    targets: { at: target.id },
  }, provenance('machine', {}), target.id)
  const result = createMessageBlock(decodeMessage({
    role: 'tool_result', call: call.id, status: 'ok', ref: { name: refName(name), block: target.id },
  }), provenance('machine', {}), call.id)
  await records.commit({ blocks: [call, result], applyRefs: [result.id], headChanges: [] })
}

async function headPath(records: FileRecords, name: ReturnType<typeof headName>): Promise<Block[]> {
  const snapshot = await records.snapshot()
  const head = (await records.getHead(snapshot, name))!
  const reverse: Block[] = []
  let next = head.tip
  for (;;) {
    const block = (await records.getBlock(snapshot, next))!
    reverse.push(block)
    if (block.parents[0] === undefined) break
    next = block.parents[0]
  }
  return reverse.reverse()
}
