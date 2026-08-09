import { fault } from "../core/fault.ts"
import type { Bytes } from "../core/codec.ts"
import type { ProcessId } from "../core/process.ts"
import type { Process } from "../ports/computer.ts"
import type { ProcessBridge, ProcessFrame } from "../ports/process-bridge.ts"

/**
 * ProcessSession (§7, §14): controls one active Computer process and is the
 * sole consumer of its ordered event drain. A Step abort never cancels the
 * drain or stops the process; only stop() requests termination, and only the
 * recorded exit proves it. With no bridge, raw stdout/stderr use the opaque
 * blob path.
 */
export type SessionEnd =
  | Readonly<{ kind: "exit"; code: number | null; signal: string | null }>
  | Readonly<{ kind: "lost" }>

/** Machine-side sink: converts frames into process blocks and commits them.
 * The session itself never writes either store (§7). */
export interface SessionSink {
  frame(frame: ProcessFrame): Promise<void>
  end(end: SessionEnd): Promise<void>
}

const rawBridge: ProcessBridge = {
  accept: (event) => [{ stream: event.kind, part: { kind: "bytes", bytes: event.bytes } }],
  finish: () => [],
}

export class ProcessSession {
  readonly id: ProcessId
  private readonly process: Process
  private readonly bridge: ProcessBridge
  private readonly sink: SessionSink
  private readonly lifetime = new AbortController()
  private stdinOpen = true
  private exited = false
  /** Resolves after the terminal record is durably committed. */
  readonly done: Promise<SessionEnd>

  constructor(id: ProcessId, process: Process, bridge: ProcessBridge | undefined, sink: SessionSink) {
    this.id = id
    this.process = process
    this.bridge = bridge ?? rawBridge
    this.sink = sink
    this.done = this.drain()
  }

  private async drain(): Promise<SessionEnd> {
    let end: SessionEnd | undefined
    try {
      for await (const event of this.process.events(this.lifetime.signal)) {
        if (this.exited) {
          // Events after the terminal exit violate the port contract (§7).
          break
        }
        if (event.kind === "exit") {
          for (const frame of this.bridge.finish()) {
            await this.sink.frame(frame)
          }
          this.exited = true
          this.stdinOpen = false
          end = { kind: "exit", code: event.code, signal: event.signal }
          continue
        }
        for (const frame of this.bridge.accept(event)) {
          await this.sink.frame(frame)
        }
      }
    } catch {
      end = undefined
    }
    if (end === undefined) {
      // Stream completion without exit is an adapter fault and produces
      // `lost` (§7). Lost records uncertainty; it never proves termination.
      this.exited = true
      this.stdinOpen = false
      end = { kind: "lost" }
    }
    await this.sink.end(end)
    return end
  }

  /** Stdin writes fault after closeStdin or exit (§7). */
  async writeStdin(bytes: Bytes, signal: AbortSignal): Promise<number> {
    if (!this.stdinOpen || this.exited) {
      throw fault("process_stdin_closed", { process: this.id })
    }
    return this.process.writeStdin(bytes, signal)
  }

  async closeStdin(): Promise<void> {
    if (!this.stdinOpen) return
    this.stdinOpen = false
    await this.process.closeStdin()
  }

  /** Request termination; the drain continues through exit (§7). */
  async stop(): Promise<SessionEnd> {
    this.stdinOpen = false
    await this.process.stop()
    return this.done
  }
}
