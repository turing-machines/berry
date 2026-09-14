import OpenAI from "openai"
import { normalizeVector } from "../../utils/vector.ts"
import { EmbedderFault, type Embedder } from "../../world/embedding.ts"

/** Provider BYOK embeddings use the vendor client; the selected model identifies its vector space. */
export class OpenAIEmbedder implements Embedder {
  readonly id: string
  readonly #model: string
  readonly #client: OpenAI
  constructor(model: string, key: string, endpoint: string, fetch: typeof globalThis.fetch = globalThis.fetch) {
    if (!model || !key) throw new Error("embedding model and key are required")
    this.id = `openai:${endpoint}:${model}`
    this.#model = model
    this.#client = new OpenAI({ apiKey: key, baseURL: endpoint, fetch, maxRetries: 0, timeout: 60_000 })
  }
  async embed(texts: readonly string[], signal?: AbortSignal): Promise<readonly Float32Array[]> {
    if (!texts.length) return []
    const response = await this.#client.embeddings.create({ model: this.#model, input: [...texts], encoding_format: "float" }, { ...(signal ? { signal } : {}) })
    const data = response.data.toSorted((a, b) => a.index - b.index)
    if (data.length !== texts.length || data.some((row, i) => row.index !== i || !row.embedding.length || row.embedding.some(n => !Number.isFinite(n)))) throw new EmbedderFault("invalid_embedding_response", false)
    return data.map(row => normalizeVector(Float32Array.from(row.embedding)))
  }
}
