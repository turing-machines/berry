import type { JsonValue } from "./json.ts"
import { isJsonObject } from "./json.ts"
import { fault } from "./fault.ts"
import type { BlockId } from "./codec.ts"
import { blockIdFromText } from "./codec.ts"
import type { Block } from "./block.ts"
import { GRAPH_PARENT_UNKNOWN, MESSAGE_TYPE } from "./block.ts"
import type { StoreKey, ToolName } from "./names.ts"
import { storeKeyFrom, toolNameFrom } from "./names.ts"
import { decodeMessage } from "./message.ts"

/**
 * THE STORE (§8): the one trajectory-local table of names — one mapping
 * from key to block. A model speaks keys and values; block identities
 * (digests) live in the layer below — the graph, its verification and
 * its transport — surfacing to the model only as evidence. Content
 * always travels in a systool's `value` parameter through the one value
 * reader (§8.2, machine/admission.ts): a digest links, a standing key
 * links, anything else mints a content block — so an entry ALWAYS
 * points at a block, and the value-vs-block dual entry that trapped a
 * live model (`key_not_content`) is unrepresentable. System key classes
 * configure the machine (`tools/*`, `context`, `model/config`,
 * `window/after`, `table/held`); every other key is the head's free storage, listed
 * in the STORE region (§10.9). One table, one write gesture
 * (`sys_store`), one read gesture (`sys_load`) — there is no second
 * naming system.
 */

/** The `store` success field of a `sys_store` result (§8.3): `block:
 * null` clears; otherwise the RESOLVED block — the record layer speaks
 * identities so the fold never resolves; the model layer never has to.
 * Core owns this contract (§17.5); a field named `store` on any other
 * result is inert (§8.4). */
export type StoreRecord = Readonly<{
  key: StoreKey
  block: BlockId | null
}>

/** The record's fault code, minted only beside its readers. */
const STORE_RECORD_INVALID = "store_record_invalid"

export const decodeStoreRecord = (value: JsonValue): StoreRecord => {
  if (!isJsonObject(value)) {
    throw fault(STORE_RECORD_INVALID, { expected: "{ key, block }", observed: typeof value })
  }
  const keys = Object.keys(value).sort()
  if (keys.length !== 2 || keys[0] !== "block" || keys[1] !== "key") {
    throw fault(STORE_RECORD_INVALID, { expected: "exactly { key, block } (block: null clears)", observed: keys })
  }
  const key = storeKeyFrom(typeof value["key"] === "string" ? value["key"] : "")
  if (value["block"] === null) return { key, block: null }
  return { key, block: blockIdFromText(typeof value["block"] === "string" ? value["block"] : "") }
}

/** A settled entry as the view holds it: the block the key names plus
 * the result block that carries the record. */
export type StoreEntry = Readonly<{
  key: StoreKey
  block: BlockId
  result: BlockId
}>

export type StoreView = ReadonlyMap<StoreKey, StoreEntry>

export type BlockReader = (id: BlockId) => Block | undefined

/** The tool names whose results the fold reads — core owns both ends of
 * the store (§17.5). */
export const SYS_STORE = toolNameFrom("sys_store")
export const SYS_LOAD = toolNameFrom("sys_load")

/**
 * The one reader of a settled sys_store result (§8.4): the fold and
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
    return undefined // inert on any other record (§8.4)
  }
  try {
    return decodeStoreRecord(raw)
  } catch {
    return undefined // §8.4: an undecodable claim is inert — an imported forgery never wedges the fold
  }
}

/**
 * StoreView is derived, never stored (§8.4): a pure fold along
 * `parents[0]` of successful `sys_store` results. Later results shadow
 * earlier; null removes; merge parents import nothing — the walk never
 * leaves the first-parent path. A branch child inherits the view
 * through the chain and diverges after (§13.3); an import never
 * applies (§5.6). Non-success changes no view.
 */
/** The checkpoint content codec (§8.4): the complete view as one
 * canonical json part, entries in key order — two mints of one view
 * are byte-identical, so the checkpoint block's id is deterministic. */
