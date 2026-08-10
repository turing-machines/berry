import type { JsonValue } from "./json.ts"
import { isJsonObject } from "./json.ts"
import { fault } from "./fault.ts"
import type { BlockId } from "./codec.ts"
import { blockIdFromText } from "./codec.ts"
import type { Block } from "./block.ts"
import { MESSAGE_TYPE } from "./block.ts"
import type { StoreKey, ToolName } from "./names.ts"
import { storeKeyFrom, toolNameFrom } from "./names.ts"
import { decodeMessage } from "./message.ts"

/**
 * THE STORE (§8): the one trajectory-local table of names — everything
 * a head holds by key. A model speaks verbal keys and the focus; block
 * identities (digests) live in the layer below — the graph, its
 * verification and its transport — surfacing to the model only as
 * evidence. System key classes configure the machine (`tools/*`,
 * `prefix/*`, `model/config`, `window/after`); every other key is the
 * head's free storage, listed in the STORE region (§10.9). One table,
 * one write gesture (`sys_store`), one read gesture (`sys_load`) —
 * there is no second naming system.
 */

/** The `store` success field of a `sys_store` result (§8.3): `value:
 * null` clears; otherwise a value, a pinned block, or both (a tools/*
 * entry holds descriptor AND implementation). The pin is always the
 * RESOLVED block — the record layer speaks identities so the fold
 * never resolves; the model layer never has to. Core owns this
 * contract (§17.5); a field named `store` on any other result is
 * inert (§8.2). */
export type StoreValue = Exclude<JsonValue, null>

export type StoreRecord = Readonly<{
  key: StoreKey
  value?: StoreValue | null
  block?: BlockId
}>

/** The record's fault code, minted only beside its readers. */
export const STORE_RECORD_INVALID = "store_record_invalid"

/** The §8.3 shape law, stated once: `value: null` clears alone (no
 * block beside it); otherwise a value, a block, or both. The fold's
 * reader and the write door both run it. */
export const checkStoreShape = (value: JsonValue | undefined, hasBlock: boolean, observed: readonly string[]): void => {
  if (value === null && hasBlock) {
    throw fault(STORE_RECORD_INVALID, { expected: "no block beside value: null", observed: [...observed] })
  }
  if (value === undefined && !hasBlock) {
    throw fault(STORE_RECORD_INVALID, { expected: "a value, a block, or value: null", observed: [...observed] })
  }
}

export const decodeStoreRecord = (value: JsonValue): StoreRecord => {
  if (!isJsonObject(value)) {
    throw fault(STORE_RECORD_INVALID, { expected: "{ key, value?, block? }", observed: typeof value })
  }
  const keys = Object.keys(value).sort()
  if (!keys.every((k) => k === "block" || k === "key" || k === "value")) {
    throw fault(STORE_RECORD_INVALID, { expected: "keys within { key, value, block }", observed: keys })
  }
  const key = storeKeyFrom(typeof value["key"] === "string" ? value["key"] : "")
  const hasValue = "value" in value && value["value"] !== undefined
  const hasBlock = "block" in value && value["block"] !== undefined
  checkStoreShape(hasValue ? (value["value"] as JsonValue) : undefined, hasBlock, keys)
  if (hasValue && value["value"] === null) return { key, value: null }
  const block = hasBlock ? blockIdFromText(typeof value["block"] === "string" ? value["block"] : "") : undefined
  if (hasValue && hasBlock) return { key, value: value["value"] as StoreValue, block: block as BlockId }
  if (hasValue) return { key, value: value["value"] as StoreValue }
  return { key, block: block as BlockId }
}

/** A settled entry as the view holds it: the canonical record plus the
 * result block that carries it. */
export type StoreEntry = Readonly<{
  key: StoreKey
  value?: StoreValue
  block?: BlockId
  result: BlockId
}>

export type StoreView = ReadonlyMap<StoreKey, StoreEntry>

export type BlockReader = (id: BlockId) => Block | undefined

/** The tool names whose results the fold reads — core owns both ends of
 * the store (§17.5). */
export const SYS_STORE = toolNameFrom("sys_store")
export const SYS_LOAD = toolNameFrom("sys_load")

/**
 * The one reader of a settled sys_store result (§8.2): the fold and
 * every audit consume it, so no second mechanism can disagree. Returns
 * undefined for anything that is not a successful result of a lawful
 * `sys_store` call — a `store` field elsewhere stays inert. */
