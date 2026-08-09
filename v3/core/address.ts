import type { JsonValue } from "./json.ts"
import { isJsonObject } from "./json.ts"
import { fault } from "./fault.ts"
import { type BlockId, DIGEST_SHAPE, readDigestText, blockIdFromText } from "./codec.ts"
import { type RefName, refNameFrom } from "./names.ts"

/**
 * Block addresses are explicit (§5): a block ID pins an exact block, a ref
 * follows its current committed RefState. A head name is never accepted as a
 * BlockAddress, and there is no universal string resolver.
 */
export type BlockAddress =
  | Readonly<{ block: BlockId }>
  | Readonly<{ ref: RefName }>

export type Reading = string

export type Read<T> = Readonly<{ value: T; readings: readonly Reading[] }>

const ADDRESS_SHAPE = `{ block: "${DIGEST_SHAPE}" } | { ref: RefName }`

/** Strict decode of a stored BlockAddress. Stored parts and records never
 * contain an unresolved or noncanonical address. */
export const decodeBlockAddress = (value: JsonValue): BlockAddress => {
  if (!isJsonObject(value)) {
    throw fault("block_address_invalid", { expected: ADDRESS_SHAPE, observed: typeof value })
  }
  const keys = Object.keys(value)
  if (keys.length === 1 && typeof value["block"] === "string") {
    return { block: blockIdFromText(value["block"]) }
  }
  if (keys.length === 1 && typeof value["ref"] === "string") {
    return { ref: refNameFrom(value["ref"]) }
  }
  throw fault("block_address_invalid", { expected: ADDRESS_SHAPE, observed: keys.sort() })
}

/** The mend is computed from the observed shape: an unconditional mend text
 * teaches the wrong act on most firings (a live tape bought this — extra
 * fields folded into the address drew a Head-IPC mend and two blind retries). */
const mendForUnreadable = (v: JsonValue): string => {
  if (isJsonObject(v)) {
    const keys = Object.keys(v)
    const addressKeys = keys.filter((k) => k === "block" || k === "ref")
    if (addressKeys.length === 2) {
      return "give either block or ref, never both"
    }
    if (addressKeys.length === 1 && keys.length > 1) {
      const extras = keys.filter((k) => k !== "block" && k !== "ref").sort()
      return `the BlockAddress is { ${addressKeys[0]} } alone — the other fields (${extras.join(", ")}) are tool input fields and stand beside the address, not inside it`
    }
    if (keys.includes("head")) {
      return "a HeadName is not a BlockAddress; use sys_send for Head IPC"
    }
  }
  return 'address a block by digest as { block: "sha256:…" } or by durable name as { ref: "name" }'
}

/**
 * A model prior folds a tool's own sibling fields INTO the address object:
 * `{ at: { block, args, stream } }` for `{ at: { block }, args, stream }`.
 * When the extra keys are exactly the tool's declared field names the shape
 * is unambiguous — unfold it instead of faulting, and report the canonical
 * form as a reading (§13 Priors first). A field already present beside the
 * address wins; the folded copy is reported, never silently dropped.
 */
export const unfoldAddressFields = (
  record: Readonly<{ [k: string]: JsonValue }>,
  atKey: string,
  fields: readonly string[],
): Read<Readonly<{ [k: string]: JsonValue }>> => {
  const at = record[atKey]
  if (at === undefined || !isJsonObject(at)) return { value: record, readings: [] }
  const keys = Object.keys(at)
  const addressKeys = keys.filter((k) => k === "block" || k === "ref")
  const extras = keys.filter((k) => k !== "block" && k !== "ref")
  if (addressKeys.length !== 1 || extras.length === 0) return { value: record, readings: [] }
  if (!extras.every((k) => fields.includes(k))) return { value: record, readings: [] }
  const addressKey = addressKeys[0]!
  const unfolded: { [k: string]: JsonValue } = { ...record, [atKey]: { [addressKey]: at[addressKey]! } }
  const readings: Reading[] = []
  const hoisted: string[] = []
  for (const field of extras) {
    if (record[field] === undefined) {
      unfolded[field] = at[field]!
      hoisted.push(field)
    } else {
      readings.push(`ignored ${field} inside \`${atKey}\`: the ${field} beside the address stands`)
    }
  }
  if (hoisted.length > 0) {
    readings.push(`read ${hoisted.join(", ")} out of \`${atKey}\`: tool fields stand beside the address`)
  }
  return { value: unfolded, readings }
}

