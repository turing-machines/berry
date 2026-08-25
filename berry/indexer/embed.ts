export interface Embedder {
  readonly id: string
  embed(texts: readonly string[], signal?: AbortSignal): Promise<readonly Float32Array[]>
  embedBatches?(texts: readonly string[], receive: (offset: number, vectors: readonly Float32Array[]) => void, signal?: AbortSignal): Promise<void>
}

export class EmbedderFault extends Error {
  readonly retryable: boolean

  constructor(message: string, retryable: boolean) {
    super(message)
    this.retryable = retryable
  }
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
  readonly #infoUrl: string
  readonly #fetch: typeof globalThis.fetch
  #batchLimit: number
  readonly #timeoutMs: number
  #capacity: Promise<boolean> | undefined

  constructor(url: string, fetcher: typeof globalThis.fetch = globalThis.fetch, maxBatch?: number, timeoutMs = 5 * 60_000) {
    const parsed = new URL(url)
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("embedder URL must be HTTP(S)")
    if (maxBatch !== undefined && (!Number.isSafeInteger(maxBatch) || maxBatch <= 0)) throw new Error("embedder batch size must be a positive integer")
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) throw new Error("embedder timeout must be a positive integer")
    this.#url = parsed.href
    this.#infoUrl = new URL("./info", parsed).href
    this.#fetch = fetcher
    this.#batchLimit = maxBatch ?? 1
    this.#timeoutMs = timeoutMs
    this.#capacity = maxBatch === undefined ? undefined : Promise.resolve(true)
    this.id = `tei:${this.#url}`
  }

  async embed(texts: readonly string[], signal?: AbortSignal): Promise<readonly Float32Array[]> {
    const vectors: Float32Array[] = []
    await this.embedBatches(texts, (_offset, batch) => vectors.push(...batch), signal)
    return vectors
  }

  async embedBatches(texts: readonly string[], receive: (offset: number, vectors: readonly Float32Array[]) => void, signal?: AbortSignal): Promise<void> {
    this.#capacity ??= this.#discover(signal)
    if (!await this.#capacity) this.#capacity = undefined
    for (let offset = 0; offset < texts.length;) {
      signal?.throwIfAborted()
      const batch = texts.slice(offset, offset + this.#batchLimit)
      receive(offset, await this.#embedBatch(batch, signal))
      offset += batch.length
    }
  }

  /** TEI exposes its physical scheduler bounds. Discovery changes request
   * packing, never vector identity; absence leaves the universal singleton. */
  async #discover(signal?: AbortSignal): Promise<boolean> {
    const timeout = AbortSignal.timeout(Math.min(this.#timeoutMs, 5_000))
    const combined = signal === undefined ? timeout : AbortSignal.any([signal, timeout])
    try {
      const response = await this.#fetch(this.#infoUrl, { signal: combined })
      if (!response.ok) return true
      const value = await response.json() as unknown
      if (typeof value !== "object" || value === null || Array.isArray(value)) return true
      const info = value as Readonly<Record<string, unknown>>
      const clients = info["max_client_batch_size"]
      if (!Number.isSafeInteger(clients) || (clients as number) <= 0) return true
      const requests = info["max_batch_requests"]
      this.#batchLimit = Number.isSafeInteger(requests) && (requests as number) > 0
        ? Math.min(clients as number, requests as number)
        : clients as number
      return true
    } catch (error) {
      if (signal?.aborted === true) throw error
      return false
    }
  }

  /** Request cardinality is adapter weather, not graph policy. An explicit
   * refusal proves a smaller bound; a timeout has an unknown outcome and is
   * never permission to duplicate still-running work. */
  async #embedBatch(texts: readonly string[], signal?: AbortSignal): Promise<readonly Float32Array[]> {
    const timeout = AbortSignal.timeout(this.#timeoutMs)
    const combined = signal === undefined ? timeout : AbortSignal.any([signal, timeout])
    let response: Response
    try {
      response = await this.#fetch(this.#url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ inputs: texts, truncate: true }),
        signal: combined,
      })
    } catch (error) {
      if (signal?.aborted === true) throw error
      const hint = error instanceof Error ? error.message : String(error)
      throw new EmbedderFault(timeout.aborted ? "embedder request timed out" : `embedder request failed: ${hint}`, true)
    }
    if (!response.ok) {
      if ((response.status === 413 || response.status === 422) && texts.length > 1) return this.#split(texts, signal)
      const retryable = response.status === 408 || response.status === 425 || response.status === 429 || response.status >= 500
      throw new EmbedderFault(`embedder failed with HTTP ${response.status}: ${(await response.text()).slice(0, 200)}`, retryable)
    }
    const rows = await response.json()
    if (!Array.isArray(rows) || rows.length !== texts.length || rows.some((row) => !Array.isArray(row) || row.length === 0 || row.some((value) => typeof value !== "number" || !Number.isFinite(value)))) {
      throw new EmbedderFault("embedder returned an invalid vector table", false)
    }
    return (rows as number[][]).map((row) => normalize(Float32Array.from(row)))
  }

  async #split(texts: readonly string[], signal?: AbortSignal): Promise<readonly Float32Array[]> {
    const middle = Math.ceil(texts.length / 2)
    this.#batchLimit = Math.min(this.#batchLimit, middle)
    const left = await this.#embedBatch(texts.slice(0, middle), signal)
    const right = await this.#embedBatch(texts.slice(middle), signal)
    return [...left, ...right]
  }
}
