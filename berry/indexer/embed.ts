export interface Embedder {
  readonly id: string
  embed(texts: readonly string[], signal?: AbortSignal): Promise<readonly Float32Array[]>
}

const normalize = (vector: Float32Array): Float32Array => {
  let sum = 0
  for (const value of vector) sum += value * value
  const norm = Math.sqrt(sum) || 1
  for (let at = 0; at < vector.length; at += 1) vector[at] = (vector[at] as number) / norm
  return vector
}

/** Deterministic lexical projection used when no vector service is seated. */
export class TrigramEmbedder implements Embedder {
  readonly id: string
  readonly #dimensions: number

  constructor(dimensions = 256) {
    if (!Number.isSafeInteger(dimensions) || dimensions <= 0) throw new Error("trigram dimensions must be a positive integer")
    this.#dimensions = dimensions
    this.id = `trigram-${dimensions}`
  }

  embed(texts: readonly string[], signal?: AbortSignal): Promise<readonly Float32Array[]> {
    return Promise.resolve(texts.map((text) => {
      signal?.throwIfAborted()
      const vector = new Float32Array(this.#dimensions)
      const source = ` ${text.toLowerCase().replace(/\s+/g, " ")} `
      for (let at = 0; at + 3 <= source.length; at += 1) {
        let hash = 0x811c9dc5
        for (let held = at; held < at + 3; held += 1) {
          hash ^= source.charCodeAt(held)
          hash = Math.imul(hash, 0x01000193)
        }
        const index = (hash >>> 0) % this.#dimensions
        vector[index] = (vector[index] as number) + 1
      }
      return normalize(vector)
    }))
  }
}

/** Text Embeddings Inference adapter. Its identity owns one vector space. */
export class TeiEmbedder implements Embedder {
  readonly id: string
  readonly #url: string
  readonly #fetch: typeof globalThis.fetch

  constructor(url: string, fetcher: typeof globalThis.fetch = globalThis.fetch) {
    const parsed = new URL(url)
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("embedder URL must be HTTP(S)")
    this.#url = parsed.href
    this.#fetch = fetcher
    this.id = `tei:${this.#url}`
  }

  async embed(texts: readonly string[], signal?: AbortSignal): Promise<readonly Float32Array[]> {
    const timeout = AbortSignal.timeout(60_000)
    const combined = signal === undefined ? timeout : AbortSignal.any([signal, timeout])
    const response = await this.#fetch(this.#url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ inputs: texts, truncate: true }),
      signal: combined,
    })
    if (!response.ok) throw new Error(`embedder failed with HTTP ${response.status}: ${(await response.text()).slice(0, 200)}`)
    const rows = await response.json()
    if (!Array.isArray(rows) || rows.length !== texts.length || rows.some((row) => !Array.isArray(row) || row.length === 0 || row.some((value) => typeof value !== "number" || !Number.isFinite(value)))) {
      throw new Error("embedder returned an invalid vector table")
    }
    return (rows as number[][]).map((row) => normalize(Float32Array.from(row)))
  }
}
