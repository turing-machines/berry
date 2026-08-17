import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"

/**
 * The store axis of the recall projection: a flat float32 sidecar with
 * brute-force cosine — dependency-free and honest to ~10⁵ chunks; a
 * bigger record earns a bigger card (sqlite-vec, a vector server)
 * behind the same shape. The sidecar is DERIVED state beside the
 * record: deleting it loses nothing but time. Its identity is the
 * embedder card × the record LINE (§5.13) — a changed card is a
 * different vector space, a changed line is a different record, and
 * either wipes the sidecar by construction: the legacy design scoped
 * only by card and could answer hits over a record that no longer
 * existed. Keys are content addresses (`block id:chunk`), so upsert is
 * idempotent and a hit always names a block the record can serve.
 */

export type Hit = Readonly<{
  block: string
  kind: string
  at: number
  score: number
  preview: string
}>

export type Chunk = Readonly<{
  id: string
  block: string
  kind: string
  at: number
  preview: string
  v: Float32Array
}>

type Meta = Readonly<{
  identity: string
  /** The next /graph index to read — the durable checkpoint. */
  cursor: number
}>

export class Sidecar {
  private readonly dir: string
  private readonly ids = new Set<string>()
  private readonly entries: Chunk[] = []
  meta: Meta

  private constructor(dir: string, meta: Meta) {
    this.dir = dir
    this.meta = meta
  }

  /** Open the sidecar — or wipe and reopen when the identity changed. */
  static open(dir: string, identity: string): Sidecar {
    const metaFile = join(dir, "meta.json")
    if (existsSync(metaFile)) {
      try {
        const meta = JSON.parse(readFileSync(metaFile, "utf8")) as Meta
        if (meta.identity === identity) {
          const sidecar = new Sidecar(dir, meta)
          for (const line of readFileSync(join(dir, "vectors.jsonl"), "utf8").split("\n")) {
            if (line === "") continue
            const row = JSON.parse(line) as Omit<Chunk, "v"> & { v: string }
            const bytes = Buffer.from(row.v, "base64")
            const v = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
            sidecar.entries.push({ ...row, v })
            sidecar.ids.add(row.id)
          }
          return sidecar
        }
      } catch {
        // A torn sidecar is only time: fall through to the rebuild.
      }
    }
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
    const meta: Meta = { identity, cursor: 0 }
    writeFileSync(metaFile, JSON.stringify(meta))
    writeFileSync(join(dir, "vectors.jsonl"), "")
    return new Sidecar(dir, meta)
  }

  has(id: string): boolean {
    return this.ids.has(id)
  }

  get indexed(): number {
    return this.entries.length
  }

  /** Land a batch and advance the checkpoint — one durable move; a
   * crash between the two re-reads blocks whose ids dedupe here. */
  add(batch: readonly Chunk[], cursor: number): void {
    let lines = ""
    for (const chunk of batch) {
      if (this.ids.has(chunk.id)) continue
      this.ids.add(chunk.id)
      this.entries.push(chunk)
      const v = Buffer.from(chunk.v.buffer, chunk.v.byteOffset, chunk.v.byteLength).toString("base64")
      lines += `${JSON.stringify({ id: chunk.id, block: chunk.block, kind: chunk.kind, at: chunk.at, preview: chunk.preview, v })}\n`
    }
    if (lines !== "") appendFileSync(join(this.dir, "vectors.jsonl"), lines)
    this.meta = { ...this.meta, cursor }
    writeFileSync(join(this.dir, "meta.json"), JSON.stringify(this.meta))
  }

  /** Brute-force cosine over normalized vectors: a dot, a sort, a
   * slice. Chunks compete; the block answers — one hit per block. */
  search(query: Float32Array, k: number, before?: number): Hit[] {
    const scored: Hit[] = []
    for (const entry of this.entries) {
      if (before !== undefined && entry.at >= before) continue
      let score = 0
      const n = Math.min(query.length, entry.v.length)
      for (let i = 0; i < n; i++) score += (query[i] as number) * (entry.v[i] as number)
      scored.push({ block: entry.block, kind: entry.kind, at: entry.at, score, preview: entry.preview })
    }
    scored.sort((a, b) => b.score - a.score)
    const seen = new Set<string>()
    const out: Hit[] = []
    for (const hit of scored) {
      if (seen.has(hit.block)) continue
      seen.add(hit.block)
      out.push(hit)
      if (out.length >= k) break
    }
    return out
  }
}
