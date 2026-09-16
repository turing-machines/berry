import { randomUUID } from "node:crypto"
import { parseJson } from "../../utils/parse-json.cjs"
import { readResponseBytes } from "../../utils/http.ts"
import { normalizeVector } from "../../utils/vector.ts"
import { EmbedderFault, type Embedder } from "../../world/embedding.ts"

/** Normalized embedding protocol shared by Cloud and privately hosted bridges. */
export class RemoteEmbedder implements Embedder {
  readonly id: string
  readonly #endpoint: string
  readonly #token: string
  readonly #fetch: typeof globalThis.fetch
  constructor(endpoint: string, token: string, fetch: typeof globalThis.fetch = globalThis.fetch) {
    this.id = `remote:${endpoint}`
    this.#endpoint = endpoint
    this.#token = token
    this.#fetch = fetch
  }
  async embed(texts: readonly string[], signal?: AbortSignal): Promise<readonly Float32Array[]> {
    if (!texts.length) return []
    const timeout = AbortSignal.timeout(60_000)
    const response = await this.#fetch(this.#endpoint, {
      method: "POST", redirect: "error",
      headers: { authorization: `Bearer ${this.#token}`, "content-type": "application/json", "idempotency-key": randomUUID() },
      body: JSON.stringify({ texts }), signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    })
    if (!response.ok) {
      await response.body?.cancel()
      // A gateway that offers no embedding service says so with 404: the machine's recall then runs lexical, and no
      // retry waits for a service that is not there.
      if (response.status === 404) throw new EmbedderFault("cloud_embedding_not_offered", false, true)
      throw new EmbedderFault(`cloud_embedding_http_${response.status}`, response.status === 429 || response.status >= 500)
    }
    const rows = parseJson(new TextDecoder("utf-8", { fatal: true }).decode(await readResponseBytes(response, 8_388_608)))
    if (!Array.isArray(rows) || rows.length !== texts.length || rows.some(row => !Array.isArray(row) || !row.length || row.some(n => typeof n !== "number" || !Number.isFinite(n)))) throw new EmbedderFault("invalid_embedding_response", false)
    return (rows as number[][]).map(row => normalizeVector(Float32Array.from(row)))
  }
}
