/**
 * The embedder axis of the recall projection (§21 Recall): one card
 * shape, adapters behind it. Two cards ship — TEI, a self-hosted
 * embedding server spoken in its native dialect, and the
 * dependency-free trigram fallback, a lexical-overlap embedding honest
 * about what it is: recall degrades to "finds the words", never to
 * silence. The service states which card is seated (/health), so
 * degraded quality is visible, never mistaken for the real thing.
 */

export type Embed = Readonly<{
  /** The card's identity — a changed identity wipes and rebuilds the
   * sidecar: a vector space and its vectors live and die together. */
  id: string
  embed(texts: readonly string[]): Promise<Float32Array[]>
}>

const normalize = (v: Float32Array): Float32Array => {
  let sum = 0
  for (let i = 0; i < v.length; i++) sum += (v[i] as number) * (v[i] as number)
  const norm = Math.sqrt(sum) || 1
  for (let i = 0; i < v.length; i++) v[i] = (v[i] as number) / norm
  return v
}

/** TEI's native dialect: POST { inputs, truncate } → [[floats]]. A
 * chunk past the model's own window is cut by the embedder, never
 * refused; the timeout is the card's honesty — a hung server becomes a
 * stated /health error, not a silent stall. */
export const teiEmbed = (url: string): Embed => ({
  id: `tei:${url}`,
  async embed(texts) {
    const answer = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ inputs: texts, truncate: true }),
      signal: AbortSignal.timeout(60_000),
    })
    if (!answer.ok) throw new Error(`embedder ${url}: ${answer.status} ${(await answer.text()).slice(0, 200)}`)
    const rows = (await answer.json()) as number[][]
    return rows.map((row) => normalize(Float32Array.from(row)))
  },
})

/** FNV-1a over character trigrams — deterministic, dependency-free,
 * and free: the card every composition can seat with nothing running
 * on the box. */
export const trigramEmbed = (dim = 256): Embed => ({
  id: `trigram-${dim}`,
  async embed(texts) {
    return texts.map((text) => {
      const v = new Float32Array(dim)
      const s = ` ${text.toLowerCase().replace(/\s+/g, " ")} `
      for (let i = 0; i + 3 <= s.length; i++) {
        let h = 0x811c9dc5
        for (let j = i; j < i + 3; j++) {
          h ^= s.charCodeAt(j)
          h = Math.imul(h, 0x01000193)
        }
        v[(h >>> 0) % dim] = (v[(h >>> 0) % dim] as number) + 1
      }
      return normalize(v)
    })
  },
})
