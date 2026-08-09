import type { Bytes } from "../../core/codec.ts"
import type { ProcessBridge, ProcessEvent, ProcessFrame } from "../../ports/computer.ts"

const utf8Strict = new TextDecoder("utf-8", { fatal: true })

/**
 * A newline framing bridge (§11.6): complete lines become text frames;
 * the unfinished tail waits in the buffer and dies with the session;
 * bytes that are not UTF-8 return as `bytes`, never dropped or thrown.
 * The bridge owns framing only — meaning belongs to the consumer.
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
    return frames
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
