import { createHash } from "node:crypto"
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { isCanonicalAddress } from "./feed.ts"

export type SemanticChunk = Readonly<{
  id: string
  address: string
  kind: string
  preview: string
  vector: Float32Array
}>

export type SemanticHit = Readonly<{
  address: string
  kind: string
  preview: string
  score: number
}>

type Meta = Readonly<{ scope: string; dimension: number; indexedHead?: string }>

/** Disposable coverage proof and vectors for one machine × projector (§16). */
export class SemanticSidecar {
  readonly #directory: string
  readonly #covered = new Set<string>()
  readonly #ids = new Set<string>()
  readonly #ordinals = new Map<string, number>()
  readonly #chunks: SemanticChunk[] = []
  #meta: Meta

  private constructor(directory: string, meta: Meta) {
    this.#directory = directory
    this.#meta = meta
  }

  static open(root: string, scope: string): SemanticSidecar {
    const directory = join(root, createHash("sha256").update(scope).digest("hex"))
    mkdirSync(directory, { recursive: true })
    const metaPath = join(directory, "meta.json")
    try {
      const meta = JSON.parse(readFileSync(metaPath, "utf8")) as Meta
      if (meta.scope !== scope || !Number.isSafeInteger(meta.dimension) || meta.dimension < 0 || (meta.indexedHead !== undefined && !isCanonicalAddress(meta.indexedHead))) throw new Error("scope mismatch")
      const sidecar = new SemanticSidecar(directory, meta)
      for (const address of readFileSync(join(directory, "covered"), "utf8").split("\n")) {
        if (address === "") continue
        if (!isCanonicalAddress(address)) throw new Error("invalid covered address")
        sidecar.#covered.add(address)
      }
      let dimension = meta.dimension
      for (const line of readFileSync(join(directory, "vectors.jsonl"), "utf8").split("\n")) {
        if (line === "") continue
        const row = JSON.parse(line) as Omit<SemanticChunk, "vector"> & { vector: string }
        const ordinal = isCanonicalAddress(row.address) ? sidecar.#ordinals.get(row.address) ?? 0 : -1
        if (!isCanonicalAddress(row.address) || row.id !== `${row.address}:${ordinal}` || typeof row.kind !== "string" || typeof row.preview !== "string" || typeof row.vector !== "string") throw new Error("invalid semantic row")
        sidecar.#ordinals.set(row.address, ordinal + 1)
        const bytes = Buffer.from(row.vector, "base64")
        if (bytes.byteLength === 0 || bytes.byteLength % 4 !== 0) throw new Error("invalid vector bytes")
        const vector = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
        if (vector.some((value) => !Number.isFinite(value))) throw new Error("invalid vector value")
        if (dimension === 0) dimension = vector.length
        if (vector.length !== dimension) throw new Error("vector dimension mismatch")
        sidecar.#chunks.push({ ...row, vector })
        sidecar.#ids.add(row.id)
      }
      if (dimension !== meta.dimension) {
        sidecar.#meta = { ...meta, dimension }
        sidecar.#writeMeta()
      }
      return sidecar
    } catch {
      const sidecar = new SemanticSidecar(directory, { scope, dimension: 0 })
      writeFileSync(join(directory, "covered"), "")
      writeFileSync(join(directory, "vectors.jsonl"), "")
      sidecar.#writeMeta()
      return sidecar
    }
  }

  get indexedHead(): string | undefined {
    return this.#meta.indexedHead
  }

  get scope(): string {
    return this.#meta.scope
  }

  get blocks(): number {
    return this.#covered.size
  }

  get chunks(): number {
    return this.#chunks.length
  }

  covers(address: string): boolean {
    return this.#covered.has(address)
  }

  staged(address: string): number {
    return this.#ordinals.get(address) ?? 0
  }

