import { decodeUtf8 } from "../utils/utf8.ts"
import type { Block } from "../memory/block.ts"

/** The window's notation for text it did not show: produced by the compiler's fold, refused as content by the
 * materializer, one spelling (circuit-fibsqrt 2026-09-09: typed into two write_file texts with invented addresses,
 * a 411 B file over a 40 kB generator). */
export const FOLD_WORDS = "more characters folded; the whole argument stands at"

export const decodeText = (block: Block): string => {
  return decodeUtf8(block.data())
}

export const textLines = (text: string): string[] => {
  const lines = text.split("\n")
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop()
  return lines
}

/** The lines a window of a text shows within a byte bound, as the compiler shows them and the ledger counts them. */
export type LineSpan = Readonly<{ first: number; last: number; total: number }>

/** From the window's start (line 1 by default) to its end, or as far as the byte bound allows; the one line past
 * the bound is still shown, cut, so a span is never empty on a text that has a line. */
export const shownLines = (lines: readonly string[], resultBytes: number, window?: Readonly<{ start?: number; end?: number }>): LineSpan => {
  const first = Math.min(Math.max(window?.start ?? 1, 1), Math.max(lines.length, 1))
  const wanted = window?.end === undefined ? lines.length : Math.min(window.end, lines.length)
  let count = Math.max(wanted, first - 1) - (first - 1)
  while (count > 1 && Buffer.byteLength(lines.slice(first - 1, first - 1 + count).join("\n")) > resultBytes) count -= 1
  return { first, last: first - 1 + count, total: lines.length }
}
