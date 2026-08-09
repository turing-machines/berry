import type { JsonValue } from "../core/json.ts"
import { isJsonObject } from "../core/json.ts"
import { fault } from "../core/fault.ts"
import type { BlockId } from "../core/codec.ts"
import type { Block } from "../core/block.ts"
import { Block as BlockClass, MESSAGE_TYPE } from "../core/block.ts"
import { decodeMessage } from "../core/message.ts"

/**
 * The tree manifest (§11.10): one `message` — one JSON part holding a
 * path→index map, then ordered `block` parts pinning every file in the
 * DAG. The JSON values only index the parts — never disguised BlockIds —
 * so a tree is one address and cannot half-exist: a map naming a part
 * that is not there, a part no path names, or a non-block file part all
 * refuse to decode. One codec, one reader, one writer, all Machine's;
 * meaning belongs to the consumer.
 */

export type TreeEntry = Readonly<{ path: string; block: BlockId }>

const provenance = { kind: "machine", data: { op: "tree" } }

/** The one writer: entries in delivery order, each path unique — the
 * caller resolves rewrites before minting. The file blocks attach as
 * parents through the exposure law (§4.7). */
export const mintTree = (entries: readonly TreeEntry[]): Block => {
  const map: { [path: string]: number } = {}
  for (const [at, entry] of entries.entries()) {
    if (entry.path.length === 0 || map[entry.path] !== undefined) {
      throw fault("tree_manifest_invalid", { expected: "unique non-empty paths", observed: entry.path })
    }
    map[entry.path] = at + 1
  }
  const payload: JsonValue = {
    role: "user",
    parts: [{ kind: "json", value: map }, ...entries.map((entry) => ({ kind: "block", block: entry.block }))],
  }
  return BlockClass.create({ type: MESSAGE_TYPE, payload, provenance, parents: entries.map((entry) => entry.block) })
}

/** The one reader: refuses everything the writer cannot have written. */
export const decodeTree = (payload: JsonValue): readonly TreeEntry[] => {
  const message = decodeMessage(payload)
  if (message.role === "tool_call" || message.role === "tool_result") {
    throw fault("tree_manifest_invalid", { expected: "a content message", observed: message.role })
  }
  const first = message.parts[0]
  if (first === undefined || first.kind !== "json" || !isJsonObject(first.value)) {
    throw fault("tree_manifest_invalid", { expected: "one JSON path map first", observed: first?.kind ?? "nothing" })
  }
  const files = message.parts.slice(1)
  const ordered: (TreeEntry | undefined)[] = new Array(files.length).fill(undefined)
  for (const [path, index] of Object.entries(first.value)) {
    // The part lookup is the whole index law: out-of-range, fractional and
    // disguised-BlockId values all miss a part — an explicit range guard
    // died as a restatement under mutation.
    if (typeof index !== "number" || ordered[index - 1] !== undefined) {
      throw fault("tree_manifest_invalid", { expected: "each value one distinct part index", observed: { path, index } })
    }
    const part = files[index - 1]
    if (part === undefined || part.kind !== "block") {
      throw fault("tree_manifest_invalid", { expected: "a block part at the named index", observed: { path, index } })
    }
    ordered[index - 1] = { path, block: part.block }
  }
  const entries = ordered.flatMap((entry) => (entry === undefined ? [] : [entry]))
  if (entries.length !== files.length) {
    throw fault("tree_manifest_invalid", { expected: "every part named by exactly one path", observed: { parts: files.length, named: entries.length } })
  }
  return entries // part order is delivery order — the reader returns the writer's order always
}
