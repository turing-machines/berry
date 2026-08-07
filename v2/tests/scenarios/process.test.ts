import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { FileBlobs } from '../../adapters/storage/file-blobs.ts'
import { FileRecords } from '../../adapters/storage/file-records.ts'
import { PROCESS, provenance, type Block, type BlockId, type HeadName, type ProcessId } from '../../core/block.ts'
import { createMessageBlock, decodeMessage } from '../../core/message.ts'
import { decodeProcess } from '../../core/process.ts'
import { Machine } from '../../machine/machine.ts'
import type { Computer, Process, ProcessEvent } from '../../ports/computer.ts'
import type { Llm, LlmContext, LlmEvent } from '../../ports/llm.ts'

test('sys_exec, sys_stdin and sys_stop use one ProcessId and never create a Computer Head', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'berry-v2-process-life-'))
  try {
    const records = new FileRecords(join(dir, 'records.jsonl'))
    const program = createMessageBlock({
      role: 'assistant',
      parts: [{ kind: 'text', text: '```sh\n#!/bin/sh\ncat\n```' }],
    }, provenance('adapter', {}))
    await records.commit({ blocks: [program], applyRefs: [], headChanges: [] })
    const computer = new InteractiveComputer()
    const llm = new ProcessLlm(program.id)
    const machine = new Machine({
      records,
      blobs: new FileBlobs(join(dir, 'blobs')),
      llm,
      computer,
      processGraceMs: 100,
    })
    const root = await machine.boot({ system: 'test', llm: { model: { provider: 'test', model: 'process' } } })
    await machine.run(root)
    await machine.settled()

    assert.equal(computer.ids.length, 1)
    assert.deepEqual(computer.programs, ['#!/bin/sh\ncat\n'])
    assert.deepEqual(computer.process.writes.map((bytes) => new TextDecoder().decode(bytes)), ['ping'])
    assert.equal(computer.process.closed, true)

    const snapshot = await records.snapshot()
    const heads = []
    for await (const head of records.listHeads(snapshot)) heads.push(head)
    assert.deepEqual(heads.map((head) => head.name), [root])
    assert.deepEqual(heads[0]!.inputQueue, [])

    const blocks = await firstParent(records, root)
    const calls = blocks.filter((block) => block.type === 'message').map((block) => decodeMessage(block.payload))
      .filter((message) => message.role === 'tool_call' && message.tool !== 'sys_bind')
    assert.deepEqual(calls.map((call) => call.role === 'tool_call' ? call.tool : ''), ['sys_exec', 'sys_stdin', 'sys_stop'])
    const terminal = blocks.flatMap((block) => block.type === PROCESS ? [decodeProcess(block.payload)] : [])
    assert.deepEqual(terminal.map((record) => record.event), [])

    const all = await collectBlocks(records)
    const exits = all.filter((block) => block.type === PROCESS).map((block) => decodeProcess(block.payload))
    assert.deepEqual(exits.map((record) => record.event), ['exit'])
    assert.equal(exits[0]!.process, computer.ids[0])
    assert.ok(llm.contexts.some((context) => JSON.stringify(context).includes('"event":"exit"')))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

class ProcessLlm implements Llm {
  readonly contexts: LlmContext[] = []
  private pass = 0
  private process: string | undefined
  private readonly program: string

  constructor(program: string) {
    this.program = program
  }

  async *generate(_config: never, context: LlmContext): AsyncIterable<LlmEvent> {
    this.contexts.push(context)
    this.pass += 1
    if (this.pass === 1) {
      yield* call('exec', 'sys_exec', { at: { block: this.program } })
      return
    }
    this.process ??= JSON.stringify(context).match(/process:v1:[A-Za-z0-9_-]+/)?.[0]
    assert.ok(this.process)
    if (this.pass === 2) {
      yield { kind: 'text', text: 'ping' }
      yield* call('stdin', 'sys_stdin', { process: this.process })
      return
    }
    if (this.pass === 3) {
      yield* call('stop', 'sys_stop', { process: this.process })
      return
    }
    yield { kind: 'text', text: 'done' }
  }
}

class InteractiveComputer implements Computer {
  readonly ids: ProcessId[] = []
  readonly programs: string[] = []
  readonly process = new InteractiveProcess()

  async exec(id: ProcessId, program: Uint8Array): Promise<Process> {
    assert.ok(!this.ids.includes(id))
    this.ids.push(id)
    this.programs.push(new TextDecoder().decode(program))
    return this.process
  }
}

class InteractiveProcess implements Process {
  readonly writes: Uint8Array[] = []
  closed = false
  private exit: (() => void) | undefined

  async writeStdin(bytes: Uint8Array): Promise<number> {
    assert.equal(this.closed, false)
    this.writes.push(Uint8Array.from(bytes))
    return bytes.byteLength
  }

  async closeStdin(): Promise<void> {
    if (this.closed) return
    this.closed = true
    this.exit?.()
  }

  async *events(): AsyncIterable<ProcessEvent> {
    await new Promise<void>((resolve) => { this.exit = resolve })
    yield { kind: 'exit', code: 0, signal: null }
  }

  async stop(): Promise<void> {
    await this.closeStdin()
  }
}

function* call(id: string, name: string, input: unknown): Iterable<LlmEvent> {
  yield { kind: 'tool_start', id, name }
  yield { kind: 'tool_input', id, fragment: JSON.stringify(input) }
  yield { kind: 'tool_end', id }
}

async function firstParent(records: FileRecords, name: HeadName): Promise<Block[]> {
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

async function collectBlocks(records: FileRecords): Promise<Block[]> {
  const snapshot = await records.snapshot()
  const seen = new Map<BlockId, Block>()
  const pending: BlockId[] = []
  for await (const head of records.listHeads(snapshot)) {
    pending.push(head.tip, ...head.inputQueue)
  }
  while (pending.length > 0) {
    const id = pending.pop()!
    if (seen.has(id)) continue
    const block = (await records.getBlock(snapshot, id))!
    seen.set(id, block)
    pending.push(...block.parents)
  }
  return [...seen.values()]
}
