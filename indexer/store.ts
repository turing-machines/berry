import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * The store axis of the recall card: a flat float32 sidecar with
 * brute-force cosine — dependency-free and honest to ~10⁵ chunks; a
 * bigger tape earns a bigger card (sqlite-vec, Qdrant) behind the same
 * shape. The sidecar is DERIVED state beside the tape (block.md §7):
 * deleting it loses nothing but time, and a card change (another
 * embedder identity) wipes it by construction — a vector space and its
 * vectors live and die together. Keys are content addresses
 * (`block hash:chunk`), so upsert is idempotent and a hit always names
 * a block the tape can speak.
 */

export type Hit = {
  at: string
  type: string
  by: string
  pos: number
  score: number
  glimpse: string
}

export type Chunk = {
  id: string
  at: string
  type: string
  by: string
  pos: number
  glimpse: string
  v: Float32Array
}

type Meta = { embedder: string; dim: number; offset: number; blocks: number }

export class SidecarStore {
  private readonly dir: string
  private readonly ids = new Set<string>()
  private readonly entries: Chunk[] = []
  meta: Meta

  private constructor(dir: string, meta: Meta) {
    this.dir = dir
    this.meta = meta
  }

  /** Open (or wipe-and-reopen, when the card changed) the sidecar. */
  static open(dir: string, embedder: string): SidecarStore {
    const metaFile = join(dir, 'meta.json')
    if (existsSync(metaFile)) {
      try {
        const meta = JSON.parse(readFileSync(metaFile, 'utf8')) as Meta
        if (meta.embedder === embedder) {
          const store = new SidecarStore(dir, meta)
          const lines = readFileSync(join(dir, 'vectors.jsonl'), 'utf8').split('\n')
          for (const line of lines) {
            if (!line) continue
            const r = JSON.parse(line) as Omit<Chunk, 'v'> & { v: string }
            const buf = Buffer.from(r.v, 'base64')
            const v = new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength))
            store.entries.push({ ...r, v })
            store.ids.add(r.id)
          }
          return store
        }
      } catch {
        // A torn sidecar is only time: fall through to the rebuild.
      }
    }
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
    const meta: Meta = { embedder, dim: 0, offset: 0, blocks: 0 }
    writeFileSync(metaFile, JSON.stringify(meta))
    writeFileSync(join(dir, 'vectors.jsonl'), '')
    return new SidecarStore(dir, meta)
  }

  has(id: string): boolean {
    return this.ids.has(id)
  }

  get indexed(): number {
    return this.entries.length
  }

  /** Land a batch and advance the checkpoint — one durable move. */
  add(batch: Chunk[], offset: number, blocks: number, dim: number): void {
    let lines = ''
    for (const c of batch) {
      if (this.ids.has(c.id)) continue
      this.ids.add(c.id)
      this.entries.push(c)
      const v = Buffer.from(c.v.buffer, c.v.byteOffset, c.v.byteLength).toString('base64')
      lines += `${JSON.stringify({ id: c.id, at: c.at, type: c.type, by: c.by, pos: c.pos, glimpse: c.glimpse, v })}\n`
    }
    if (lines) appendFileSync(join(this.dir, 'vectors.jsonl'), lines)
    this.meta = { ...this.meta, offset, blocks, dim }
    writeFileSync(join(this.dir, 'meta.json'), JSON.stringify(this.meta))
  }

  /** Brute-force cosine over normalized vectors: a dot, a sort, a slice. */
  search(qv: Float32Array, k: number, filter?: { by?: string; before?: number }): Hit[] {
    const hits: Hit[] = []
    for (const e of this.entries) {
      if (filter?.by && e.by !== filter.by) continue
      if (filter?.before !== undefined && e.pos >= filter.before) continue
      let s = 0
      const n = Math.min(qv.length, e.v.length)
      for (let i = 0; i < n; i++) s += qv[i]! * e.v[i]!
      hits.push({ at: e.at, type: e.type, by: e.by, pos: e.pos, score: s, glimpse: e.glimpse })
    }
    hits.sort((a, b) => b.score - a.score)
    // One hit per block: chunks compete, the block answers.
    const seen = new Set<string>()
    const out: Hit[] = []
    for (const h of hits) {
      if (seen.has(h.at)) continue
      seen.add(h.at)
      out.push(h)
      if (out.length >= k) break
    }
    return out
  }
}
