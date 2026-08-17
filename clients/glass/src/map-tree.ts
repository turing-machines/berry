import type { MapEntryView } from "../../../server/wire.ts"

/**
 * THE MAP TREE: a pure derivation over the door's canonical entry
 * list — the navigator's MAP section groups keys by their `/` path.
 * Three laws, all the user's own words:
 *  - a node with TWO OR MORE children is a foldable group;
 *  - a chain of single children never folds — it compresses into the
 *    one row showing the full path (there is nothing a fold would
 *    hide). Compression applies at every depth, so `applications/
 *    glass` reads as one group when `applications` has no other
 *    child;
 *  - groups stand before leaves, each run alphabetical, at every
 *    depth — the file-manager order. The one exception is a dual-role
 *    key's own value row, which stays FIRST inside its group.
 * The eye's only state is which groups stand open.
 */
export type MapLeaf = Readonly<{ kind: "leaf"; label: string; entry: MapEntryView }>
export type MapGroup = Readonly<{ kind: "group"; path: string; label: string; count: number; children: readonly MapTreeNode[] }>
export type MapTreeNode = MapLeaf | MapGroup

type Raw = { entry?: MapEntryView; children: Map<string, Raw> }

const leavesOf = (node: MapTreeNode): number => (node.kind === "leaf" ? 1 : node.count)

/** Groups before leaves, each run alphabetical — byte compare, the
 * same collation the door's canonical key order speaks. */
const ordered = (nodes: readonly MapTreeNode[]): readonly MapTreeNode[] =>
  [...nodes].sort((a, b) => (a.kind === b.kind ? (a.label < b.label ? -1 : a.label > b.label ? 1 : 0) : a.kind === "group" ? -1 : 1))

/** Does the (possibly folded) subtree hold the named block? The
 * navigator marks a folded group whose member is SHOWING — a selection
 * must never become invisible to the list that made it. */
export const treeHoldsBlock = (node: MapTreeNode, block: string): boolean =>
  node.kind === "leaf" ? node.entry.block === block : node.children.some((child) => treeHoldsBlock(child, block))

const compile = (name: string, path: string, raw: Raw): MapTreeNode => {
  // Single-child chains without an entry of their own compress into
  // the child — the shown label accumulates the full path.
  let held = raw
  let label = name
  let at = path
  while (held.entry === undefined && held.children.size === 1) {
    const [childName, child] = [...held.children][0] as [string, Raw]
    label = `${label}/${childName}`
    at = `${at}/${childName}`
    held = child
  }
  if (held.children.size === 0) {
    return { kind: "leaf", label, entry: held.entry as MapEntryView }
  }
  // A key that is both a value and a namespace keeps its own row first,
  // named by its full key so the double role stays unambiguous.
  const own: MapTreeNode[] = held.entry === undefined ? [] : [{ kind: "leaf", label: held.entry.key, entry: held.entry }]
  const rest: MapTreeNode[] = []
  for (const [childName, child] of held.children) rest.push(compile(childName, `${at}/${childName}`, child))
  const children = [...own, ...ordered(rest)]
  return { kind: "group", path: at, label, count: children.reduce((sum, child) => sum + leavesOf(child), 0), children }
}

export const mapTreeOf = (entries: readonly MapEntryView[]): readonly MapTreeNode[] => {
  const root: Raw = { children: new Map() }
  for (const entry of entries) {
    let node = root
    for (const segment of entry.key.split("/")) {
      let child = node.children.get(segment)
      if (child === undefined) {
        child = { children: new Map() }
        node.children.set(segment, child) // insertion order IS the door's canonical order
      }
      node = child
    }
    node.entry = entry
  }
  return ordered([...root.children].map(([name, raw]) => compile(name, name, raw)))
}
