import type { JsonValue } from "./json.ts"
import { isJsonObject } from "./json.ts"
import { fault } from "./fault.ts"
import type { BlockId } from "./codec.ts"
import { CODEC, blockIdFromText } from "./codec.ts"
import type { BlockType } from "./names.ts"
import { blockTypeFrom } from "./names.ts"

/**
 * Provenance records the production path (§3.4): assigned at Machine
 * admission, preserved on import, never taken from a Model payload. Core
 * validates only the `{ kind, data }` envelope; boundary constructors
 * define known kinds; unknown kinds ride as metadata. Provenance resolves
 * nothing and grants nothing.
 */
export type Provenance = Readonly<{
  kind: string
  data: JsonValue
}>

export const decodeProvenance = (value: JsonValue | undefined): Provenance => {
  if (!isJsonObject(value)) {
    throw fault("provenance_invalid", { expected: "{ kind, data }", observed: typeof value })
  }
  const keys = Object.keys(value).sort()
  if (keys.length !== 2 || keys[0] !== "data" || keys[1] !== "kind" || typeof value["kind"] !== "string") {
    throw fault("provenance_invalid", { expected: "{ kind: string, data: JsonValue }", observed: keys })
  }
  return { kind: value["kind"], data: value["data"] as JsonValue }
}

/** Initial BlockTypes (§3.1). The set is open; unknown types are
 * transportable and inert. */
export const MESSAGE_TYPE = blockTypeFrom("message")
export const BLOB_TYPE = blockTypeFrom("blob")
export const PROCESS_TYPE = blockTypeFrom("process")

export type BlockInput = Readonly<{
  type: BlockType
  payload: JsonValue
  provenance: Provenance
  parents: readonly BlockId[]
}>

const deepFreeze = <T>(value: T): T => {
  if (value !== null && (typeof value === "object" || typeof value === "function") && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const key of Object.getOwnPropertyNames(value)) {
      deepFreeze((value as { [k: string]: unknown })[key])
    }
  }
  return value
}

/**
 * Block — the immutable addressed record (§1). The class hides id minting
 * and admission recompute; instances are frozen. `id` is a verified derived
 * value computed by the one constructor, never caller-supplied (§2.4).
 */
export class Block {
  readonly id: BlockId
  readonly type: BlockType
  readonly payload: JsonValue
  readonly provenance: Provenance
  readonly parents: readonly BlockId[]

  private constructor(id: BlockId, input: BlockInput) {
    this.id = id
    this.type = input.type
    // §4.6: the payload is immutable in fact, not by convention — a later
    // mutation would silently diverge from the already-minted id.
    this.payload = deepFreeze(input.payload)
    this.provenance = input.provenance
    this.parents = Object.freeze([...input.parents])
    Object.freeze(this)
  }

  /**
   * The one Block constructor (§2.4). Skips exact duplicate parent IDs only
   * (§4.3) — no reachability search, no transitive minimization. Payloads
   * larger than the codec bound belong in blobs (§2.3).
   */
  static create(input: BlockInput): Block {
    const parents: BlockId[] = []
    const seen = new Set<string>()
    for (const parent of input.parents) {
      if (seen.has(parent)) continue
      seen.add(parent)
      parents.push(parent)
    }
    const deduped: BlockInput = { ...input, parents }
    Block.checkSize(deduped)
    return new Block(CODEC.blockId(deduped), deduped)
  }

  /**
   * Store-admission reader (§2.2): validates the encoding, recomputes the
   * hash from canonical bytes and faults on any mismatch. Admission
   * validates the parent list but never rewrites it (§4.3), so a duplicate
   * here is a fault, not a dedup.
   */
  static verify(candidate: JsonValue): Block {
    if (!isJsonObject(candidate)) {
      throw fault("block_invalid", { expected: "{ id, type, payload, provenance, parents }", observed: typeof candidate })
    }
    const id = blockIdFromText(typeof candidate["id"] === "string" ? candidate["id"] : "")
    const type = blockTypeFrom(typeof candidate["type"] === "string" ? candidate["type"] : "")
    if (!("payload" in candidate) || candidate["payload"] === undefined) {
      throw fault("block_invalid", { expected: "payload present", observed: Object.keys(candidate).sort() })
    }
    const payload = candidate["payload"] as JsonValue
    const provenance = decodeProvenance(candidate["provenance"])
    const rawParents = candidate["parents"]
    if (!Array.isArray(rawParents)) {
      throw fault("block_invalid", { expected: "parents: BlockId[]", observed: typeof rawParents })
    }
    const parents: BlockId[] = []
    const seen = new Set<string>()
    for (const raw of rawParents) {
      const parent = blockIdFromText(typeof raw === "string" ? raw : "")
      if (seen.has(parent)) throw fault("block_parents_duplicate", { parent })
      seen.add(parent)
      parents.push(parent)
    }
    const input: BlockInput = { type, payload, provenance, parents }
    Block.checkSize(input)
    const computed = CODEC.blockId(input)
    if (computed !== id) {
      throw fault("block_id_mismatch", { expected: computed, observed: id })
    }
    return new Block(id, input)
  }

  private static checkSize(input: BlockInput): void {
    const size = CODEC.encodedBlockSize(input)
    if (size > CODEC.maxEncodedBlockBytes) {
      throw fault("block_too_large", { max: CODEC.maxEncodedBlockBytes, observed: size })
    }
  }
}
