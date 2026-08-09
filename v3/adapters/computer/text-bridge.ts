import type { Bytes } from "../../core/codec.ts"
import type { ByteEvent } from "../../ports/computer.ts"
import type { ProcessBridge, ProcessFrame } from "../../ports/process-bridge.ts"

/**
 * Newline text framing (§7): each complete line decodes as one text frame;
 * a line that is not valid UTF-8 returns as bytes — the bridge is total over
 * bytes and never drops or raises. Only uncommitted framing state is
 * buffered, per stream, and it dies with the session.
 */
const NEWLINE = 0x0a

export const concatBytes = (a: Bytes, b: Bytes): Bytes => {
  const joined = new Uint8Array(a.byteLength + b.byteLength)
  joined.set(a, 0)
  joined.set(b, a.byteLength)
  return joined
}

export const lineFrame = (stream: "stdout" | "stderr", line: Bytes): ProcessFrame => {
  try {
    return { stream, part: { kind: "text", text: new TextDecoder("utf-8", { fatal: true }).decode(line) } }
  } catch {
    return { stream, part: { kind: "bytes", bytes: line } }
  }
}

export class TextBridge implements ProcessBridge {
  private readonly buffers: { stdout: Bytes; stderr: Bytes } = {
    stdout: new Uint8Array(0),
    stderr: new Uint8Array(0),
  }

  accept(event: ByteEvent): readonly ProcessFrame[] {
    const stream = event.kind
    let buffer = concatBytes(this.buffers[stream], event.bytes)
    const frames: ProcessFrame[] = []
    for (;;) {
      const index = buffer.indexOf(NEWLINE)
      if (index === -1) break
      frames.push(lineFrame(stream, buffer.slice(0, index)))
      buffer = buffer.slice(index + 1)
    }
    this.buffers[stream] = buffer
    return frames
  }

  finish(): readonly ProcessFrame[] {
    const frames: ProcessFrame[] = []
    for (const stream of ["stdout", "stderr"] as const) {
      const rest = this.buffers[stream]
      if (rest.byteLength > 0) {
        frames.push(lineFrame(stream, rest))
        this.buffers[stream] = new Uint8Array(0)
      }
    }
    return frames
  }
}