export const encodeStoreCheckpoint = (view: StoreView): JsonValue => ({
  entries: inCanonicalKeyOrder(view).map((entry) => ({ key: entry.key as string, block: entry.block as string, result: entry.result as string })),
})

/** Charity total (§8.4): a checkpoint the reader cannot decode is
 * INERT — the walk continues past it and the machine is merely slower,
 * never different. */
const decodeStoreCheckpoint = (block: Block | undefined): StoreView | undefined => {
  if (block === undefined) return undefined
  const inline = readStoredJson(block)
  if (!isJsonObject(inline) || !Array.isArray(inline["entries"])) return undefined
  const view = new Map<StoreKey, StoreEntry>()
  for (const raw of inline["entries"]) {
    if (!isJsonObject(raw) || typeof raw["key"] !== "string" || typeof raw["block"] !== "string" || typeof raw["result"] !== "string") return undefined
    try {
      const key = storeKeyFrom(raw["key"])
      view.set(key, { key, block: blockIdFromText(raw["block"]), result: blockIdFromText(raw["result"]) })
    } catch {
      return undefined
    }
  }
  return view
}

/** The in-process fold memo — below the port, deletable, invisible
 * (§8.4): a chain is content-addressed, so the fold is a pure function
 * of its tip and a bounded memo can never disagree with the walk. */
const FOLD_MEMO_LIMIT = 256
const foldMemo = new Map<string, StoreView>()

/** The one first-parent walk every fold rides (§8.4): each settled
 * record is offered to the visitor exactly once, newest first; a true
 * answer ends the walk. When `atBase` is given, the walk may end early
 * at a memoized tip or a decodable checkpoint — both hand the caller a
 * complete view of everything beneath. Checkpoint records themselves
 * are never offered as entries: the cache is machinery, not state.
 * The chain discipline — parents[0] only, a missing parent faults —
 * lives here and nowhere else, so no two folds can drift apart. */
const walkStoreRecords = (
  reader: BlockReader,
  tip: BlockId | undefined,
  visit: (record: StoreRecord, result: BlockId) => boolean,
  atBase?: (view: StoreView) => void,
): void => {
  let cursor = tip
  while (cursor !== undefined) {
    if (atBase !== undefined) {
      const memoized = foldMemo.get(cursor as string)
      if (memoized !== undefined) {
        atBase(memoized)
        return
      }
    }
    const block = reader(cursor)
    if (block === undefined) throw fault(GRAPH_PARENT_UNKNOWN, { parent: cursor })
    const record = readSettledStore(block, reader)
    if (record !== undefined) {
      if ((record.key as string) === (STORE_CHECKPOINT_KEY as string)) {
        if (atBase !== undefined && record.block !== null) {
          const checkpointed = decodeStoreCheckpoint(reader(record.block))
          if (checkpointed !== undefined) {
            atBase(checkpointed)
            return
          }
        }
        // inert: an unreadable checkpoint (or a verifying walk) is walked past
      } else if (visit(record, block.id)) return
    }
    cursor = block.parents[0]
  }
}

export const foldStoreView = (reader: BlockReader, tip: BlockId | undefined): StoreView => {
  if (tip === undefined) return new Map()
  const deltas: Readonly<{ record: StoreRecord; result: BlockId }>[] = []
  let base: StoreView | undefined
  walkStoreRecords(
    reader,
    tip,
    (record, result) => {
      deltas.push({ record, result })
      return false
    },
    (view) => {
      base = view
    },
  )
  const view = new Map<StoreKey, StoreEntry>(base)
  for (let at = deltas.length - 1; at >= 0; at -= 1) {
    const { record, result } = deltas[at] as { record: StoreRecord; result: BlockId }
    if (record.block === null) view.delete(record.key)
    else view.set(record.key, { key: record.key, block: record.block, result })
  }
  foldMemo.set(tip as string, view)
  if (foldMemo.size > FOLD_MEMO_LIMIT) foldMemo.delete(foldMemo.keys().next().value as string)
  return view
}

/** The §8.4 verifier: the pure whole-chain fold that honors NO cache —
 * neither checkpoint pairs nor the in-process memo. `foldStoreView ===
 * refoldStoreView` on every trajectory is the checkpoint law's witness. */
