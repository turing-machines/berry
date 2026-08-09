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
    /** One NAMED file of a files-framed stream (§7): the program that read
     * it declares its path and type in the frame header — the launch
     * boundary's own agent speaking, never the sink sniffing. */
    | Readonly<{ kind: "file"; path: string; mediaType: string; bytes: Bytes }>
}>

/**
 * Declared framing for a launch (§7): "lines" frames stdout by newline;
 * "whole" accumulates the entire stdout as one bytes frame — exact artifact
 * bytes arrive as one immutable blob. "files" and "tree" both frame stdout
 * as a stream of NAMED files (`file <size> <mediaType> <path>` header
 * lines, each followed by exactly that many raw bytes); what the names
 * MEAN is the declaration's second half — "files" are loose artifacts,
 * each standing as its own blob with the result pairing path to block,
 * while "tree" gathers them under one minted manifest: the road a whole
 * directory takes into one address. The declaration decides, never a
 * count. Framing is declared at the launch boundary (tool descriptor or
 * sys_exec input), never signalled in-band.
 */
export type StreamFraming = "lines" | "whole" | "files" | "tree"

export interface ProcessBridge {
  /** Called exactly once per stdout/stderr event, in order. */
  accept(event: ByteEvent): readonly ProcessFrame[]
  /** Called exactly once, before exit is recorded; flushes residual framing
   * state as frames (malformed residue comes back as bytes). */
  finish(): readonly ProcessFrame[]
}