/**
 * Total charitable reader over model-authored addresses (§13 Priors first).
 * Enumerated readings only: a digest string (canonical or bare 64-hex) reads
 * as a block pin; an `{at: …}` husk unwraps once; everything else is refused
 * with the mending act. Each reading is reported so the ack can state the
 * canonical form.
 */
export const readBlockAddress = (value: JsonValue): Read<BlockAddress> => {
  const readings: Reading[] = []

  const readInner = (v: JsonValue, huskDepth: number): BlockAddress => {
    if (typeof v === "string") {
      const digest = readDigestText(v)
      if (digest === undefined) {
        throw fault("block_address_invalid", {
          expected: ADDRESS_SHAPE,
          observed: v.slice(0, 80),
          mend: 'address a block by digest as { block: "sha256:…" } or by durable name as { ref: "name" }',
        })
      }
      if (digest.reading !== undefined) readings.push(digest.reading)
      readings.push("read bare digest string as { block } address")
      return { block: blockIdFromText(digest.digest) }
    }
    if (isJsonObject(v)) {
      const keys = Object.keys(v)
      if (keys.length === 1 && keys[0] === "at" && huskDepth === 0) {
        readings.push("unwrapped { at: … } husk around a BlockAddress")
        return readInner(v["at"] as JsonValue, huskDepth + 1)
      }
      if (keys.length === 1 && typeof v["block"] === "string") {
        const digest = readDigestText(v["block"])
        if (digest === undefined) {
          throw fault("block_address_invalid", { field: "block", expected: DIGEST_SHAPE, observed: v["block"].slice(0, 80) })
        }
        if (digest.reading !== undefined) readings.push(digest.reading)
        return { block: blockIdFromText(digest.digest) }
      }
      if (keys.length === 1 && typeof v["ref"] === "string") {
        return { ref: refNameFrom(v["ref"]) }
      }
    }
    throw fault("block_address_invalid", {
      expected: ADDRESS_SHAPE,
      observed: isJsonObject(v) ? Object.keys(v).sort() : typeof v,
      mend: mendForUnreadable(v),
    })
  }

  const address = readInner(value, 0)
  return { value: address, readings }
}

export type RefLookup = Readonly<{
  name: RefName
  block: BlockId
}>

/** The minimal view resolveBlock needs; StepView satisfies it (§5). */
export interface AddressView {
  getRefTarget(name: RefName): Promise<BlockId | undefined>
  hasBlock(id: BlockId): Promise<boolean>
}

/** `resolveBlock(StepView, BlockAddress) -> BlockId` (§5). Resolution happens
 * once, during call admission; handlers and recovery consume the pin. */
export const resolveBlock = async (view: AddressView, address: BlockAddress): Promise<BlockId> => {
  if ("block" in address) {
    if (!(await view.hasBlock(address.block))) {
      throw fault("block_not_found", {
        block: address.block,
        mend: "address a block id from the trajectory — result parts and views name it as `block`; a blob's byte hash is storage plumbing, not a block address",
      })
    }
    return address.block
  }
  const target = await view.getRefTarget(address.ref)
  if (target === undefined) {
    // A binding-namespace name is a common reach: teach the actual law
    // instead of prescribing sys_ref for a key that is not a ref at all.
    const bindingKey =
      address.ref.startsWith("prefix/") || address.ref.startsWith("tools/") || address.ref.startsWith("llm/")
    throw fault("ref_not_found", {
      ref: address.ref,
      mend: bindingKey
        ? "this names a binding key, not a ref: prefix/* content already stands in your context and tools/* run by name — no read is needed"
        : "set the name first with sys_ref, or address the block by digest",
    })
  }
  return target
}

export const encodeBlockAddress = (address: BlockAddress): JsonValue =>
  "block" in address ? { block: address.block } : { ref: address.ref }
