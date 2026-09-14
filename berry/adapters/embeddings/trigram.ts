import { normalizeVector } from "../../utils/vector.ts"
import type { Embedder } from "../../world/embedding.ts"

/** Deterministic lexical projection used when no vector service is seated. */
export class TrigramEmbedder implements Embedder {
  readonly #dimensions = 256
  readonly id = `trigram-${this.#dimensions}`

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
      return normalizeVector(vector)
    }))
  }
}

