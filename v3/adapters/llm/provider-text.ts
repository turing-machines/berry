/**
 * The model's words, from the wire to the machine — the ONE place they are
 * transformed, and the only transformations are two, each bought on a tape:
 *
 * - A reasoning marker leaking into the content stream is scrubbed
 *   (observed: minimax emits a stray `</mm:think>` as content at the
 *   reasoning-to-content transition). Streaming-safe: a marker split across
 *   deltas is held back until it either completes and dies, or diverges and
 *   flows. The reasoning TEXT itself is never suppressed — it arrives on
 *   its own channel and is not this stream.
 * - The bare newlines a provider opens the text channel with are dropped
 *   before the first visible character, and never after it.
 *
 * Everything else passes byte for byte. A witness once caught a trimmed
 * trailing newline leaving a process that reads a LINE from stdin waiting
 * forever: the model's text is DATA, and data is not tidied.
 */
const MARKERS = ["<mm:think>", "</mm:think>"] as const

export class ProviderText {
  /** A partial marker, held until it completes or diverges. */
  private held = ""
  private started = false

  /** One content delta in; the text to emit now, or absent when this delta
   * produced nothing visible (a marker, or wire noise before the words). */
  push(raw: string): string | undefined {
    if (raw.length === 0) return undefined
    let buffer = this.held + raw
    for (const marker of MARKERS) buffer = buffer.split(marker).join("")
    let hold = 0
    for (const marker of MARKERS) {
      const max = Math.min(marker.length - 1, buffer.length)
      for (let n = max; n > hold; n -= 1) {
        if (marker.startsWith(buffer.slice(buffer.length - n))) {
          hold = n
          break
        }
      }
    }
    this.held = hold > 0 ? buffer.slice(buffer.length - hold) : ""
    return this.emit(hold > 0 ? buffer.slice(0, buffer.length - hold) : buffer)
  }

  /** The stream ended: a held partial marker was not a marker after all. */
  flush(): string | undefined {
    const rest = this.held
    this.held = ""
    return this.emit(rest)
  }

  private emit(scrubbed: string): string | undefined {
    if (scrubbed.length === 0) return undefined
    const text = this.started ? scrubbed : scrubbed.replace(/^\s+/, "")
    if (text.length === 0) return undefined
    this.started = true
    return text
  }
}
