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

/** The chain walkers' one fault code — a parent the reader cannot
 * resolve (§4.4). Minted here beside the block it convicts and
 * imported by every fold; core's own discipline (core/head.ts) is
 * codes minted once, never re-typed, and this one once lived as a
 * literal in three files. */
export const GRAPH_PARENT_UNKNOWN = "graph_parent_unknown"

/** The known provenance kinds (§3.4), minted only through the
 * constructors below — every writer and every dispatch names them from
 * here, never as a free literal. Unknown kinds ride as metadata. */
export const MACHINE_KIND = "machine"
export const MODEL_KIND = "model"
export const PROCESS_KIND = "process"
export const ADAPTER_KIND = "adapter"

export const machineProvenance = (op: string): Provenance => ({ kind: MACHINE_KIND, data: { op } })

/** §7.5 THE SENDER RIDES THE DELIVERY: a sys_send enqueues a machine-
 * minted envelope — one block part (the sent message) with the sending
 * head in provenance, the fact of the ACT no payload can forge
 * (§12.6). Projection renders the envelope transparently (the inner
 * message at full depth); without it a receiver answered a phoned-in
 * request into its own chat and the caller on the line never heard
 * back. `reply` is the sender's DECLARED intent — the one party who
 * knows whether an answer is awaited says so at the call; a machine
 * relay never awaits one, so answer loops are unrepresentable. */
export const SEND_OP = "send"
export const sendProvenance = (from: string, reply: boolean): Provenance => ({ kind: MACHINE_KIND, data: { op: SEND_OP, from, ...(reply ? { reply: true } : {}) } })
/** The one recognizer — the sender of a send envelope, or undefined
 * for every other block. Reads provenance only: content never claims. */
export const sendSenderOf = (provenance: Provenance): string | undefined =>
  provenance.kind === MACHINE_KIND && isJsonObject(provenance.data) && provenance.data["op"] === SEND_OP && typeof provenance.data["from"] === "string"
    ? provenance.data["from"]
    : undefined
/** Whether the envelope's sender awaits an answer (§7.5 THE ASKED
 * ANSWER RETURNS): true opens exactly one return slot — the receiver
 * answers with its own sys_send, or its resting words are delivered
 * back for it. */
export const sendAwaitsReply = (provenance: Provenance): boolean =>
  provenance.kind === MACHINE_KIND && isJsonObject(provenance.data) && provenance.data["op"] === SEND_OP && provenance.data["reply"] === true
export const modelProvenance: Provenance = { kind: MODEL_KIND, data: null }
export const processProvenance: Provenance = { kind: PROCESS_KIND, data: null }
export const adapterProvenance = (data: JsonValue): Provenance => ({ kind: ADAPTER_KIND, data })

/**
 * §10.10: the pass stamp — provenance records the production path, and
 * which model burned what IS the path. One pass stamps exactly ONE
 * block (its leading model block), so accounting folds never
 * double-count; `usage` stays the provider's word, null when unstated
 * (§10.1 lawful absence). The stamp is evidence like all provenance:
 * it travels in closures, survives restart, and grants nothing.
 */
export const passProvenance = (
  model: Readonly<{ provider: string; model: string }>,
  usage: Readonly<{ input: number; output: number; reasoning: number | null }> | null,
): Provenance => ({
  kind: MODEL_KIND,
  data: {
    model: { provider: model.provider, model: model.model },
    usage: usage === null ? null : { input: usage.input, output: usage.output, reasoning: usage.reasoning },
  },
})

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
  /** §2.4: the brand makes the type nominal — a hand-written
   * block-shaped literal with an invented id can never pose as a Block;
   * only `create` and `verify` mint instances. Erased at runtime. */
  declare private readonly __block: undefined
  readonly id: BlockId
  readonly type: BlockType
  readonly payload: JsonValue
  readonly provenance: Provenance
  readonly parents: readonly BlockId[]

  private constructor(id: BlockId, input: BlockInput) {
    this.id = id
    this.type = input.type
    // §4.6: the hashed fields are immutable in fact, not by convention —
    // a later mutation of the payload OR of provenance.data would
    // silently diverge from the already-minted id, so both freeze.
    this.payload = deepFreeze(input.payload)
    this.provenance = deepFreeze(input.provenance)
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
    return new Block(Block.mintId(deduped), deduped)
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
    const computed = Block.mintId(input)
    if (computed !== id) {
      throw fault("block_id_mismatch", { expected: computed, observed: id })
    }
    return new Block(id, input)
  }

  /** One canonical encoding per mint (§2.2/§2.3): the same bytes decide
   * the size bound and the identity, so the measure and the hash can
   * never disagree. */
  private static mintId(input: BlockInput): BlockId {
    const { id, size } = CODEC.measuredBlockId(input)
    if (size > CODEC.maxEncodedBlockBytes) {
      throw fault("block_too_large", { max: CODEC.maxEncodedBlockBytes, observed: size })
    }
    return id
  }
}

/** The one wire envelope of a block — `{ id, type, payload, provenance,
 * parents }` — stated once for every writer: bundle lines, the commit
 * log, byte egress. `verify` is its one reader. */
export const blockEnvelope = (block: Block): JsonValue => ({
  id: block.id,
  type: block.type,
  payload: block.payload,
  provenance: { kind: block.provenance.kind, data: block.provenance.data },
  parents: [...block.parents],
})
