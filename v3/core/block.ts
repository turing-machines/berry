import type { JsonValue } from "./json.ts"
import { isJsonObject } from "./json.ts"
import { fault } from "./fault.ts"
import {
  type BlockId,
  type BlockPreimage,
  MAX_ENCODED_BLOCK_BYTES,
  blockIdFor,
  encodedBlockSize,
} from "./codec.ts"
import { type BlockType, blockTypeFrom } from "./names.ts"

/**
 * Provenance records the production path admitted with a record (§3). It is
 * assigned at the Machine admission boundary, preserved on import and never
 * taken from an LLM payload. Tags never resolve addresses or grant authority.
 */
export type Provenance = Readonly<{
  kind: string
  data: JsonValue
}>

/**
 * THE INSTALLATION MARK. Composition seeds a machine — its identity, its
 * standing instructions, the source of every tool, and a bind pair for each
 * — and every one of those records carries this operation. They are the
 * machine INSTALLING itself, never anything anyone said, and the whole of
 * their product is already projected in the form the model can use:
 * instructions as the standing prefix, tools as declarations, all of it
 * addressed out of the store and so untouched by any compaction.
 *
 * A live tape measured the alternative: 34,839 characters of installation
 * under 278 characters of conversation, re-sent every pass, the model
 * reading its own tools' source beside their contracts. Marking them by
 * PROVENANCE rather than by position is what makes it total — a seed edited
 * later reconciles new records at the tip, in the middle of a life, and
 * those are installation exactly as much as the first ones were.
 */
export const SEED_OP = "seed"

/** Records the machine wrote while installing a seed, at birth or at any
 * later reconciliation. */
export const isInstallation = (provenance: Provenance): boolean =>
  provenance.kind === "machine" &&
  typeof provenance.data === "object" &&
  provenance.data !== null &&
  !Array.isArray(provenance.data) &&
  (provenance.data as { [k: string]: unknown })["op"] === SEED_OP

export type Block = Readonly<{
  id: BlockId
  type: BlockType
  payload: JsonValue
  provenance: Provenance
  parents: readonly BlockId[]
}>

/** Initial known block types (§3). The set is open; unknown canonical types
 * are transportable but inert. */
export const MESSAGE_TYPE = blockTypeFrom("message")
export const BLOB_TYPE = blockTypeFrom("blob")
export const PROCESS_TYPE = blockTypeFrom("process")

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

export type BlockInput = Readonly<{
  type: BlockType
  payload: JsonValue
  provenance: Provenance
  parents: readonly BlockId[]
}>

/**
 * The canonical Block constructor (§3): the caller never supplies `id`; it is
 * a verified derived value. Ordered parents must be distinct (§3 graph law 3);
 * the constructor performs no reachability search or transitive minimization.
 */
export const createBlock = (input: BlockInput): Block => {
  const seen = new Set<string>()
  for (const parent of input.parents) {
    if (seen.has(parent)) throw fault("block_parents_duplicate", { parent })
    seen.add(parent)
  }
  const preimage: BlockPreimage = {
    type: input.type,
    payload: input.payload,
    provenance: input.provenance,
    parents: input.parents,
  }
  const size = encodedBlockSize(preimage)
  if (size > MAX_ENCODED_BLOCK_BYTES) {
    throw fault("block_too_large", {
      max: MAX_ENCODED_BLOCK_BYTES,
      observed: size,
      mend: "store large payloads as bytes in BlobStore and reference the blob block",
    })
  }
  return {
    id: blockIdFor(preimage),
    type: input.type,
    payload: input.payload,
    provenance: input.provenance,
    parents: input.parents,
  }
}

/** Store admission recomputes the hash from canonical bytes (§3). */
export const verifyBlock = (block: Block): void => {
  const recomputed = blockIdFor({
    type: block.type,
    payload: block.payload,
    provenance: block.provenance,
    parents: block.parents,
  })
  if (recomputed !== block.id) {
    throw fault("block_id_mismatch", { claimed: block.id, recomputed })
  }
}
