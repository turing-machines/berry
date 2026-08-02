import { alive } from '../../src/core/image.ts'
import { quoteText } from '../../src/core/view.ts'
import { tapeView, type Block } from './machine'

/**
 * The tape's shared lexicon: the type marks and colors, the lane palette,
 * and the one-line block summaries. Both projections of the tape — the
 * list and the graph — speak this exact vocabulary, so a block looks the
 * same wherever it shows.
 */

export const TYPE: Record<string, { mark: string; color: string }> = {
  user: { mark: 'U', color: '#2f6fd0' },
  assistant: { mark: 'A', color: '#15803d' },
  call: { mark: '→', color: '#0e7490' },
  result: { mark: '←', color: '#64748b' },
  set: { mark: '⊕', color: '#7c3aed' },
  ref: { mark: '⊗', color: '#c2410c' },
  data: { mark: 'D', color: '#b91c1c' },
}

export const LANES = ['#0e7490', '#7c3aed', '#c2410c', '#15803d', '#b91c1c', '#2f6fd0']

/** A screen's stable color: its id hashed into the lane palette. */
export const laneColor = (id: string) => {
  let h = 0
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return LANES[h % LANES.length]!
}

export const oneLine = (v: unknown, n: number) =>
  String(typeof v === 'string' ? v : JSON.stringify(v))
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, n)

// Interpretation comes from the core's own pure readers (alive, quoteText)
// over the display's block store — never a local mirror: a projection
// re-deriving a core predicate with its own rule is how a display comes
// to lie about the tape (a grant once rendered as "cleared").

export function summary(b: Block): string {
  const p = b.payload
  if (b.type === 'call') return `${p?.name}(${oneLine(p?.args ?? '', 70)})`
  if (b.type === 'result')
    return `${p?.name} ← ${oneLine(p?.output ?? quoteText(tapeView, b) ?? '', 70)}`
  if (b.type === 'set')
    return `${p?.key}${
      alive(b) ? (p?.value == null && p?.at ? ` → ${p.at}` : '') : ' (cleared)'
    }`
  if (b.type === 'ref') return `${p?.name} → ${String(p?.at ?? '').slice(0, 8)}`
  if (b.type === 'data') return `${p?.media ?? 'bytes'}, ${p?.size ?? '?'} b`
  return oneLine(p, 90)
}