export const readSettledStore = (block: Block, reader: BlockReader): StoreRecord | undefined => {
  if (block.type !== MESSAGE_TYPE) return undefined
  const message = decodeMessage(block.payload)
  if (message.role !== "tool_result" || message.status !== "ok") return undefined
  const raw = message.extension["store"]
  if (raw === undefined) return undefined
  const call = reader(message.call)
  if (call === undefined || call.type !== MESSAGE_TYPE) return undefined
  const callMessage = decodeMessage(call.payload)
  if (callMessage.role !== "tool_call" || (callMessage.tool as string) !== (SYS_STORE as string) || callMessage.targets === null) {
    return undefined // inert on any other record (§8.2)
  }
  try {
    return decodeStoreRecord(raw)
  } catch {
    return undefined // §8.2: an undecodable claim is inert — an imported forgery never wedges the fold
  }
}

/**
 * StoreView is derived, never stored (§8.2): a pure fold along
 * `parents[0]` of successful `sys_store` results. Later results shadow
 * earlier; null removes; merge parents import nothing — the walk never
 * leaves the first-parent path. A branch child inherits the view
 * through the chain and diverges after (§13.3); an import never
 * applies (§5.6). Non-success changes no view.
 */
export const foldStoreView = (reader: BlockReader, tip: BlockId | undefined): StoreView => {
  const decided = new Set<string>()
  const view = new Map<StoreKey, StoreEntry>()
  let cursor = tip
  while (cursor !== undefined) {
    const block = reader(cursor)
    if (block === undefined) throw fault("graph_parent_unknown", { parent: cursor })
    const record = readSettledStore(block, reader)
    if (record !== undefined && !decided.has(record.key)) {
      decided.add(record.key)
      if (record.value !== null) {
        const settled: StoreEntry =
          record.value !== undefined
            ? record.block !== undefined
              ? { key: record.key, value: record.value, block: record.block, result: block.id }
              : { key: record.key, value: record.value, result: block.id }
            : { key: record.key, block: record.block as BlockId, result: block.id }
        view.set(record.key, settled)
      }
    }
    cursor = block.parents[0]
  }
  return view
}

/**
 * Recognized key classes (§8.5): `prefix/*` (ordered standing system
 * content), `tools/*` (tool declaration — descriptor value plus
 * implementation block; the suffix is the ToolName through one
 * canonical constructor), `window/after` (exclusive Window boundary),
 * `model/config` (one inline ModelConfig). Every other key is FREE
 * storage — first-class, listed in the STORE region (§10.9), read back
 * with `sys_load`. A tools key whose suffix is no lawful ToolName is a
 * malformed declaration, not a free one (§14.5).
 */
export const WINDOW_AFTER_KEY = storeKeyFrom("window/after")
export const MODEL_CONFIG_KEY = storeKeyFrom("model/config")
export const PREFIX_NAMESPACE = "prefix/"
export const TOOLS_NAMESPACE = "tools/"
/** The machine-authored Prefix keys (§13.3): the branch entry and the
 * spawn note — writers name them from here, never as literals. */
export const PREFIX_ENTRY_KEY = storeKeyFrom(`${PREFIX_NAMESPACE}entry`)
export const PREFIX_HEAD_KEY = storeKeyFrom(`${PREFIX_NAMESPACE}head`)

/** StoreKey for a tool declaration (§14.1): `tools/<name>`. */
export const toolStoreKey = (tool: ToolName): StoreKey => storeKeyFrom(`${TOOLS_NAMESPACE}${tool}`)

export type KeyClass =
  | Readonly<{ kind: "prefix" }>
  | Readonly<{ kind: "tool"; tool: ToolName }>
  | Readonly<{ kind: "tool-malformed" }>
  | Readonly<{ kind: "window-after" }>
  | Readonly<{ kind: "model-config" }>
  | Readonly<{ kind: "free" }>

export const classifyKey = (key: StoreKey): KeyClass => {
  if (key.startsWith(PREFIX_NAMESPACE)) return { kind: "prefix" }
  if (key.startsWith(TOOLS_NAMESPACE)) {
    try {
      return { kind: "tool", tool: toolNameFrom(key.slice(TOOLS_NAMESPACE.length)) }
    } catch {
      return { kind: "tool-malformed" }
    }
  }
  if (key === WINDOW_AFTER_KEY) return { kind: "window-after" }
  if (key === MODEL_CONFIG_KEY) return { kind: "model-config" }
  return { kind: "free" }
}

/** Prefix, tools and the STORE region order by canonical key byte order
 * (§9.3) — never Map iteration, filesystem order or adapter whim. Key
 * names are ASCII, so UTF-16 compare is byte compare. */
export const inCanonicalKeyOrder = (view: StoreView): readonly StoreEntry[] =>
  [...view.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
