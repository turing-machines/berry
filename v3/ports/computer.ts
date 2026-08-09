import type { Bytes } from "../core/codec.ts"
import type { ProcessId } from "../core/process.ts"

/**
 * Computer is an external execution environment behind a port (§7) — not an
 * implementation of a shared execution abstraction with the LLM. Core never
 * imports filesystem, shell or OS process APIs. Files, devices and sockets
 * are accessed by programs running in Computer; their bytes cross Berry only
 * through process streams or Machine ingress.
 */
export type ProcessEvent =
  | Readonly<{ kind: "stdout"; bytes: Bytes }>
  | Readonly<{ kind: "stderr"; bytes: Bytes }>
  | Readonly<{ kind: "exit"; code: number | null; signal: string | null }>

export type ByteEvent = Extract<ProcessEvent, Readonly<{ kind: "stdout" | "stderr" }>>

export interface Process {
  writeStdin(bytes: Bytes, signal: AbortSignal): Promise<number>
  closeStdin(): Promise<void>
  /** Consumed exactly once, by ProcessSession, under its lifetime signal.
   * Events preserve observed order, contain exactly one terminal `exit` and
   * nothing after it; completion without exit is an adapter fault (§7). */
  events(signal: AbortSignal): AsyncIterable<ProcessEvent>
  /** The only termination request: close stdin, wait a configured grace
   * period, then escalate (§7). Only a recorded exit proves termination. */
  stop(): Promise<void>
}

export interface Computer {
  /** Machine derives and passes the ProcessId before any process starts; an
   * adapter must never associate the same ID with two processes (§7). */
  exec(id: ProcessId, program: Bytes, args: readonly string[], signal: AbortSignal): Promise<Process>
}
