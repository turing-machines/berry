import type { Passage } from "./reflection-evidence.ts"

/** Bytes a model reads for one token: the machine's one estimate (a window of N tokens holds 4N bytes). */
export const BYTES_PER_TOKEN = 4
/** The least of a passage that still says something; below it a passage is thinned out instead of cut further. */
const LEAST = 160
/** Order of shortening: the assistant's words first, heard voices next, the person's own words last. */
const TIER = (passage: Passage): number => passage.role === "person" ? 2 : passage.role === "heard" ? 1 : 0

const bytes = (text: string): number => Buffer.byteLength(text)
/** Cut to at most `limit` bytes of UTF-8 without splitting a character. */
const cut = (text: string, limit: number): string => {
  if (bytes(text) <= limit) return text
  let end = Math.min(text.length, limit)
  while (end > 0 && bytes(text.slice(0, end)) > limit) end = Math.floor(end * 0.9)
  return text.slice(0, end)
}
/** The framing a passage costs beyond its text: its source, role and attribution fields. */
const overhead = (passage: Passage): number => 96 + bytes(passage.via) + bytes(passage.from)

/** Fits passages into `budget` bytes, in their order. Everything that fits goes whole. Otherwise nothing is dropped:
 * within the lowest tier the longest passages are shortened first, to one common length (water filling), before a
 * higher tier is touched, so the person's words are the last to be cut. Only when even the least of every passage
 * exceeds the budget are passages thinned out, evenly across the span and lowest tier first. A shortened passage is
 * marked partial. */
export const fitPassages = (passages: readonly Passage[], budget: number): readonly Passage[] => {
  if (!Number.isFinite(budget) || budget <= 0) return []
  const total = (held: readonly Passage[]) => held.reduce((sum, passage) => sum + overhead(passage) + bytes(passage.text), 0)
  if (total(passages) <= budget) return passages
  let kept = [...passages]
  // Thinning: when even the least of each passage cannot fit, drop evenly from the lowest tier present.
  while (kept.reduce((sum, passage) => sum + overhead(passage) + Math.min(LEAST, bytes(passage.text)), 0) > budget && kept.length > 1) {
    const tier = Math.min(...kept.map(TIER))
    const candidates = kept.map((passage, index) => ({ passage, index })).filter(held => TIER(held.passage) === tier)
    const excess = kept.reduce((sum, passage) => sum + overhead(passage) + Math.min(LEAST, bytes(passage.text)), 0) - budget
    const each = overhead(candidates[0]!.passage) + LEAST
    const drop = Math.min(candidates.length, Math.max(1, Math.ceil(excess / each)))
    const step = candidates.length / drop
    const gone = new Set(Array.from({ length: drop }, (_, n) => candidates[Math.floor(n * step)]!.index))
    kept = kept.filter((_, index) => !gone.has(index))
  }
  const limits = kept.map(passage => bytes(passage.text))
  for (let tier = 0; tier <= 2; tier++) {
    const over = limits.reduce((sum, limit, index) => sum + overhead(kept[index]!) + limit, 0) - budget
    if (over <= 0) break
    const members = kept.map((_, index) => index).filter(index => TIER(kept[index]!) === tier && limits[index]! > LEAST)
    if (!members.length) continue
    // The common length L that removes the excess from this tier: the largest L with Σ max(0, size - L) ≥ excess.
    const sizes = members.map(index => limits[index]!).sort((a, b) => b - a)
    let length = LEAST, removed = 0
    for (let n = 0; n < sizes.length; n++) {
      const next = n + 1 < sizes.length ? Math.max(sizes[n + 1]!, LEAST) : LEAST
      const gain = (sizes[n]! - next) * (n + 1)
      if (removed + gain >= over) { length = Math.max(LEAST, Math.floor(sizes[n]! - (over - removed) / (n + 1))); break }
      removed += gain
    }
    for (const index of members) limits[index] = Math.min(limits[index]!, length)
  }
  return kept.map((passage, index) => {
    const text = cut(passage.text, limits[index]!)
    return text === passage.text ? passage : { ...passage, text, complete: false }
  })
}
