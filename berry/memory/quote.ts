import type { Address } from "./address.ts"
import type { Completion, Part } from "./block.ts"
import { contentJson } from "./block.ts"
import { CanonicalCodec, type Json } from "./codec.ts"
import type { Memory } from "./memory.ts"
import { Payload } from "./payload.ts"

export type QuotePart = Extract<Part, { kind: "quote" }>

/** THE INLINE BOUND: text at most this many bytes rests copied inside the
 * result that observed it; longer text rests once as an addressed value
 * the result quotes. Below it a copy costs less than an entry; above it
 * the address is the thing the model will want to name — to page it, to
 * place it as a file, to hand it on — and a copy would leave it nameless. */
export const INLINE_BYTES = 2_048

/** THE VALUE'S TEXT: the one reading every projection of a recorded value
 * shares — the page `load` slices, the quote the compiler renders, the
 * text the glass draws. A text payload reads as its characters; any other
 * payload as its descriptor; a record as the canonical notation of its
 * content; an output as its words, its calls, and its stop — reasoning is
 * not words and never counts. Stated once so a page and a quote of the
 * same value can never disagree by a character. */
export class Quote {
  static #json = new CanonicalCodec()

  static text(memory: Memory, address: Address): string {
    const block = memory.get(address)
    if (block === undefined) throw new Error(`quote source is not in memory: ${address}`)
    switch (block.body.kind) {
      case "input":
      case "data":
      case "result":
        return Quote.#json.stringify(contentJson(block.body.content))
      case "output":
        return Quote.#json.stringify(Quote.completionJson(block.body.completion))
      case "bytes": {
        const payload = Payload.open(memory, address)
        return payload.isText() ? payload.text() : Quote.#json.stringify({ mediaType: block.body.mediaType, size: block.body.size })
      }
    }
  }

  static completionJson(completion: Completion): Json {
    return {
      stop: completion.stop,
      content: contentJson(completion.content),
      ...(completion.call === undefined ? {} : { call: completion.call as unknown as Json }),
      ...(completion.calls === undefined ? {} : { calls: completion.calls as unknown as Json }),
    }
  }

  /** The quoted slice: the source's text between the part's bounds. */
  static of(memory: Memory, part: QuotePart): string {
    const text = Quote.text(memory, part.block)
    return part.offset === undefined && part.end === undefined ? text : text.slice(part.offset ?? 0, part.end ?? text.length)
  }
}
