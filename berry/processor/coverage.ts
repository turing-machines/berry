import type { Block } from "../memory/block.ts"
import { isJsonObject, type Json } from "../utils/json.ts"
import { decodeUtf8 } from "../utils/utf8.ts"
import type { Window } from "./invocation.ts"
import { shownLines, textLines } from "./text.ts"

/** Presentation coverage: what a computation was shown in part. The compiler feeds it
 * in the one pass that projects the window, from the window's base, so it costs no read of its own; the machine
 * knows what it offered, never what the model read, understood or needs, and the account is a fact about offers.
 * Two sources make the first slice: a stream past the inline bound, shown as its head with its address, where a
 * later loads extend the presented ranges; and a file read_file returned in a window shorter than itself, where the
 * union of the windows shown stands and a later read_file of the path extends it. A child's coverage never
 * transfers to its caller: each window folds its own line. */
export class PresentationCoverage {
  readonly #streams = new Map<string, { address: string; bytes: number; head: number; spans: { first: number; last: number }[] }>()
  readonly #files = new Map<string, Readonly<{ address: string; total: number; spans: readonly Readonly<{ first: number; last: number }>[] }>>()

  /** A result offered: the streams a receipt names by address and head, or the window of a file. */
  offered(tool: string | undefined, block: Block, value: Json | undefined, args: Json | undefined, window: Window | undefined, resultBytes: number): void {
    const tracked = this.#streams.get(block.address.toString())
    if (tool === "load" && tracked !== undefined) {
      const data = block.data()
      let first = 0, last = Math.min(data.length, resultBytes)
      if (window?.kind === "bytes") {
        first = window.start
        last = Math.min(data.length, window.end ?? data.length, first + resultBytes)
      } else {
        try {
          const text = decodeUtf8(data)
          const lines = textLines(text)
          const span = shownLines(lines, resultBytes, window)
          first = lines.slice(0, span.first - 1).reduce((n, line) => n + Buffer.byteLength(line) + 1, 0)
          last = Math.min(data.length, first + Buffer.byteLength(lines.slice(span.first - 1, span.last).join("\n")) + 1, first + resultBytes)
        } catch { /* Binary presentation is bounded by bytes. */ }
      }
      if (last > first) tracked.spans.push({ first, last: last - 1 })
      const spans = union(tracked.spans)
      if (spans.length === 1 && spans[0]!.first === 0 && spans[0]!.last >= tracked.bytes - 1) this.#streams.delete(block.address.toString())
    }
    if (tool === "read_file") {
      const path = isJsonObject(args) ? args["path"] : undefined
      if (typeof path !== "string") return
      let text: string
      try { text = decodeUtf8(block.data()) } catch { return }
      const span = shownLines(textLines(text), resultBytes, window)
      const held = this.#files.get(path)
      this.#files.set(path, { address: block.address.toString(), total: span.total, spans: [...(held?.address === block.address.toString() ? held.spans : []), { first: span.first, last: span.last }] })
      return
    }
    if (value === undefined) return
    for (const stream of streamsOf(value)) {
      const key = stream.address.replace(/^sha256:/, "")
      if (!block.edges.some(edge => edge.toString() === key)) continue
      const previous = this.#streams.get(key)
      this.#streams.set(key, { address: stream.address, bytes: stream.bytes, head: stream.head.length, spans: [...(previous?.spans ?? []), { first: 0, last: Buffer.byteLength(stream.head) - 1 }] })
    }
  }

  /** The account, one entry per source still shown in part, streams first, then files by the union of their windows. */
  account(): readonly string[] {
    const files = [...this.#files.entries()].flatMap(([path, { total, spans }]) => {
      const merged = union(spans)
      if (merged.length === 1 && merged[0]!.first <= 1 && merged[0]!.last >= total) return []
      const next = merged.find((span) => span.first <= 1)?.last ?? 0
      return [`${path} (${total} lines; lines ${merged.map((span) => `${span.first}:${span.last}`).join(", ")} shown; read_file {"path":${JSON.stringify(path)},"start_line":${next + 1}} reads on)`]
    })
    return [...this.#streams.values()].map(stream => `${stream.address} (${stream.bytes} bytes; the first ${stream.head} characters shown; load {from} reads on)`).concat(files)
  }
}

/** The stream objects a receipt carries: an address, its byte count and the head shown, as receipt.ts spells them. */
const streamsOf = (value: Json): readonly Readonly<{ address: string; bytes: number; head: string }>[] => {
  if (!isJsonObject(value)) return Array.isArray(value) ? value.flatMap(streamsOf) : []
  const address = value["address"], bytes = value["bytes"], head = value["head"]
  if (typeof address === "string" && typeof bytes === "number" && typeof head === "string") return [{ address, bytes, head }]
  return Object.values(value).flatMap(streamsOf)
}

/** The union of line spans: overlapping or adjacent spans merge; lines 1 to 20 and 18 to 30 cover 1 to 30. */
const union = (spans: readonly Readonly<{ first: number; last: number }>[]): Readonly<{ first: number; last: number }>[] => {
  const sorted = [...spans].sort((a, b) => a.first - b.first)
  const out: { first: number; last: number }[] = []
  for (const span of sorted) {
    const last = out.at(-1)
    if (last !== undefined && span.first <= last.last + 1) last.last = Math.max(last.last, span.last)
    else out.push({ first: span.first, last: span.last })
  }
  return out
}
