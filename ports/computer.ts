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

/** A program as the Computer receives it (§11.8): the bytes plus the
 * media type its blob descriptor declared — projection carries the type,
 * it is never sniffed from content. */
export type Program = Readonly<{ bytes: Bytes; mediaType?: string }>

/** §11.3: where the content-addressed copy lands. `workspace` — the
 * workspace root: the program's own location IS the workspace, so the
 * filesystem prior (assets beside the program file) holds, and the
 * workspace manifest — the author's word — governs it; a live server built
 * on that prior served 500s for every asset from a hidden copy store.
 * `isolated` — the sealed program store: a tool body is the machine's
 * hands, never subject to the workspace manifest. */
export type ProgramHome = "workspace" | "isolated"

/**
 * §11.8/§13.1: the one program contract — what the Computer executes. A
 * program is `#!` bytes, an ELF image, or bytes whose declared media
 * type names an interpreter argv here; everything else is content. One
 * table, two consumers: the route reader consults the keys, the host
 * adapter execs the argv — a second table would let them disagree. A
 * live machine faulted a lawful Node server twice for a missing `#!`
 * while its own descriptor already said `text/javascript`.
 */
export const PROGRAM_INTERPRETERS: Readonly<{ [mediaType: string]: readonly string[] }> = {
  "text/javascript": ["node"],
  "text/x-python": ["python3"],
  "application/x-sh": ["bash"],
}

export interface Computer {
  /** `env` carries per-process capability HANDOVER (§12.8: a
   * provisioned view's wire and guard addresses) merged over the
   * composition's sealed program environment — the one lawful road
   * for a value that must reach exactly one program and never a
   * block. */
  spawn(id: ProcessId, program: Program, args: readonly string[], signal: AbortSignal, home: ProgramHome, env?: Readonly<{ [name: string]: string }>): Promise<Process>
}

export interface Process {
  writeStdin(bytes: Bytes, signal: AbortSignal): Promise<number>
  closeStdin(): Promise<void>
  events(signal: AbortSignal): AsyncIterable<ProcessEvent>
  stop(): Promise<void>
  /** §11.12: after the exit — does the process's own group still hold
   * live members? A shell that backgrounded children and died leaves
   * them running invisibly; the machine states the fact instead of
   * settling a silent ok over escapees. Absent means unknowable. */
  lingers?(): boolean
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