export const refoldStoreView = (reader: BlockReader, tip: BlockId | undefined): StoreView => {
  const decided = new Set<string>()
  const view = new Map<StoreKey, StoreEntry>()
  walkStoreRecords(reader, tip, (record, result) => {
    if (!decided.has(record.key)) {
      decided.add(record.key)
      if (record.block !== null) {
        view.set(record.key, { key: record.key, block: record.block, result })
      }
    }
    return false
  })
  return view
}

/**
 * The §8.4 fold restricted to one key: the first record deciding it
 * ends the shared walk — so this and the full fold answer from the
 * same law by construction; a cleared key answers undefined exactly as
 * the full view omits it. The early stop is the point: a branched
 * head's setup keys (§13.3) decide within its own segment, so a reader
 * asking one question never walks the caller's whole past.
 */
export const foldStoreEntry = (reader: BlockReader, tip: BlockId | undefined, key: StoreKey): StoreEntry | undefined => {
  let entry: StoreEntry | undefined
  walkStoreRecords(
    reader,
    tip,
    (record, result) => {
      if (record.key !== key) return false
      entry = record.block === null ? undefined : { key: record.key, block: record.block, result }
      return true
    },
    (view) => {
      entry = view.get(key)
    },
  )
  return entry
}

/**
 * Recognized key classes (§9.1): `context` (the head's ONE ordered
 * declaration — what projects into its system region, in the
 * declaration's order), `tools/*` (tool declaration — one canonical
 * descriptor block whose `body` names the implementation),
 * `window/after` (exclusive Window boundary), `model/config` (the
 * config block), `table/held` (the head's HELD TABLE, §14.3).
 * Every other key is FREE storage — first-class, listed in the STORE
 * region (§10.9), read back with `sys_load`; standing content
 * (prompts, manuals) lies under ANY free key and enters the system region only
 * through a `context` declaration that names it. A tools key whose
 * suffix is no lawful ToolName is a malformed declaration, not a
 * free one (§14.5).
 */
export const WINDOW_AFTER_KEY = storeKeyFrom("window/after")
export const MODEL_CONFIG_KEY = storeKeyFrom("model/config")
/** §9.1/§14.3: the head's HELD TABLE — a standing list of tool names
 * this head's table holds, EXACTLY. Absent, the §14.3 default stands
 * (every granted systool plus every declared user tool, per-tool dials
 * apply). Standing, it is the one source: an instruction not named
 * here does not exist for this head — and a tool added to the machine
 * tomorrow does not leak into an attenuated head by default. */
export const TABLE_HELD_KEY = storeKeyFrom("table/held")
export const TOOLS_NAMESPACE = "tools/"
/** §9.1/§9.2: the head's CONTEXT — ONE standing declaration of what
 * enters its system region and in what ORDER: a message block whose
 * ordered parts pin the standing content (records lie under ANY free
 * key — the declaration alone decides what projects). No namespace
 * scans, no name conventions, no ordering by key spelling: the list
 * is the law of the prompt. */
export const CONTEXT_KEY = storeKeyFrom("context")
/** §13.3/§6.7: the head's birth note — caller, lifecycle, ending law.
 * A free-shaped key the machinery reads by name; the closure delivery
 * and the RUNS region consult it, and clearing it is unlink. */
export const HEAD_NOTE_KEY = storeKeyFrom("head")
/** §8.4 THE CHECKPOINT IS A CACHE THAT LIVES BY THE LAWS OF DATA: a
 * machine-minted pair whose content block carries the complete folded
 * view at its point on the chain. The fold may terminate at it; it
 * establishes nothing — remove it and the machine is slower, never
 * different. It never enters any view, listing or window; only the
 * machine writes it (admission refuses the key); the witness is
 * refold equality. */
export const STORE_CHECKPOINT_KEY = storeKeyFrom("store/checkpoint")
export const CHECKPOINT_OP = "store.checkpoint"

/** StoreKey for a tool declaration (§14.1): `tools/<name>`. */
export const toolStoreKey = (tool: ToolName): StoreKey => storeKeyFrom(`${TOOLS_NAMESPACE}${tool}`)

