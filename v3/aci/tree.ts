import type { JsonValue } from "../core/json.ts"
import { isJsonObject } from "../core/json.ts"

/**
 * A FILE TREE: many files standing as one block (§11 manifest) — the
 * machine's git-tree. One address names a whole directory of
 * content-addressed files, so anything made of files — a screen and its
 * modules, a skill and its scripts, a bundle of data — travels, pins and
 * revises as a single block.
 *
 * The shape is the manifest pattern the contract carries for every such
 * bundle: ONE message whose first part is a JSON map from path to INDEX,
 * followed by the file parts in that order. The values index the parts and
 * are never disguised block ids: the parts themselves pin every file, so
 * the whole tree is one address, the DAG holds its closure, and a tree
 * cannot half-exist.
 *
 * A tree is immutable, like every block. A new version is a new manifest —
 * unchanged files pin the same blobs, nothing is written twice — and
 * moving a Ref to it is how a name changes what it shows, with no bytes
 * rewritten anywhere. What a tree MEANS is its consumer's law: the screen
 * door serves one as a page's origin, a skills road may materialize one as
 * a directory in Computer. This module owns only the shape.
 */
export type FileTree = Readonly<{
  /** Path to the block holding that file's bytes, in the manifest's order. */
  files: ReadonlyMap<string, string>
}>

/** The manifest's own payload, as the machine writes it: the map first,
 * then one block part per file, in the map's declared order. */
export const treePayload = (files: readonly Readonly<{ path: string; block: string }>[]): JsonValue => {
  const index: { [path: string]: JsonValue } = {}
  files.forEach((file, at) => {
    index[file.path] = at
  })
  return {
    role: "assistant",
    parts: [
      { kind: "json", value: { tree: index } },
      ...files.map((file) => ({ kind: "block", block: file.block })),
    ],
  } as unknown as JsonValue
}

/**
 * Read a manifest back. Structure only — a map of paths to positions and
 * the parts they point at. A path that could climb out of its tree is
 * refused here, where the tree is read, so no door downstream has to
 * remember to check.
 */
export const readTree = (payload: JsonValue): FileTree | undefined => {
  if (!isJsonObject(payload)) return undefined
  const parts = payload["parts"]
  if (!Array.isArray(parts) || parts.length < 2) return undefined
  const head = parts[0]
  if (!isJsonObject(head) || head["kind"] !== "json" || !isJsonObject(head["value"])) return undefined
  const index = head["value"]["tree"]
  if (!isJsonObject(index)) return undefined
  const blocks: string[] = []
  for (const part of parts.slice(1)) {
    if (!isJsonObject(part) || part["kind"] !== "block" || typeof part["block"] !== "string") return undefined
    blocks.push(part["block"])
  }
  const files = new Map<string, string>()
  for (const path of Object.keys(index)) {
    const at = index[path]
    if (typeof at !== "number" || !Number.isInteger(at) || at < 0 || at >= blocks.length) return undefined
    if (!isSafePath(path)) return undefined
    files.set(path, blocks[at]!)
  }
  if (files.size === 0) return undefined
  return { files }
}

/** A path INSIDE a tree and nowhere else: relative, no climbing, no root,
 * no scheme. A door that resolves anything else is a second road into the
 * graph. */
export const isSafePath = (path: string): boolean =>
  path !== "" &&
  !path.startsWith("/") &&
  !path.includes("\\") &&
  !path.includes("://") &&
  !path.split("/").some((segment) => segment === "" || segment === "." || segment === "..")
