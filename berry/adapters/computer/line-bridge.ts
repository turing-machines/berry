import type { Bytes } from "../../core/codec.ts"
import type { ProcessBridge, ProcessEvent, ProcessFrame } from "../../ports/computer.ts"

const utf8Strict = new TextDecoder("utf-8", { fatal: true })

/**
 * A newline framing bridge (§11.6): complete lines become units; the
 * unfinished tail waits in the buffer and dies with the session; bytes
 * that are not UTF-8 return as `bytes`, never dropped or thrown. A line
 * is a framing boundary, never an admission boundary: consecutive text
 * lines of one event coalesce into one frame — a 12-line interpreter
 * crash arriving in one write is one unit, not twelve commits and
 * twelve deliveries on the launching Head, which is exactly what a live
 * record shows. The bridge owns framing only — meaning belongs to the
 * consumer.
 */
export class LineBridge implements ProcessBridge {
  private readonly buffers = new Map<"stdout" | "stderr", Bytes>()

  accept(event: Extract<ProcessEvent, Readonly<{ kind: "stdout" | "stderr" }>>): readonly ProcessFrame[] {
    const held = this.buffers.get(event.kind) ?? new Uint8Array(0)
    const joined = new Uint8Array(held.byteLength + event.bytes.byteLength)
    joined.set(held, 0)
    joined.set(event.bytes, held.byteLength)

    const frames: ProcessFrame[] = []
    let start = 0
    for (let i = 0; i < joined.byteLength; i += 1) {
      if (joined[i] !== 0x0a) continue
      frames.push(this.lineFrame(event.kind, joined.slice(start, i)))
      start = i + 1
    }
    this.buffers.set(event.kind, joined.slice(start))
    return coalesceText(frames)
  }

  finish(): readonly ProcessFrame[] {
    const frames: ProcessFrame[] = []
    for (const stream of ["stdout", "stderr"] as const) {
      const held = this.buffers.get(stream)
      if (held !== undefined && held.byteLength > 0) frames.push(this.lineFrame(stream, held))
      this.buffers.delete(stream)
    }
    return frames
  }

  /** The one line reading — a framing subclass may refine what a
   * complete line means, never how bytes split (§11.6: one splitter). */
  protected lineFrame(stream: "stdout" | "stderr", bytes: Bytes): ProcessFrame {
    try {
      return { stream, part: { kind: "text", text: utf8Strict.decode(bytes) } }
    } catch {
      return { stream, part: { kind: "bytes", bytes } } // total over bytes (§11.6)
    }
  }
}

/** §11.6: consecutive same-stream text frames become one frame, the
 * lines rejoined by the newline the splitter consumed; any other kind —
 * a file unit, undecodable bytes — breaks the run, so refined framings
 * keep their per-unit identity and order is untouched. */
const coalesceText = (frames: readonly ProcessFrame[]): readonly ProcessFrame[] => {
  const out: ProcessFrame[] = []
  for (const frame of frames) {
    const last = out.at(-1)
    if (frame.part.kind === "text" && last !== undefined && last.part.kind === "text" && last.stream === frame.stream) {
      out[out.length - 1] = { stream: last.stream, part: { kind: "text", text: `${last.part.text}\n${frame.part.text}` } }
      continue
    }
    out.push(frame)
  }
  return out
}
