import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import type { Embed } from './embed.ts'

/**
 * A content-keyed vector cache around a remote embed card. The machine
 * home is wiped freely (dev --fresh), and every wipe re-embedded the
 * same stock seed through a CPU embedder — minutes of full-throttle
 * inference for text embedded a dozen times before, saturating the
 * service the moment it was raised (the unresponsive-embedder
 * mornings). A vector is a pure function of (card, text): it caches by
 * content hash OUTSIDE the home, so a wipe costs disk reads, never
 * inference. Transparent to the sidecar: same id (its identity key),
 * same dim, same vectors — a changed model id changes every cache key.
 */
export function cachedEmbed(inner: Embed, dir: string): Embed {
  mkdirSync(dir, { recursive: true })
  const path = (text: string) =>
    join(dir, createHash('sha256').update(`${inner.id}\u0000${text}`).digest('hex'))
  const card: Embed = {
    id: inner.id,
    dim: inner.dim,
    async embed(texts) {
      const out: (Float32Array | undefined)[] = texts.map((t) => {
        try {
          const b = readFileSync(path(t))
          // A crash mid-write leaves a torn file: a length that is not a
          // whole vector reads as a miss, never as a corrupt answer.
          if (b.byteLength === 0 || b.byteLength % 4 !== 0) return undefined
          return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength))
        } catch {
          return undefined
        }
      })
      const missing = texts.filter((_, i) => !out[i])
      if (missing.length) {
        const fresh = await inner.embed(missing)
        let j = 0
        for (let i = 0; i < out.length; i++) {
          if (out[i]) continue
          const v = fresh[j++]!
          out[i] = v
          try {
            writeFileSync(path(texts[i]!), Buffer.from(v.buffer, v.byteOffset, v.byteLength))
          } catch {
            // A full disk starves the cache, never the answer.
          }
        }
      }
      card.dim = out[0]?.length ?? inner.dim
      return out as Float32Array[]
    },
  }
  return card
}
