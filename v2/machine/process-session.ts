import type { ProcessId } from '../core/block.ts'
import { invariant } from '../core/fault.ts'
import type { Process, ProcessEvent } from '../ports/computer.ts'
import type { ProcessBridge, ProcessFrame } from '../ports/process-bridge.ts'

export type ProcessTerminal = Extract<ProcessEvent, Readonly<{ kind: 'exit' }>> | Readonly<{ kind: 'lost' }>

export interface ProcessSink {
  frame(id: ProcessId, frame: ProcessFrame): Promise<void>
  terminal(id: ProcessId, event: ProcessTerminal): Promise<void>
}

export class ProcessSession {
  readonly id: ProcessId

  private readonly process: Process
  private readonly bridge: ProcessBridge | undefined
  private readonly sink: ProcessSink
  private readonly lifetime = new AbortController()
  private readonly graceMs: number
  private stdinOpen = true
  private terminalEvent: ProcessTerminal | undefined
  private readonly done: Promise<ProcessTerminal>

  constructor(
    id: ProcessId,
    process: Process,
    sink: ProcessSink,
    bridge?: ProcessBridge,
    graceMs = 1_000,
  ) {
    this.id = id
    this.process = process
    this.sink = sink
    this.bridge = bridge
    this.graceMs = graceMs
    this.done = Promise.resolve().then(() => this.drain())
  }

  get active(): boolean {
    return this.terminalEvent === undefined
  }

  async write(bytes: Uint8Array, signal: AbortSignal): Promise<number> {
    invariant(this.stdinOpen && this.active, 'process_stdin_closed')
    return this.process.writeStdin(bytes, signal)
  }

  async closeInput(): Promise<void> {
    if (!this.stdinOpen) return
    invariant(this.active, 'process_stdin_closed')
    this.stdinOpen = false
    await this.process.closeStdin()
  }

  async stop(): Promise<void> {
    if (!this.active) {
      invariant(this.terminalEvent?.kind === 'exit', 'process_lost')
      return
    }
    if (this.stdinOpen) {
      await this.closeInput().catch(() => undefined)
    }
    const timeout = Symbol('timeout')
    let timer: ReturnType<typeof setTimeout> | undefined
    const terminal = await Promise.race([
      this.done,
      new Promise<typeof timeout>((resolve) => { timer = setTimeout(() => resolve(timeout), this.graceMs) }),
    ]).finally(() => {
      if (timer !== undefined) clearTimeout(timer)
    })
    if (terminal === timeout) {
      await this.process.stop()
      await this.done
    }
    invariant(this.terminalEvent?.kind === 'exit', 'process_lost')
  }

  async settled(): Promise<ProcessTerminal> {
    return this.done
  }

  private async drain(): Promise<ProcessTerminal> {
    let terminal: ProcessTerminal | undefined
    try {
      for await (const event of this.process.events(this.lifetime.signal)) {
        invariant(terminal === undefined, 'process_event_after_exit')
        if (event.kind === 'exit') {
          terminal = event
          for (const frame of this.bridge?.finish() ?? []) await this.sink.frame(this.id, frame)
          await this.sink.terminal(this.id, event)
          break
        }
        const frames = this.bridge?.accept(event) ?? [{
          stream: event.kind,
          part: { kind: 'bytes' as const, bytes: event.bytes },
        }]
        for (const frame of frames) await this.sink.frame(this.id, frame)
      }
      if (terminal === undefined) {
        terminal = { kind: 'lost' }
        for (const frame of this.bridge?.finish() ?? []) await this.sink.frame(this.id, frame)
        await this.sink.terminal(this.id, terminal)
      }
    } catch {
      terminal = { kind: 'lost' }
      await this.sink.terminal(this.id, terminal)
    }
    this.stdinOpen = false
    this.terminalEvent = terminal
    return terminal
  }
}
