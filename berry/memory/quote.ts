import type { Address } from "./address.ts"
import type { Output, Part } from "./block.ts"
import { contentJson, partJson } from "./block.ts"
import { CanonicalCodec, type Json } from "./codec.ts"
import type { Memory } from "./memory.ts"
import { Payload } from "./payload.ts"

type QuotePart = Extract<Part, { kind: "quote" }>

/** THE INLINE BOUND: text at most this many bytes rests copied inside the
 * result that observed it; longer text rests once as an addressed value
 * the result quotes. Below it a copy costs less than an entry; above it
 * the address is the thing the model will want to name — to page it, to
 * place it as a file, to hand it on — and a copy would leave it nameless. */
export const INLINE_BYTES = 2_048

/** THE VALUE'S TEXT: the one reading every projection of a recorded value
 * shares — the page `load` slices, the quote the compiler renders, the
 * text the glass draws. A text payload reads as its characters; any other
 * payload as its descriptor; an output as its words — its text items
 * joined, the report a child returns — and a record whose every part is a
 * word likewise; any other record as the canonical notation of its content.
 * Calls, status, continuation and usage are not words and never count (a
 * parent once paged a returned report by line and met one JSON line of
 * 19 002 characters). Stated once so a page and a quote of the same value
 * can never disagree by a character. */
export class Quote {
  static #json = new CanonicalCodec()

  static text(memory: Memory, address: Address): string {
    const block = memory.get(address)
    if (block === undefined) throw new Error(`quote source is not in memory: ${address}`)
    switch (block.body.kind) {
      case "input":
      case "data":
      case "result": {
        const parts = block.body.content
        return parts.length > 0 && parts.every((part) => part.kind === "text")
          ? parts.map((part) => part.kind === "text" ? part.text : "").join("\n")
          : Quote.#json.stringify(contentJson(block.body.content))
      }
      case "output":
        return block.body.items.flatMap((item) => item.kind === "text" ? [item.text] : []).join("\n")
      case "bytes": {
        const payload = Payload.open(memory, address)
        return payload.isText() ? payload.text() : Quote.#json.stringify({ mediaType: block.body.mediaType, size: block.body.size })
      }
    }
  }

  static outputJson(output: Output): Json {
    return {
      status: output.status,
      items: output.items.map((item): Json => item.kind === "call"
        ? { kind: "call", tool: item.tool, args: item.args }
        : partJson(item)),
    }
  }

  /** THE LINE COORDINATE: a page is addressed by a 1-based line and, only
   * when one line alone exceeds the window, a 0-based column within it —
   * the coordinate a preview, `grep -n` and every reader on the market
   * speaks — while the record's quote slices in characters. These two maps
   * are the one bridge, so a page, a zipper cut and a folded stub can never
   * name a different place for the same character. A trailing newline opens
   * no further line: the count `wc -l` gives. */
  static lineOf(text: string, at: number): Readonly<{ offset: number; column: number }> {
    let line = 1
    let start = 0
    for (let index = 0; index < at && index < text.length; index += 1) {
      if (text.charCodeAt(index) === 10) {
        line += 1
        start = index + 1
      }
    }
    return { offset: line, column: at - start }
  }

  /** The character index where a 1-based line starts, or undefined past the
   * last line. */
  static indexOf(text: string, offset: number): number | undefined {
    if (offset < 1) return undefined
    let start = 0
    for (let line = 1; line < offset; line += 1) {
      const newline = text.indexOf("\n", start)
      if (newline < 0) return undefined
      start = newline + 1
    }
    return text === "" ? (offset === 1 ? 0 : undefined) : start < text.length ? start : undefined
  }

  /** The number of lines a text holds, as `wc -l` and a preview count them. */
  static lineCount(text: string): number {
    if (text === "") return 0
    let count = 1
    for (let index = 0; index < text.length - 1; index += 1) if (text.charCodeAt(index) === 10) count += 1
    return count
  }

  /** The continuation as a load spells it: `with offset L`, and the column
   * only when the place is inside a line. */
  static spelled(coordinate: Readonly<{ offset: number; column: number }>): string {
    return `with offset ${coordinate.offset}${coordinate.column > 0 ? ` column ${coordinate.column}` : ""}`
  }

  /** The quoted slice: the source's text between the part's bounds. */
  static of(memory: Memory, part: QuotePart): string {
    const text = Quote.text(memory, part.block)
    return part.offset === undefined && part.end === undefined ? text : text.slice(part.offset ?? 0, part.end ?? text.length)
  }
}