  /** A physical projection batch lands before graph coverage. Its ordinals
   * are a durable prefix, so recovery resumes rather than recomputes it. */
  stage(address: string, chunks: readonly SemanticChunk[]): void {
    if (!isCanonicalAddress(address)) throw new Error("coverage requires a canonical address")
    if (this.#covered.has(address)) {
      if (chunks.length !== 0) throw new Error("covered vertex cannot accept more semantic chunks")
      return
    }
    const ordinal = this.staged(address)
    const additions: SemanticChunk[] = []
    const queued = new Set<string>()
    let lines = ""
    for (let at = 0; at < chunks.length; at += 1) {
      const chunk = chunks[at] as SemanticChunk
      if (chunk.address !== address || chunk.id !== `${address}:${ordinal + at}` || chunk.kind === "" || chunk.preview === "") throw new Error("semantic chunk does not continue its staged block")
      if (this.#ids.has(chunk.id) || queued.has(chunk.id)) continue
      if (chunk.vector.length === 0) throw new Error("semantic vector must not be empty")
      if (chunk.vector.some((value) => !Number.isFinite(value))) throw new Error("semantic vector must be finite")
      if (this.#meta.dimension !== 0 && chunk.vector.length !== this.#meta.dimension) throw new Error("semantic vector dimension changed inside one projector")
      if (this.#meta.dimension === 0) this.#meta = { ...this.#meta, dimension: chunk.vector.length }
      const encoded = Buffer.from(chunk.vector.buffer, chunk.vector.byteOffset, chunk.vector.byteLength).toString("base64")
      lines += `${JSON.stringify({ id: chunk.id, address: chunk.address, kind: chunk.kind, preview: chunk.preview, vector: encoded })}\n`
      additions.push(chunk)
      queued.add(chunk.id)
    }
    if (lines !== "") appendFileSync(join(this.#directory, "vectors.jsonl"), lines, { flush: true })
    for (const chunk of additions) {
      this.#chunks.push(chunk)
      this.#ids.add(chunk.id)
    }
    this.#ordinals.set(address, ordinal + additions.length)
  }

  /** Coverage is the commit: every semantic chunk must already stand. */
  cover(address: string, chunks: readonly SemanticChunk[] = []): void {
    if (!isCanonicalAddress(address)) throw new Error("coverage requires a canonical address")
    if (this.#covered.has(address)) return
    this.stage(address, chunks)
    appendFileSync(join(this.#directory, "covered"), `${address}\n`, { flush: true })
    this.#covered.add(address)
    this.#writeMeta()
  }

  finish(head: string): void {
    if (!this.#covered.has(head)) throw new Error("indexed head is not covered")
    this.#meta = { ...this.#meta, indexedHead: head }
    this.#writeMeta()
  }

  search(query: Float32Array, limit: number): readonly SemanticHit[] {
    if (!Number.isSafeInteger(limit) || limit <= 0) throw new Error("search limit must be a positive integer")
    if (this.#meta.dimension !== 0 && query.length !== this.#meta.dimension) throw new Error("query vector belongs to another space")
    const scored = this.#chunks.filter((chunk) => this.#covered.has(chunk.address)).map((chunk): SemanticHit => {
      let score = 0
      for (let at = 0; at < query.length; at += 1) score += (query[at] as number) * (chunk.vector[at] as number)
      return { address: chunk.address, kind: chunk.kind, preview: chunk.preview, score }
    }).sort((left, right) => right.score - left.score)
    const seen = new Set<string>()
    const hits: SemanticHit[] = []
    for (const hit of scored) {
      if (seen.has(hit.address)) continue
      seen.add(hit.address)
      hits.push(hit)
      if (hits.length >= limit) break
    }
    return hits
  }

  #writeMeta(): void {
    const path = join(this.#directory, "meta.json")
    const staging = join(this.#directory, "meta.next")
    writeFileSync(staging, JSON.stringify(this.#meta), { flush: true })
    renameSync(staging, path)
    if (!existsSync(path)) throw new Error("semantic sidecar did not preserve its checkpoint")
  }
}
