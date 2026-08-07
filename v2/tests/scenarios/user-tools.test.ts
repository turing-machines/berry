import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { FileBlobs } from '../../adapters/storage/file-blobs.ts'
import { FileRecords } from '../../adapters/storage/file-records.ts'
import { MESSAGE, provenance, refName, type ProcessId } from '../../core/block.ts'
import { foldBindings } from '../../core/binding.ts'
import { projectTools } from '../../core/binding-view.ts'
import { isRecord } from '../../core/codec.ts'
import { createMessageBlock, decodeMessage } from '../../core/message.ts'
import { Machine } from '../../machine/machine.ts'
import type { Computer, Process, ProcessEvent } from '../../ports/computer.ts'
import type { Llm, LlmContext, LlmEvent } from '../../ports/llm.ts'

test('an LLM-backed user tool creates one temporary Head and merges its tip into the result', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'berry-v2-llm-tool-'))
  try {
    const records = new FileRecords(join(dir, 'records.jsonl'))
    const implementation = createMessageBlock({
      role: 'system',
      parts: [{ kind: 'text', text: 'LLM_TOOL_ENTRY' }],
    }, provenance('adapter', {}))
    await records.commit({ blocks: [implementation], applyRefs: [], headChanges: [] })
    const llm = new UserToolLlm(implementation.id)
    const machine = new Machine({ records, blobs: new FileBlobs(join(dir, 'blobs')), llm })
    const root = await machine.boot({ system: 'test', llm: { model: { provider: 'test', model: 'tool' } } })
    await machine.run(root)

    const snapshot = await records.snapshot()
    const heads = []
    for await (const head of records.listHeads(snapshot)) heads.push(head)
    assert.equal(heads.length, 2)
    const temporary = heads.find((head) => head.name !== root)!
    assert.equal(temporary.status, 'closed')
    const rootPath = await firstParent(records, root)
    const result = rootPath.find((block) => {
      if (block.type !== MESSAGE) return false
      const message = decodeMessage(block.payload)
      return message.role === 'tool_result' && message.status === 'ok' && Array.isArray(message.parts)
    })!
    assert.ok(result.parents.includes(temporary.tip))
    assert.ok(llm.toolContexts.length > 0)
    const toolContext = llm.toolContexts[0]!
    const visible = toolContext.tools.flatMap((tool) => isRecord(tool) && typeof tool.name === 'string' ? [tool.name] : [])
    assert.equal(visible.includes('demo'), false)
    const system = toolContext.messages.filter((message) => message.role === 'system')
    assert.equal(system.length, 1)
    assert.match(JSON.stringify(system[0]?.content), /LLM_TOOL_ENTRY/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a Computer-backed user tool creates no Head and preserves repeated equal output occurrences', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'berry-v2-computer-tool-'))
  try {
    const records = new FileRecords(join(dir, 'records.jsonl'))
    const implementation = createMessageBlock({
      role: 'assistant',
      parts: [{ kind: 'text', text: '```sh\n#!/bin/sh\nprintf same\nprintf same\n```' }],
    }, provenance('adapter', {}))
    await records.commit({ blocks: [implementation], applyRefs: [], headChanges: [] })
    const llm = new UserToolLlm(implementation.id)
    const computer = new RepeatingComputer()
    const machine = new Machine({
      records,
      blobs: new FileBlobs(join(dir, 'blobs')),
      llm,
      computer,
    })
    const root = await machine.boot({ system: 'test', llm: { model: { provider: 'test', model: 'tool' } } })
    await machine.run(root)

    const snapshot = await records.snapshot()
    const heads = []
    for await (const head of records.listHeads(snapshot)) heads.push(head)
    assert.deepEqual(heads.map((head) => head.name), [root])
    assert.deepEqual(computer.programs, ['#!/bin/sh\nprintf same\nprintf same\n'])
    const path = await firstParent(records, root)
    const result = path.map((block) => block.type === MESSAGE ? decodeMessage(block.payload) : undefined)
      .find((message) => message?.role === 'tool_result' && message.status === 'ok' && Array.isArray(message.parts) && message.parts.length === 3)
    assert.ok(result && result.role === 'tool_result' && Array.isArray(result.parts))
    const refs = result.parts.map((part) => part.kind === 'block' ? part.block : undefined)
    assert.equal(refs[0], refs[1])
    assert.notEqual(refs[1], refs[2])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a Computer-backed user tool fences an uncertain stdin failure and drains the process', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'berry-v2-computer-tool-write-fault-'))
  try {
    const records = new FileRecords(join(dir, 'records.jsonl'))
    const implementation = createMessageBlock({
      role: 'assistant',
      parts: [{ kind: 'text', text: '#!/bin/sh\nexit 0' }],
    }, provenance('adapter', {}))
    await records.commit({ blocks: [implementation], applyRefs: [], headChanges: [] })
    const computer = new WriteFailComputer()
    const machine = new Machine({
      records,
      blobs: new FileBlobs(join(dir, 'blobs')),
      llm: new UserToolLlm(implementation.id),
      computer,
      processGraceMs: 1,
    })
    const root = await machine.boot({ system: 'test', llm: { model: { provider: 'test', model: 'tool' } } })
    await machine.run(root)

    const path = await firstParent(records, root)
    const invocation = path.find((block) => {
      if (block.type !== MESSAGE) return false
      const message = decodeMessage(block.payload)
      return message.role === 'tool_call' && message.tool === 'demo'
    })!
    const result = path.map((block) => block.type === MESSAGE ? decodeMessage(block.payload) : undefined)
      .find((message) => message?.role === 'tool_result' && message.call === invocation.id)
    assert.ok(result?.role === 'tool_result')
    assert.equal(result.status, 'indeterminate')
    assert.equal(computer.process.stopped, true)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('an assistant implementation can be named, bound and invoked as a native user tool', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'berry-v2-created-tool-'))
  try {
    const records = new FileRecords(join(dir, 'records.jsonl'))
    const computer = new RepeatingComputer()
    const machine = new Machine({
      records,
      blobs: new FileBlobs(join(dir, 'blobs')),
      llm: new CreatedToolLlm(),
      computer,
    })
    const root = await machine.boot({ system: 'test', llm: { model: { provider: 'test', model: 'creator' } } })
    await machine.run(root)

    const path = await firstParent(records, root)
    const bindings = foldBindings(path, (id) => path.find((block) => block.id === id))
    const names = projectTools(bindings).bindings.flatMap((entry) => entry.kind === 'user' ? [entry.tool.name] : [])
    assert.deepEqual(names, ['search'])
    const snapshot = await records.snapshot()
    assert.ok(await records.getRef(snapshot, refName('code/search')))
    const calls = path.flatMap((block) => {
      if (block.type !== MESSAGE || block.provenance.kind !== 'llm') return []
      const message = decodeMessage(block.payload)
      return message.role === 'tool_call' ? [message.tool] : []
    })
    assert.deepEqual(calls, ['sys_ref', 'sys_bind', 'search'])
    const heads = []
    for await (const head of records.listHeads(snapshot)) heads.push(head)
    assert.deepEqual(heads.map((head) => head.name), [root])
    assert.deepEqual(computer.programs, ['#!/bin/sh\nprintf same\n'])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a malformed fenced program faults without creating a recursive LLM tool Head', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'berry-v2-malformed-tool-'))
  try {
    const records = new FileRecords(join(dir, 'records.jsonl'))
    const llm = new MalformedToolLlm()
    const computer = new RepeatingComputer()
    const machine = new Machine({
      records,
      blobs: new FileBlobs(join(dir, 'blobs')),
      llm,
      computer,
    })
    const root = await machine.boot({ system: 'test', llm: { model: { provider: 'test', model: 'malformed' } } })
    await machine.run(root)

    const snapshot = await records.snapshot()
    const heads = []
    for await (const head of records.listHeads(snapshot)) heads.push(head)
    assert.deepEqual(heads.map((head) => head.name), [root])
    assert.deepEqual(computer.programs, [])
    assert.ok(llm.contexts.some((context) => JSON.stringify(context).includes('malformed_program')))
    const path = await firstParent(records, root)
    const badCall = path.find((block) => {
      if (block.type !== MESSAGE) return false
      const message = decodeMessage(block.payload)
      return message.role === 'tool_call' && message.tool === 'broken'
    })!
    const call = decodeMessage(badCall.payload)
    assert.ok(call.role === 'tool_call' && call.targets === null)
    const result = path.map((block) => block.type === MESSAGE ? decodeMessage(block.payload) : undefined)
      .find((message) => message?.role === 'tool_result' && message.call === badCall.id)
    assert.ok(result?.role === 'tool_result' && result.status === 'fault')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('independent user tools fan out but their results land in emission order', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'berry-v2-tool-order-'))
  try {
    const records = new FileRecords(join(dir, 'records.jsonl'))
    const implementation = createMessageBlock({
      role: 'assistant', parts: [{ kind: 'text', text: '#!/bin/sh\nexit 0' }],
    }, provenance('adapter', {}))
    await records.commit({ blocks: [implementation], applyRefs: [], headChanges: [] })
    const computer = new DelayedComputer()
    const machine = new Machine({
      records,
      blobs: new FileBlobs(join(dir, 'blobs')),
      llm: new ParallelToolLlm(implementation.id),
      computer,
    })
    const root = await machine.boot({ system: 'test', llm: { model: { provider: 'test', model: 'parallel' } } })
    await machine.run(root)

    assert.deepEqual(computer.completed, [1, 0])
    const blocks = await firstParent(records, root)
    const userCalls = blocks.flatMap((block) => {
      if (block.type !== MESSAGE) return []
      const message = decodeMessage(block.payload)
      return message.role === 'tool_call' && (message.tool === 'one' || message.tool === 'two')
        ? [{ id: block.id, tool: message.tool }]
        : []
    })
    assert.deepEqual(userCalls.map((call) => call.tool), ['one', 'two'])
    const results = blocks.flatMap((block) => {
      if (block.type !== MESSAGE) return []
      const message = decodeMessage(block.payload)
      return message.role === 'tool_result' && userCalls.some((call) => call.id === message.call) ? [message.call] : []
    })
    assert.deepEqual(results, userCalls.map((call) => call.id))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

class UserToolLlm implements Llm {
  readonly toolContexts: LlmContext[] = []
  private rootPass = 0
  private readonly implementation: string

  constructor(implementation: string) {
    this.implementation = implementation
  }

  async *generate(_config: never, context: LlmContext): AsyncIterable<LlmEvent> {
    if (JSON.stringify(context).includes('LLM_TOOL_ENTRY')) {
      this.toolContexts.push(context)
      yield { kind: 'text', text: 'tool-answer' }
      return
    }
    this.rootPass += 1
    if (this.rootPass === 1) {
      yield* call('bind', 'sys_bind', {
        key: 'tools/demo',
        value: { description: 'demo', input: { type: 'object' } },
        at: { block: this.implementation },
      })
      return
    }
    if (this.rootPass === 2) {
      yield* call('invoke', 'demo', { value: 1 })
      return
    }
    yield { kind: 'text', text: 'done' }
  }
}

class RepeatingComputer implements Computer {
  readonly programs: string[] = []

  async exec(_id: ProcessId, program: Uint8Array): Promise<Process> {
    this.programs.push(new TextDecoder().decode(program))
    return new RepeatingProcess()
  }
}

class WriteFailComputer implements Computer {
  readonly process = new WriteFailProcess()

  async exec(): Promise<Process> {
    return this.process
  }
}

class WriteFailProcess implements Process {
  stopped = false
  private release: (() => void) | undefined

  async writeStdin(): Promise<number> {
    throw new Error('write failed')
  }

  async closeStdin(): Promise<void> {}

  async *events(): AsyncIterable<ProcessEvent> {
    await new Promise<void>((resolve) => { this.release = resolve })
    yield { kind: 'exit', code: null, signal: 'SIGKILL' }
  }

  async stop(): Promise<void> {
    this.stopped = true
    this.release?.()
  }
}

class CreatedToolLlm implements Llm {
  private pass = 0

  async *generate(): AsyncIterable<LlmEvent> {
    this.pass += 1
    if (this.pass === 1) {
      yield { kind: 'text', text: 'Here is the implementation:\n\n```sh\n#!/bin/sh\nprintf same\n```\nReady to name.' }
      yield* call('ref', 'sys_ref', { name: 'code/search' })
      return
    }
    if (this.pass === 2) {
      yield* call('bind', 'sys_bind', {
        key: 'tools/search',
        value: {
          description: 'Search one query.',
          input: {
            type: 'object',
            properties: { query: { type: 'string' } },
            required: ['query'],
            additionalProperties: false,
          },
        },
        at: { ref: 'code/search' },
      })
      return
    }
    if (this.pass === 3) {
      yield* call('search', 'search', { query: 'berry' })
      return
    }
    yield { kind: 'text', text: 'done' }
  }
}

class MalformedToolLlm implements Llm {
  readonly contexts: LlmContext[] = []
  private pass = 0

  async *generate(_config: never, context: LlmContext): AsyncIterable<LlmEvent> {
    this.contexts.push(context)
    this.pass += 1
    if (this.pass === 1) {
      yield { kind: 'text', text: '```sh\n#!/bin/sh\nprintf broken' }
      yield* call('ref', 'sys_ref', { name: 'code/broken' })
      return
    }
    if (this.pass === 2) {
      yield* call('bind', 'sys_bind', {
        key: 'tools/broken',
        value: { description: 'broken', input: { type: 'object' } },
        at: { ref: 'code/broken' },
      })
      return
    }
    if (this.pass === 3) {
      yield* call('broken', 'broken', {})
      return
    }
    yield { kind: 'text', text: 'done' }
  }
}

class RepeatingProcess implements Process {
  async writeStdin(bytes: Uint8Array): Promise<number> {
    return bytes.byteLength
  }

  async closeStdin(): Promise<void> {}

  async *events(): AsyncIterable<ProcessEvent> {
    const bytes = new TextEncoder().encode('same')
    yield { kind: 'stdout', bytes }
    yield { kind: 'stdout', bytes: Uint8Array.from(bytes) }
    yield { kind: 'exit', code: 0, signal: null }
  }

  async stop(): Promise<void> {}
}

class ParallelToolLlm implements Llm {
  private pass = 0
  private readonly implementation: string

  constructor(implementation: string) {
    this.implementation = implementation
  }

  async *generate(): AsyncIterable<LlmEvent> {
    this.pass += 1
    if (this.pass === 1) {
      const descriptor = { description: 'parallel', input: { type: 'object' } }
      yield* call('bind-one', 'sys_bind', { key: 'tools/one', value: descriptor, at: { block: this.implementation } })
      yield* call('bind-two', 'sys_bind', { key: 'tools/two', value: descriptor, at: { block: this.implementation } })
      return
    }
    if (this.pass === 2) {
      yield* call('one', 'one', { order: 1 })
      yield* call('two', 'two', { order: 2 })
      return
    }
    yield { kind: 'text', text: 'done' }
  }
}

class DelayedComputer implements Computer {
  readonly completed: number[] = []
  private launched = 0

  async exec(): Promise<Process> {
    const order = this.launched
    this.launched += 1
    return new DelayedProcess(order, order === 0 ? 20 : 0, this.completed)
  }
}

class DelayedProcess implements Process {
  private closed: (() => void) | undefined
  private readonly order: number
  private readonly delay: number
  private readonly completed: number[]

  constructor(order: number, delay: number, completed: number[]) {
    this.order = order
    this.delay = delay
    this.completed = completed
  }

  async writeStdin(bytes: Uint8Array): Promise<number> {
    return bytes.byteLength
  }

  async closeStdin(): Promise<void> {
    this.closed?.()
  }

  async *events(): AsyncIterable<ProcessEvent> {
    await new Promise<void>((resolve) => { this.closed = resolve })
    await new Promise<void>((resolve) => setTimeout(resolve, this.delay))
    this.completed.push(this.order)
    yield { kind: 'exit', code: 0, signal: null }
  }

  async stop(): Promise<void> {
    this.closed?.()
  }
}

function* call(id: string, name: string, input: unknown): Iterable<LlmEvent> {
  yield { kind: 'tool_start', id, name }
  yield { kind: 'tool_input', id, fragment: JSON.stringify(input) }
  yield { kind: 'tool_end', id }
}

async function firstParent(records: FileRecords, name: Awaited<ReturnType<Machine['boot']>>) {
  const snapshot = await records.snapshot()
  const head = (await records.getHead(snapshot, name))!
  const reverse = []
  let next = head.tip
  for (;;) {
    const block = (await records.getBlock(snapshot, next))!
    reverse.push(block)
    if (block.parents[0] === undefined) break
    next = block.parents[0]
  }
  return reverse.reverse()
}