/** §9.1: the recognized system-key classes as ONE spoken list, derived
 * from the very constants the classifier below reads — every teaching
 * that names the classes composes from here, never restates them (a
 * hand-restated list once taught four classes while the machine
 * recognized five, and the model could not learn `table/held` from
 * the one place it looks). */
export const SYSTEM_KEY_SPELLINGS: readonly string[] = [
  `${TOOLS_NAMESPACE}*`,
  CONTEXT_KEY as string,
  MODEL_CONFIG_KEY as string,
  WINDOW_AFTER_KEY as string,
  TABLE_HELD_KEY as string,
]

export type KeyClass =
  | Readonly<{ kind: "context" }>
  | Readonly<{ kind: "tool"; tool: ToolName }>
  | Readonly<{ kind: "tool-malformed" }>
  | Readonly<{ kind: "window-after" }>
  | Readonly<{ kind: "model-config" }>
  | Readonly<{ kind: "table-held" }>
  | Readonly<{ kind: "checkpoint" }>
  | Readonly<{ kind: "free" }>

export const classifyKey = (key: StoreKey): KeyClass => {
  if (key === CONTEXT_KEY) return { kind: "context" }
  if (key === STORE_CHECKPOINT_KEY) return { kind: "checkpoint" }
  if (key.startsWith(TOOLS_NAMESPACE)) {
    try {
      return { kind: "tool", tool: toolNameFrom(key.slice(TOOLS_NAMESPACE.length)) }
    } catch {
      return { kind: "tool-malformed" }
    }
  }
  if (key === WINDOW_AFTER_KEY) return { kind: "window-after" }
  if (key === MODEL_CONFIG_KEY) return { kind: "model-config" }
  if (key === TABLE_HELD_KEY) return { kind: "table-held" }
  return { kind: "free" }
}

/** The tool table and the STORE region order by canonical key byte order
 * (§9) — never Map iteration, filesystem order or adapter whim. Key
 * names are ASCII, so UTF-16 compare is byte compare. */
export const inCanonicalKeyOrder = (view: StoreView): readonly StoreEntry[] =>
  [...view.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))

/** §9.1: the one reading of what a content block SAYS inline — a
 * message holding exactly one part: a json part answers its value, a
 * text part its text; anything else answers nothing. Dial blocks
 * (`tools/sys_*`), `model/config` and the STORE listing read here, so
 * no two readers can disagree about a block's inline content. */
export const readStoredJson = (block: Block): JsonValue | undefined => {
  if (block.type !== MESSAGE_TYPE) return undefined
  const message = decodeMessage(block.payload)
  if (message.role === "tool_call" || message.role === "tool_result") return undefined
  const part = message.parts.length === 1 ? message.parts[0] : undefined
  if (part === undefined) return undefined
  if (part.kind === "json") return part.value
  if (part.kind === "text") return part.text
  return undefined
}

/**
 * The canonical tool descriptor (§14.1): what a `tools/<name>` entry's
 * block holds — one JSON part, an object whose `body` names the
 * RESOLVED implementation block (the store door ran the one value
 * reader, §8.2) and whose other fields — `description`, `input`, the
 * §11.7 launch declarations — stay the caller-facing descriptor
 * verbatim. One home for both ends: the door writes it, projection and
 * dispatch read it through this one decoder.
 */
export type ToolDescriptor = Readonly<{
  /** The full canonical descriptor object, `body` as its digest text. */
  value: Readonly<{ [key: string]: JsonValue }>
  /** The implementation block `body` names. */
  body: BlockId
}>

const TOOL_DESCRIPTOR_INVALID = "tool_descriptor_invalid"

export const decodeToolDescriptor = (block: Block): ToolDescriptor => {
  const raw = readStoredJson(block)
  if (!isJsonObject(raw)) {
    throw fault(TOOL_DESCRIPTOR_INVALID, { expected: "one JSON part { description, input?, body }", observed: block.type })
  }
  if (typeof raw["description"] !== "string" || typeof raw["body"] !== "string") {
    throw fault(TOOL_DESCRIPTOR_INVALID, { expected: "description: string and body: block id", observed: Object.keys(raw).sort() })
  }
  return { value: raw, body: blockIdFromText(raw["body"]) }
}
