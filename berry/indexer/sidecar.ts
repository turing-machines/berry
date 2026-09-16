import { dotProduct } from "../utils/vector.ts"
import { encodeBase64, decodeBase64 } from "../utils/base64.ts"
import { parseJson } from "../utils/parse-json.cjs"
import { createHash } from "node:crypto"
import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { isCanonicalAddress } from "./feed.ts"

export type SemanticChunk = Readonly<{
  address: string
  preview: string
  start: number
  end: number
  vector: Float32Array
}>

type SemanticHit = Readonly<{
  address: string
  preview: string
  start: number
  end: number
  score: number
}>

type Meta = Readonly<{ scope: string; dimension: number; anchor?: string; indexedHead?: string }>

/** Disposable coverage proof and vectors for one machine × projector. */
export class SemanticSidecar {
  readonly #directory: string
  readonly #covered = new Map<string, number>()
  readonly #ordinals = new Map<string, number>()
  readonly #chunks: SemanticChunk[] = []
  #meta: Meta

  private constructor(directory: string, meta: Meta) {
    this.#directory = directory
    this.#meta = meta
  }

  static open(root: string, scope: string, reset = false, anchor?: string): SemanticSidecar {
    const directory = join(root, createHash("sha256").update(scope).digest("hex"))
    mkdirSync(directory, { recursive: true })
    const metaPath = join(directory, "meta.json")
    try {
      if (reset) throw new Error("scope rewound")
      const meta = parseJson(readFileSync(metaPath, "utf8")) as Meta
      if (meta.scope !== scope || !Number.isSafeInteger(meta.dimension) || meta.dimension < 0 || (meta.indexedHead !== undefined && !isCanonicalAddress(meta.indexedHead)) || (meta.anchor !== undefined && !isCanonicalAddress(meta.anchor))) throw new Error("scope mismatch")
      const sidecar = new SemanticSidecar(directory, meta)
      for (const address of readFileSync(join(directory, "covered"), "utf8").split("\n")) {
        if (address === "") continue
        if (!isCanonicalAddress(address)) throw new Error("invalid covered address")
        if (!sidecar.#covered.has(address)) sidecar.#covered.set(address, sidecar.#covered.size)
      }
      let dimension = meta.dimension
      for (const line of readFileSync(join(directory, "vectors.jsonl"), "utf8").split("\n")) {
        if (line === "") continue
        const row = parseJson(line) as Omit<SemanticChunk, "vector"> & { vector: string }
        if (!isCanonicalAddress(row.address) || typeof row.preview !== "string" || typeof row.vector !== "string" || !Number.isSafeInteger(row.start) || !Number.isSafeInteger(row.end) || row.start < 0 || row.end <= row.start) throw new Error("invalid semantic row")
        const ordinal = sidecar.#ordinals.get(row.address) ?? 0
        sidecar.#ordinals.set(row.address, ordinal + 1)
        const bytes = decodeBase64(row.vector)
        if (bytes.byteLength === 0 || bytes.byteLength % 4 !== 0) throw new Error("invalid vector bytes")
        const vector = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
        if (vector.some((value) => !Number.isFinite(value))) throw new Error("invalid vector value")
        if (dimension === 0) dimension = vector.length
        if (vector.length !== dimension) throw new Error("vector dimension mismatch")
        sidecar.#chunks.push({ ...row, vector })
      }
      if (dimension !== meta.dimension) {
        sidecar.#meta = { ...meta, dimension }
        sidecar.#writeMeta()
      }
      return sidecar
    } catch {
      const sidecar = new SemanticSidecar(directory, { scope, dimension: 0, ...(anchor === undefined ? {} : { anchor }) })
      writeFileSync(join(directory, "covered"), "")
      writeFileSync(join(directory, "vectors.jsonl"), "")
      sidecar.#writeMeta()
      return sidecar
    }
  }

  get indexedHead(): string | undefined {
    return this.#meta.indexedHead
  }
  get anchor(): string | undefined { return this.#meta.anchor }

  get blocks(): number {
    return this.#covered.size
  }

  get chunks(): number {
    return this.#chunks.length
  }

  covers(address: string, through?: string): boolean {
    const ordinal = this.#covered.get(address)
    return ordinal !== undefined && (through === undefined || ordinal <= (this.#covered.get(through) ?? -1))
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
    let lines = ""
    for (let at = 0; at < chunks.length; at += 1) {
      const chunk = chunks[at] as SemanticChunk
      if (chunk.address !== address || chunk.preview === "") throw new Error("semantic chunk does not continue its staged block")
      if (!Number.isSafeInteger(chunk.start) || !Number.isSafeInteger(chunk.end) || chunk.start < 0 || chunk.end <= chunk.start) throw new Error("semantic chunk requires a byte span")
      if (chunk.vector.length === 0) throw new Error("semantic vector must not be empty")
      if (chunk.vector.some((value) => !Number.isFinite(value))) throw new Error("semantic vector must be finite")
      if (this.#meta.dimension !== 0 && chunk.vector.length !== this.#meta.dimension) throw new Error("semantic vector dimension changed inside one projector")
      if (this.#meta.dimension === 0) this.#meta = { ...this.#meta, dimension: chunk.vector.length }
      const encoded = encodeBase64(new Uint8Array(chunk.vector.buffer, chunk.vector.byteOffset, chunk.vector.byteLength))
      lines += `${JSON.stringify({ address: chunk.address, preview: chunk.preview, start: chunk.start, end: chunk.end, vector: encoded })}\n`
      additions.push(chunk)
    }
    if (lines !== "") appendFileSync(join(this.#directory, "vectors.jsonl"), lines, { flush: true })
    for (const chunk of additions) {
      this.#chunks.push(chunk)
    }
    this.#ordinals.set(address, ordinal + additions.length)
  }

  /** Coverage is the commit: every semantic chunk must already stand. */
  cover(address: string): void {
    if (!isCanonicalAddress(address)) throw new Error("coverage requires a canonical address")
    if (this.#covered.has(address)) return
    appendFileSync(join(this.#directory, "covered"), `${address}\n`, { flush: true })
    this.#covered.set(address, this.#covered.size)
    this.#writeMeta()
  }

  finish(head: string): void {
    if (!this.#covered.has(head)) throw new Error("indexed head is not covered")
    this.#meta = { ...this.#meta, indexedHead: head }
    this.#writeMeta()
  }

  search(query: Float32Array, limit: number, scope?: Readonly<{ through: string; within?: ReadonlySet<string> }>): readonly SemanticHit[] {
    if (!Number.isSafeInteger(limit) || limit <= 0) throw new Error("search limit must be a positive integer")
    if (this.#meta.dimension !== 0 && query.length !== this.#meta.dimension) throw new Error("query vector belongs to another space")
    if (query.some(value => !Number.isFinite(value))) throw new Error("query vector must be finite")
    const through = scope === undefined ? Infinity : this.#covered.get(scope.through)
    if (through === undefined) throw new Error("search head is not covered")
    const scored = this.#chunks.filter(chunk => {
      const ordinal = this.#covered.get(chunk.address)
      return ordinal !== undefined && ordinal <= through && (scope?.within === undefined || scope.within.has(chunk.address))
    }).map((chunk): SemanticHit => {
      return { address: chunk.address, preview: chunk.preview, start: chunk.start, end: chunk.end, score: dotProduct(query, chunk.vector) }
    }).filter(hit => hit.score > 0).sort((left, right) => right.score - left.score || left.address.localeCompare(right.address))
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
  }
}
