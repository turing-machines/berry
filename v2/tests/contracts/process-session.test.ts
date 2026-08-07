import assert from 'node:assert/strict'
import test from 'node:test'

import { headName, provenance, toolName, type ProcessId } from '../../core/block.ts'
import { createMessageBlock } from '../../core/message.ts'
import { processId } from '../../core/process.ts'
import { ProcessSession, type ProcessSink, type ProcessTerminal } from '../../machine/process-session.ts'
import type { Process, ProcessEvent } from '../../ports/computer.ts'
import type { ByteEvent, ProcessBridge, ProcessFrame } from '../../ports/process-bridge.ts'

test('ProcessSession is the sole ordered drain and preserves repeated equal frames', async () => {
  const id = fixtureId()
  const process = new EventProcess([
    { kind: 'stdout', bytes: Uint8Array.from([1]) },
    { kind: 'stdout', bytes: Uint8Array.from([1]) },
    { kind: 'stderr', bytes: Uint8Array.from([2]) },
    { kind: 'exit', code: 0, signal: null },
  ])
  const sink = new MemorySink()
  const bridge = new RecordingBridge()
  const session = new ProcessSession(id, process, sink, bridge)

  assert.deepEqual(await session.settled(), { kind: 'exit', code: 0, signal: null })
  assert.deepEqual(sink.frames.map((frame) => [frame.stream, frame.part.kind === 'text' ? frame.part.text : '']), [
    ['stdout', '1'],
    ['stdout', '1'],
    ['stderr', '2'],
    ['stderr', 'residual'],
  ])
  assert.equal(bridge.accepted, 3)
  assert.equal(bridge.finished, 1)
  assert.deepEqual(sink.terminals, [{ kind: 'exit', code: 0, signal: null }])
  await assert.rejects(session.write(Uint8Array.of(1), new AbortController().signal), /process_stdin_closed/)
})

test('ProcessSession stop closes stdin, waits, escalates and records the observed exit', async () => {
  const process = new StubbornProcess()
  const sink = new MemorySink()
  const session = new ProcessSession(fixtureId(), process, sink, undefined, 1)
  await session.stop()
  assert.equal(process.closed, true)
  assert.equal(process.stopped, true)
  assert.deepEqual(sink.terminals, [{ kind: 'exit', code: null, signal: 'SIGKILL' }])
})

test('ProcessSession still escalates when closing stdin fails', async () => {
  const process = new CloseFailProcess()
  const sink = new MemorySink()
  const session = new ProcessSession(fixtureId(), process, sink, undefined, 1)
  await session.stop()
  assert.equal(process.closed, true)
  assert.equal(process.stopped, true)
  assert.deepEqual(sink.terminals, [{ kind: 'exit', code: null, signal: 'SIGKILL' }])
})

class MemorySink implements ProcessSink {
  readonly frames: ProcessFrame[] = []
  readonly terminals: ProcessTerminal[] = []

  async frame(_id: ProcessId, frame: ProcessFrame): Promise<void> {
    this.frames.push(frame)
  }

  async terminal(_id: ProcessId, event: ProcessTerminal): Promise<void> {
    this.terminals.push(event)
  }
}

class RecordingBridge implements ProcessBridge {
  accepted = 0
  finished = 0

  accept(event: ByteEvent): readonly ProcessFrame[] {
    this.accepted += 1
    return [{ stream: event.kind, part: { kind: 'text', text: String(event.bytes[0]) } }]
  }

  finish(): readonly ProcessFrame[] {
    this.finished += 1
    return [{ stream: 'stderr', part: { kind: 'text', text: 'residual' } }]
  }
}

class EventProcess implements Process {
  private readonly source: readonly ProcessEvent[]
  private consumed = false

  constructor(source: readonly ProcessEvent[]) {
    this.source = source
  }

  async writeStdin(bytes: Uint8Array): Promise<number> {
    return bytes.byteLength
  }

  async closeStdin(): Promise<void> {}

  async *events(): AsyncIterable<ProcessEvent> {
    assert.equal(this.consumed, false)
    this.consumed = true
    yield* this.source
  }

  async stop(): Promise<void> {}
}

class StubbornProcess implements Process {
  closed = false
  stopped = false
  private release: (() => void) | undefined

  async writeStdin(bytes: Uint8Array): Promise<number> {
    return bytes.byteLength
  }

  async closeStdin(): Promise<void> {
    this.closed = true
  }

  async *events(): AsyncIterable<ProcessEvent> {
    await new Promise<void>((resolve) => { this.release = resolve })
    yield { kind: 'exit', code: null, signal: 'SIGKILL' }
  }

  async stop(): Promise<void> {
    this.stopped = true
    this.release?.()
  }
}

class CloseFailProcess extends StubbornProcess {
  override async closeStdin(): Promise<void> {
    this.closed = true
    throw new Error('close failed')
  }
}

function fixtureId(): ProcessId {
  const root = createMessageBlock({ role: 'system', parts: [{ kind: 'text', text: 'root' }] }, provenance('machine', {}))
  const call = createMessageBlock({
    role: 'tool_call',
    tool: toolName('sys_exec'),
    input: { at: { block: root.id } },
    targets: { at: root.id },
  }, provenance('machine', {}), root.id)
  return processId(headName('root'), call.id)
}
