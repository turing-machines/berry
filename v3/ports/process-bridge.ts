import type { JsonValue } from "../core/json.ts"
import type { Bytes } from "../core/codec.ts"
import type { ByteEvent } from "./computer.ts"

/**
 * Optional framing port for a launched session (§7). The bridge may frame
 * and decode the byte stream but cannot call Machine or either store. It is
 * total over bytes: malformed or incomplete input returns as `bytes`, never
 * dropped or raised. It preserves input byte order and frame order, never
 * relabels streams, and buffers only uncommitted framing state — transport
 * state that dies with the ProcessSession.
 */
export type ProcessFrame = Readonly<{
  stream: "stdout" | "stderr"
  part:
    | Readonly<{ kind: "text"; text: string }>
    | Readonly<{ kind: "json"; value: JsonValue }>
    | Readonly<{ kind: "bytes"; bytes: Bytes }>
}>

/**
 * Declared framing for a launch (§7): "lines" frames stdout by newline;
 * "whole" accumulates the entire stdout as one bytes frame — exact artifact
 * bytes arrive as one immutable blob. Framing is declared at the launch
 * boundary (tool descriptor or sys_exec input), never signalled in-band.
 */
export type StreamFraming = "lines" | "whole"

export interface ProcessBridge {
  /** Called exactly once per stdout/stderr event, in order. */
  accept(event: ByteEvent): readonly ProcessFrame[]
  /** Called exactly once, before exit is recorded; flushes residual framing
   * state as frames (malformed residue comes back as bytes). */
  finish(): readonly ProcessFrame[]
}
