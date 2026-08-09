import type { Bytes } from "../../core/codec.ts"
import type { ByteEvent } from "../../ports/computer.ts"
import type { ProcessBridge, ProcessFrame } from "../../ports/process-bridge.ts"
import { concatBytes, lineFrame } from "./text-bridge.ts"

/**
 * Whole-stream framing (§7): the entire stdout is one payload — every byte
 * accumulates and finish() returns it as a single bytes frame, so exact
 * artifact bytes (a file, an archive) arrive as one immutable blob. stderr
 * stays line-framed diagnostics. Pure framing: content is never inspected.
 */
export class WholeBridge implements ProcessBridge {
  private stdout: Bytes = new Uint8Array(0)
  private stderr: Bytes = new Uint8Array(0)

  accept(event: ByteEvent): readonly ProcessFrame[] {
    if (event.kind === "stdout") {
      this.stdout = concatBytes(this.stdout, event.bytes)
      return []
    }
    let buffer = concatBytes(this.stderr, event.bytes)
    const frames: ProcessFrame[] = []
    for (;;) {
      const index = buffer.indexOf(0x0a)
      if (index === -1) break
      frames.push(lineFrame("stderr", buffer.slice(0, index)))
      buffer = buffer.slice(index + 1)
    }
    this.stderr = buffer
    return frames
  }

  finish(): readonly ProcessFrame[] {
    const frames: ProcessFrame[] = []
    if (this.stdout.byteLength > 0) {
      frames.push({ stream: "stdout", part: { kind: "bytes", bytes: this.stdout } })
    }
    if (this.stderr.byteLength > 0) frames.push(lineFrame("stderr", this.stderr))
    this.stdout = new Uint8Array(0)
    this.stderr = new Uint8Array(0)
    return frames
  }
}
