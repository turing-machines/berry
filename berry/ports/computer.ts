import type { JsonValue } from "../core/json.ts"
import type { Bytes } from "../core/codec.ts"
import type { ProcessId } from "../core/names.ts"

/**
 * The Computer port (§11): an external execution environment reached
 * through spawn and pipes. Core imports no filesystem, shell or OS
 * process APIs (§11.3); files, devices and sockets are program
 * business, crossing Berry only as process streams or Machine ingress.
 */
export type ProcessEvent =
  | Readonly<{ kind: "stdout"; bytes: Bytes }>
  | Readonly<{ kind: "stderr"; bytes: Bytes }>
  | Readonly<{ kind: "exit"; code: number | null; signal: string | null }>

export interface Computer {
  spawn(id: ProcessId, program: Bytes, args: readonly string[], signal: AbortSignal): Promise<Process>
}

export interface Process {
  writeStdin(bytes: Bytes, signal: AbortSignal): Promise<number>
  closeStdin(): Promise<void>
  events(signal: AbortSignal): AsyncIterable<ProcessEvent>
  stop(): Promise<void>
}

/** One decoded unit of process output (§11.6-7). */
export type ProcessFrame = Readonly<{
  stream: "stdout" | "stderr"
  part:
    | Readonly<{ kind: "text"; text: string }>
    | Readonly<{ kind: "json"; value: JsonValue }>
    | Readonly<{ kind: "bytes"; bytes: Bytes }>
    | Readonly<{ kind: "file"; path: string; mediaType: string; bytes: Bytes }>
}>

/**
 * An optional composition-supplied framing decoder (§11.6): total over
 * bytes — malformed or incomplete input returns as `bytes`, never
 * dropped or thrown; preserves byte and frame order; never relabels
 * streams; buffers only uncommitted framing state that dies with the
 * session; receives `accept` once per event and `finish` once before
 * exit; can call neither Machine nor a store.
 */
export interface ProcessBridge {
  accept(event: Extract<ProcessEvent, Readonly<{ kind: "stdout" | "stderr" }>>): readonly ProcessFrame[]
  finish(): readonly ProcessFrame[]
}
