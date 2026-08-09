import type { Bytes } from "../../core/codec.ts"
import type { ByteEvent } from "../../ports/computer.ts"
import type { ProcessBridge, ProcessFrame } from "../../ports/process-bridge.ts"
import { concatBytes, lineFrame } from "./text-bridge.ts"

/**
 * Files framing (§7): stdout is a stream of NAMED files — the road a whole
 * directory takes into one tree. Each file is one header line
 *
 *   file <size> <mediaType> <path>\n
 *
 * followed by exactly <size> raw bytes and one trailing newline. The path
 * is the header's tail, so paths with spaces survive; the mediaType is one
 * token, as media types are. Pure framing: content is never inspected, and
 * the bridge is total — a stdout line that is not a header returns as the
 * text it plainly is, and an incomplete file at stream end returns as raw
 * bytes rather than being dropped. stderr stays line-framed diagnostics.
 */
const HEADER = /^file (\d{1,15}) (\S+\/\S+) (.+)$/

const NEWLINE = 0x0a

export class FilesBridge implements ProcessBridge {
  private stdout: Bytes = new Uint8Array(0)
  private stderr: Bytes = new Uint8Array(0)
  /** The file whose header arrived and whose bytes have not, yet. */
  private pending: Readonly<{ path: string; mediaType: string; size: number }> | undefined

  accept(event: ByteEvent): readonly ProcessFrame[] {
    if (event.kind === "stderr") {
      let buffer = concatBytes(this.stderr, event.bytes)
      const frames: ProcessFrame[] = []
      for (;;) {
        const index = buffer.indexOf(NEWLINE)
        if (index === -1) break
        frames.push(lineFrame("stderr", buffer.slice(0, index)))
        buffer = buffer.slice(index + 1)
      }
      this.stderr = buffer
      return frames
    }
    this.stdout = concatBytes(this.stdout, event.bytes)
    return this.drain()
  }

  private drain(): readonly ProcessFrame[] {
    const frames: ProcessFrame[] = []
    for (;;) {
      if (this.pending !== undefined) {
        // The header promised <size> bytes plus its trailing newline.
        if (this.stdout.byteLength < this.pending.size + 1) return frames
        const bytes = this.stdout.slice(0, this.pending.size)
        const after = this.stdout[this.pending.size]
        frames.push({
          stream: "stdout",
          part: { kind: "file", path: this.pending.path, mediaType: this.pending.mediaType, bytes },
        })
        // Consume the trailing newline when it stands where promised; a
        // stream that broke its own protocol keeps every byte — the next
        // scan reads them as the lines or residue they are.
        this.stdout = this.stdout.slice(this.pending.size + (after === NEWLINE ? 1 : 0))
        this.pending = undefined
        continue
      }
      const index = this.stdout.indexOf(NEWLINE)
      if (index === -1) return frames
      const line = this.stdout.slice(0, index)
      this.stdout = this.stdout.slice(index + 1)
      let header: RegExpExecArray | null = null
      try {
        header = HEADER.exec(new TextDecoder("utf-8", { fatal: true }).decode(line))
      } catch {
        header = null
      }
      if (header === null) {
        // Not protocol: the line is what it plainly is.
        frames.push(lineFrame("stdout", line))
        continue
      }
      this.pending = { path: header[3]!, mediaType: header[2]!, size: Number(header[1]!) }
    }
  }

  finish(): readonly ProcessFrame[] {
    const frames: ProcessFrame[] = []
    if (this.pending !== undefined || this.stdout.byteLength > 0) {
      // An incomplete file or unframed residue: malformed input returns as
      // bytes, never dropped (§7 totality).
      if (this.stdout.byteLength > 0) frames.push({ stream: "stdout", part: { kind: "bytes", bytes: this.stdout } })
      this.pending = undefined
      this.stdout = new Uint8Array(0)
    }
    if (this.stderr.byteLength > 0) {
      frames.push(lineFrame("stderr", this.stderr))
      this.stderr = new Uint8Array(0)
    }
    return frames
  }
}
