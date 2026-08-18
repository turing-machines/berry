import type { BlockId, Opaque } from "./codec.ts"
import { blockIdFromText, DIGEST_TEXT_SOURCE } from "./codec.ts"
import { fault } from "./fault.ts"

/**
 * Identity domains (§2): all name types are opaque; conversion happens only
 * in these validating boundary constructors; casts between identity domains
 * are forbidden (§2.5). No operation guesses a target domain from a string
 * (§2.7).
 */
export type HeadName = Opaque<string, "HeadName">
export type ToolName = Opaque<string, "ToolName">
/** The one name a model mints and speaks (§8): the map's
 * verbal key. Digests are not names — they are the layer below. */
export type MapKey = Opaque<string, "MapKey">
export type BlockType = Opaque<string, "BlockType">
export type ProcessId = Opaque<string, "ProcessId">

/** Slash-separated path names: no empty, leading or trailing segment. */
const PATH_NAME = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/
const PATH_NAME_SHAPE = "segments of [A-Za-z0-9._-] separated by single slashes"
const MAX_PATH_NAME = 256

const FLAT_NAME = /^[a-z][a-z0-9_-]*$/
const FLAT_NAME_SHAPE = "lowercase [a-z0-9_-], starting with a letter"
const MAX_FLAT_NAME = 128

const parsePathName = (text: string, code: string): string => {
  if (typeof text !== "string" || text.length === 0 || text.length > MAX_PATH_NAME || !PATH_NAME.test(text)) {
    throw fault(code, {
      expected: PATH_NAME_SHAPE,
      observed: typeof text === "string" ? text.slice(0, 80) : typeof text,
    })
  }
  return text
}

const parseFlatName = (text: string, code: string): string => {
  if (typeof text !== "string" || text.length === 0 || text.length > MAX_FLAT_NAME || !FLAT_NAME.test(text)) {
    throw fault(code, {
      expected: FLAT_NAME_SHAPE,
      observed: typeof text === "string" ? text.slice(0, 80) : typeof text,
    })
  }
  return text
}

/** §14.13: the machine's address vocabulary — `graph:` marks a string
 * as DEFINITELY a pointer into the record (a block digest or a
 * standing key), so dereference is explicit intent, never a sniff. */
export const GRAPH_POINTER_PREFIX = "graph:"

export const headNameFrom = (text: string): HeadName => parsePathName(text, "head_name_invalid") as HeadName

/** §19.1: the root Head a bare machine boots and a bare door addresses. */
export const ROOT_HEAD: HeadName = "main" as HeadName

export const mapKeyFrom = (text: string): MapKey => parsePathName(text, "store_key_invalid") as MapKey

export const toolNameFrom = (text: string): ToolName => parseFlatName(text, "tool_name_invalid") as ToolName

export const blockTypeFrom = (text: string): BlockType => parseFlatName(text, "block_type_invalid") as BlockType

/** §6.6: a machine-minted HeadName derives from the minting call's
 * BlockId — no stored map. `call/` names a user-tool callee (§14.12),
 * `run/` a `sys_run` branch (§13.3); one constructor, so the two
 * namespaces can never drift in shape. */
export const mintedHeadName = (namespace: "call" | "run", call: BlockId): HeadName =>
  headNameFrom(`${namespace}/${call.slice("sha256:".length)}`)

/** §14.11/§6.6: `call/` names a DRIVEN callee — a head that completes
 * through its caller's driver; the scheduler never runs one. The wake
 * gate and the birth-name refusal read this one predicate. */
export const isCalleeHeadName = (name: HeadName): boolean => name.startsWith("call/")

/** §6.6: a SPOKEN birth name — a caller's or a door's choice. The
 * machine-minted namespaces are refused: a child named into `call/`
 * would be a head the scheduler lawfully never runs, and a `run/`
 * claim would wear a minted identity it was never issued. */
export const spawnNameFrom = (text: string): HeadName => {
  const name = headNameFrom(text)
  if (name.startsWith("call/") || name.startsWith("run/")) {
    throw fault("head_name_reserved", {
      observed: name.slice(0, 80),
      expected: "a name outside the machine-minted call/ and run/ namespaces",
    })
  }
  return name
}

/** The `sys_*` namespace is reserved for systools (§14.1). */
const SYSTOOL_PREFIX = "sys_"

export const isSystoolName = (name: ToolName): boolean => name.startsWith(SYSTOOL_PREFIX)

/**
 * ProcessId (§11.1): a domain-tagged canonical encoding of the launching
 * HeadName and `tool_call` BlockId — unique, never reused, decodable
 * without a store scan, distinguishing the owning Head even when
 * branches share the launch call. No address, no authority, no portable
 * identity. The tag is a domain WORD: the old `p1` read as an ordinal —
 * a live model saw two different daemons both print `p1:…`, concluded
 * "processes dedup", and left an orphan running — so no part of the id
 * may look like a counter.
 */
const PROCESS_TAG = "proc"
const PROCESS_ID = new RegExp(`^proc:([A-Za-z0-9._-]+(?:\\/[A-Za-z0-9._-]+)*):(${DIGEST_TEXT_SOURCE})$`)
const PROCESS_ID_SHAPE = "proc:<head name>:<launch call block id>"

export const processIdFor = (head: HeadName, call: BlockId): ProcessId =>
  `${PROCESS_TAG}:${head}:${call}` as ProcessId

export const processIdFrom = (text: string): ProcessId => {
  decodeProcessId(text as ProcessId)
  return text as ProcessId
}

export const decodeProcessId = (id: ProcessId): Readonly<{ head: HeadName; call: BlockId }> => {
  const match = typeof id === "string" ? PROCESS_ID.exec(id) : null
  if (match === null || match[1] === undefined || match[2] === undefined) {
    throw fault("process_id_invalid", {
      expected: PROCESS_ID_SHAPE,
      observed: typeof id === "string" ? id.slice(0, 120) : typeof id,
    })
  }
  return { head: headNameFrom(match[1]), call: blockIdFromText(match[2]) }
}
