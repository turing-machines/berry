/**
 * The embedder axis of the recall card (docs/recall.md §6). Two cards
 * ship: TEI — a real embedding server on the box (`$EMBED_URL`, the
 * native /embed dialect) — and the dependency-free trigram fallback, a
 * lexical-overlap embedding honest about what it is: recall degrades to
 * "finds the words", never to silence. The service states which card is
 * seated (/health), so degraded quality is visible, not mistaken.
 */

export type Embed = {
  /** The card's identity — a changed identity wipes and rebuilds the sidecar. */
  readonly id: string
  /** Known after the first batch for remote cards; fixed for local ones. */
  dim: number
  embed(texts: string[]): Promise<Float32Array[]>
}

const normalize = (v: Float32Array): Float32Array => {
  let s = 0
  for (let i = 0; i < v.length; i++) s += v[i]! * v[i]!
  const n = Math.sqrt(s) || 1
  for (let i = 0; i < v.length; i++) v[i] = v[i]! / n
  return v
}

/** TEI's native dialect: POST { inputs } → [[floats]]. */
export function teiEmbed(url: string): Embed {
  const card: Embed = {
    id: `tei:${url}`,
    dim: 0,
    async embed(texts) {
      // truncate: a chunk past the model's own window is cut by the
      // embedder, never refused — and the TIMEOUT is the card's honesty:
      // a hung server becomes a stated /health error, not a silent stall.
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ inputs: texts, truncate: true }),
        signal: AbortSignal.timeout(60_000),
      })
      if (!res.ok) throw new Error(`embedder ${url}: ${res.status} ${(await res.text()).slice(0, 200)}`)
      const rows = (await res.json()) as number[][]
      card.dim = rows[0]?.length ?? card.dim
      return rows.map((r) => normalize(Float32Array.from(r)))
    },
  }
  return card
}

/** FNV-1a over character trigrams — deterministic, dependency-free. */
export function trigramEmbed(dim = 256): Embed {
  return {
    id: `trigram-${dim}`,
    dim,
    async embed(texts) {
      return texts.map((t) => {
        const v = new Float32Array(dim)
        const s = ` ${t.toLowerCase().replace(/\s+/g, ' ')} `
        for (let i = 0; i + 3 <= s.length; i++) {
          let h = 0x811c9dc5
          for (let j = i; j < i + 3; j++) {
            h ^= s.charCodeAt(j)
            h = Math.imul(h, 0x01000193)
          }
          v[(h >>> 0) % dim]! += 1
        }
        return normalize(v)
      })
    },
  }
}
