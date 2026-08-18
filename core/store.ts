import type { JsonValue } from "./json.ts"
import { isJsonObject } from "./json.ts"
import { fault } from "./fault.ts"
import type { BlockId } from "./codec.ts"
import { blockIdFromText } from "./codec.ts"
import type { Block, Provenance } from "./block.ts"
import { Block as BlockClass, GRAPH_PARENT_UNKNOWN, MACHINE_KIND, MESSAGE_TYPE } from "./block.ts"
import type { MapKey, ToolName } from "./names.ts"
import { mapKeyFrom, toolNameFrom } from "./names.ts"
import { STORE_FIELD, decodeMessage } from "./message.ts"

/**
 * THE STORE AND THE MAP (§8): the record is the machine's store — its
 * one physical, content-addressed memory; each head holds a MAP, its
 * trajectory-local address space over it — one binding from key to
 * block. A model speaks keys and values; block identities
 * (digests) live in the layer below — the graph, its verification and
 * its transport — surfacing to the model only as evidence. Content
 * always travels in a systool's `value` parameter through the one value
 * reader (§8.2, machine/admission.ts): a digest links, a standing key
 * links, anything else mints a content block — so an entry ALWAYS
 * points at a block, and the value-vs-block dual entry that trapped a
 * live model (`key_not_content`) is unrepresentable. System key classes
 * configure the machine (`tools/*`, `system`, `model/config`,
 * `window/after`, `table/held`); every other key is the head's free name, listed
 * in the MAP region (§10.9). One map per head, one write gesture
 * (`sys_store`), one read gesture (`sys_load`) — there is no second
 * naming system.
 */

/** The `store` success field of a `sys_store` result (§8.3): `block:
 * null` clears; otherwise the RESOLVED block — the record layer speaks
 * identities so the fold never resolves; the model layer never has to.
 * Core owns this contract (§17.5); a field named `store` on any other
 * result is inert (§8.4). */
export type StoreRecord = Readonly<{
  key: MapKey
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
  const key = mapKeyFrom(typeof value["key"] === "string" ? value["key"] : "")
  if (value["block"] === null) return { key, block: null }
  return { key, block: blockIdFromText(typeof value["block"] === "string" ? value["block"] : "") }
}

/** A settled entry as the view holds it: the block the key names plus
 * the result block that carries the record. */
export type MapEntry = Readonly<{
  key: MapKey
  block: BlockId
  result: BlockId
}>

export type MapView = ReadonlyMap<MapKey, MapEntry>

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
  const raw = message.extension[STORE_FIELD]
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
 * MapView is derived, never stored (§8.4): a pure fold along
 * `parents[0]` of successful `sys_store` results. Later results shadow
 * earlier; null removes; merge parents import nothing — the walk never
 * leaves the first-parent path and never crosses a birth base
 * (§13.3 THE BIRTH IS A MAP — a child's view is exactly its birth
 * entries plus its own stores); an import never
 * applies (§5.6). Non-success changes no view.
 */
/** The checkpoint content codec (§8.4): the complete view as one
 * canonical json part, entries in key order — two mints of one view
 * are byte-identical, so the checkpoint block's id is deterministic. */
export const encodeMapCheckpoint = (view: MapView): JsonValue => ({
  entries: inCanonicalKeyOrder(view).map((entry) => ({ key: entry.key as string, block: entry.block as string, result: entry.result as string })),
})

/** Charity total (§8.4): a checkpoint the reader cannot decode is
 * INERT — the walk continues past it and the machine is merely slower,
 * never different. */
