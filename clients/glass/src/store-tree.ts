import type { StoreEntryView } from "../../../server/wire.ts"

/**
 * THE STORE TREE: a pure derivation over the door's canonical entry
 * list — the navigator's STORE section groups keys by their `/` path.
 * Two laws, both the user's own words:
 *  - a node with TWO OR MORE children is a foldable group;
 *  - a chain of single children never folds — it compresses into the
 *    one row showing the full path (there is nothing a fold would
 *    hide). Compression applies at every depth, so `applications/
 *    glass` reads as one group when `applications` has no other
 *    child.
 * The door's canonical order is preserved throughout — the tree is a
 * projection of the fold, never a re-sort; the eye's only state is
 * which groups stand open.
 */
export type StoreLeaf = Readonly<{ kind: "leaf"; label: string; entry: StoreEntryView }>
export type StoreGroup = Readonly<{ kind: "group"; path: string; label: string; count: number; children: readonly StoreTreeNode[] }>
export type StoreTreeNode = StoreLeaf | StoreGroup

type Raw = { entry?: StoreEntryView; children: Map<string, Raw> }

const leavesOf = (node: StoreTreeNode): number => (node.kind === "leaf" ? 1 : node.count)

/** Does the (possibly folded) subtree hold the named block? The
 * navigator marks a folded group whose member is SHOWING — a selection
 * must never become invisible to the list that made it. */
export const treeHoldsBlock = (node: StoreTreeNode, block: string): boolean =>
  node.kind === "leaf" ? node.entry.block === block : node.children.some((child) => treeHoldsBlock(child, block))

const compile = (name: string, path: string, raw: Raw): StoreTreeNode => {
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
    return { kind: "leaf", label, entry: held.entry as StoreEntryView }
  }
  // A key that is both a value and a namespace keeps its own row first,
  // named by its full key so the double role stays unambiguous.
  const children: StoreTreeNode[] = held.entry === undefined ? [] : [{ kind: "leaf", label: held.entry.key, entry: held.entry }]
  for (const [childName, child] of held.children) children.push(compile(childName, `${at}/${childName}`, child))
  return { kind: "group", path: at, label, count: children.reduce((sum, child) => sum + leavesOf(child), 0), children }
}

export const storeTreeOf = (entries: readonly StoreEntryView[]): readonly StoreTreeNode[] => {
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
  return [...root.children].map(([name, raw]) => compile(name, name, raw))
}