const decodeMapCheckpoint = (block: Block | undefined): MapView | undefined => {
  if (block === undefined) return undefined
  const inline = readStoredJson(block)
  if (!isJsonObject(inline) || !Array.isArray(inline["entries"])) return undefined
  const view = new Map<MapKey, MapEntry>()
  for (const raw of inline["entries"]) {
    if (!isJsonObject(raw) || typeof raw["key"] !== "string" || typeof raw["block"] !== "string" || typeof raw["result"] !== "string") return undefined
    try {
      const key = mapKeyFrom(raw["key"])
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
const foldMemo = new Map<string, MapView>()

/** The one first-parent walk every fold rides (§8.4): each settled
 * record is offered to the visitor exactly once, newest first; a true
 * answer ends the walk. When `atBase` is given, the walk may end early
 * at a memoized tip or a decodable checkpoint — both hand the caller a
 * complete view of everything beneath. Checkpoint records themselves
 * are never offered as entries: the cache is machinery, not state.
 * The chain discipline — parents[0] only, a missing parent faults —
 * lives here and nowhere else, so no two folds can drift apart. */
/** §13.3/§14.11: the op every branch-setup pair wears — the writers
 * (machine/systools branchTail) stamp it, THIS walk and the unfinished
 * reader consume it. One home, or the writer and the readers drift. */
export const BRANCH_OP = "branch"

/** §13.3 THE BIRTH BASE: a branch setup's DEEPEST pair is the child's
 * `system` declaration wearing the branch op — the walk ends there, so
 * a head's map is EXACTLY its birth entries plus its own later stores.
 * Inheritance is unrepresentable, not forbidden: the fork disease (a
 * video worker inherited its caller's whole map, surface pane included,
 * and the glass auto-opened it) cannot be constructed. */
const atBirthBase = (block: Block, record: StoreRecord): boolean =>
  (record.key as string) === (SYSTEM_KEY as string) &&
  block.provenance.kind === MACHINE_KIND &&
  isJsonObject(block.provenance.data) &&
  block.provenance.data["op"] === BRANCH_OP

const walkStoreRecords = (
  reader: BlockReader,
  tip: BlockId | undefined,
  visit: (record: StoreRecord, result: BlockId) => boolean,
  atBase?: (view: MapView) => void,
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
      if ((record.key as string) === (MAP_CHECKPOINT_KEY as string)) {
        if (atBase !== undefined && record.block !== null) {
          const checkpointed = decodeMapCheckpoint(reader(record.block))
          if (checkpointed !== undefined) {
            atBase(checkpointed)
            return
          }
        }
        // inert: an unreadable checkpoint (or a verifying walk) is walked past
      } else {
        if (visit(record, block.id)) return
        if (atBirthBase(block, record)) return // §13.3: the walk never crosses a birth
      }
    }
    cursor = block.parents[0]
  }
}

export const foldMap = (reader: BlockReader, tip: BlockId | undefined): MapView => {
  if (tip === undefined) return new Map()
  const deltas: Readonly<{ record: StoreRecord; result: BlockId }>[] = []
  let base: MapView | undefined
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
  const view = new Map<MapKey, MapEntry>(base)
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
 * neither checkpoint pairs nor the in-process memo. `foldMap ===
 * refoldMap` on every trajectory is the checkpoint law's witness. */
export const refoldMap = (reader: BlockReader, tip: BlockId | undefined): MapView => {
  const decided = new Set<string>()
  const view = new Map<MapKey, MapEntry>()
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
export const foldMapEntry = (reader: BlockReader, tip: BlockId | undefined, key: MapKey): MapEntry | undefined => {
  let entry: MapEntry | undefined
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
 * Recognized key classes (§9.1): `system` (the head's ONE ordered
 * declaration — what projects into its system region, in the
 * declaration's order), `tools/*` (tool declaration — one canonical
 * descriptor block whose `body` names the implementation),
 * `window/after` (exclusive Window boundary), `model/config` (the
 * config block), `table/held` (the head's HELD TABLE, §14.3).
 * Every other key is a FREE name — first-class, listed in the MAP
 * region (§10.9), read back with `sys_load`; standing content
 * (prompts, manuals) lies under ANY free key and enters the system region only
 * through a `system` declaration that names it. A tools key whose
 * suffix is no lawful ToolName is a malformed declaration, not a
 * free one (§14.5).
 */
export const WINDOW_AFTER_KEY = mapKeyFrom("window/after")
export const MODEL_CONFIG_KEY = mapKeyFrom("model/config")
/** §9.1/§14.3: the head's HELD TABLE — a standing list of tool names
 * this head's table holds, EXACTLY. Absent, the §14.3 default stands
 * (every granted systool plus every declared user tool, per-tool dials
 * apply). Standing, it is the one source: an instruction not named
 * here does not exist for this head — and a tool added to the machine
 * tomorrow does not leak into an attenuated head by default. */
export const TABLE_HELD_KEY = mapKeyFrom("table/held")
const TOOLS_NAMESPACE = "tools/"
/** §9.1/§9.2: the head's `system` declaration — the name says the
 * literal act: ONE ordered statement of what enters the SYSTEM part
 * of the request, and nothing else (records lie under ANY free key —
 * the declaration alone decides what projects). No namespace scans,
 * no name conventions, no ordering by key spelling: the list is the
 * law of the prompt. (The key was once spelled `context` — a word
 * that names the WHOLE request — and the overclaim bred confusion.) */
export const SYSTEM_KEY = mapKeyFrom("system")
/** §9.2: the ONE shape of a `system` declaration — a system message
 * whose ordered block parts pin the standing content, the pins its
 * parents, so a closure carries the whole prompt. Every minter (the
 * machine's branch tail, the write door) constructs HERE; two
 * spellings of the shape once stood one field apart. */
export const systemDeclarationBlock = (pins: readonly BlockId[], provenance: Provenance): Block =>
  BlockClass.create({
    type: MESSAGE_TYPE,
    payload: { role: "system", parts: pins.map((pin) => ({ kind: "block", block: pin })) },
    provenance,
    parents: [...pins],
  })
/** §13.3/§6.7: the head's birth note — caller, lifecycle, ending law.
 * A MACHINE key: the closure delivery, the RUNS region and the
 * `"caller"` address all read it, so the classifier owns it (a
 * machine-read key once wore the free class and listed itself in the
 * MAP region as ordinary data). The value stays verbatim — its
 * charity lives in the ONE reader (headNoteFrom: a mangled note is
 * inert) — and clearing it is unlink, the head's own lawful gesture. */
export const HEAD_NOTE_KEY = mapKeyFrom("head")
/** §8.4 THE CHECKPOINT IS A CACHE THAT LIVES BY THE LAWS OF DATA: a
 * machine-minted pair whose content block carries the complete folded
 * view at its point on the chain. The fold may terminate at it; it
 * establishes nothing — remove it and the machine is slower, never
 * different. It never enters any view, listing or window; only the
 * machine writes it (admission refuses the key); the witness is
 * refold equality. */
export const MAP_CHECKPOINT_KEY = mapKeyFrom("map/checkpoint")
export const CHECKPOINT_OP = "map.checkpoint"

/** §9.1: the recognized MACHINE keys as ONE spoken list — the keys
 * the machine itself reads and is wired to, against free keys it only
 * stores — derived from the very constants the classifier below reads:
 * every teaching that names the classes composes from here, never
 * restates them (a hand-restated list once taught four classes while
 * the machine recognized five, and the model could not learn
 * `table/held` from the one place it looks). */
export const MACHINE_KEY_SPELLINGS: readonly string[] = [
  `${TOOLS_NAMESPACE}*`,
  SYSTEM_KEY as string,
  HEAD_NOTE_KEY as string,
  MODEL_CONFIG_KEY as string,
  WINDOW_AFTER_KEY as string,
  TABLE_HELD_KEY as string,
]

export type KeyClass =
  | Readonly<{ kind: "system" }>
  | Readonly<{ kind: "tool"; tool: ToolName }>
  | Readonly<{ kind: "tool-malformed" }>
  | Readonly<{ kind: "window-after" }>
  | Readonly<{ kind: "model-config" }>
  | Readonly<{ kind: "table-held" }>
  | Readonly<{ kind: "checkpoint" }>
  | Readonly<{ kind: "head-note" }>
  | Readonly<{ kind: "free" }>

export const classifyKey = (key: MapKey): KeyClass => {
  if (key === SYSTEM_KEY) return { kind: "system" }
  if (key === MAP_CHECKPOINT_KEY) return { kind: "checkpoint" }
  if (key.startsWith(TOOLS_NAMESPACE)) {
    try {
      return { kind: "tool", tool: toolNameFrom(key.slice(TOOLS_NAMESPACE.length)) }
    } catch {
      return { kind: "tool-malformed" }
    }
  }
  if (key === HEAD_NOTE_KEY) return { kind: "head-note" }
  if (key === WINDOW_AFTER_KEY) return { kind: "window-after" }
  if (key === MODEL_CONFIG_KEY) return { kind: "model-config" }
  if (key === TABLE_HELD_KEY) return { kind: "table-held" }
  return { kind: "free" }
}

/** The tool table and the MAP region order by canonical key byte order
 * (§9) — never Map iteration, filesystem order or adapter whim. Key
 * names are ASCII, so UTF-16 compare is byte compare. */
export const inCanonicalKeyOrder = (view: MapView): readonly MapEntry[] =>
  [...view.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))

/** §9.1: the one reading of what a content block SAYS inline — a
 * message holding exactly one part: a json part answers its value, a
 * text part its text; anything else answers nothing. Dial blocks
 * (`tools/sys_*`), `model/config` and the MAP listing read here, so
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
