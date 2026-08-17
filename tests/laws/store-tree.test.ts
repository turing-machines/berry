import { test } from "node:test"
import assert from "node:assert/strict"
import { storeTreeOf, treeHoldsBlock, type StoreGroup, type StoreLeaf } from "../../clients/glass/src/store-tree.ts"

/** THE STORE TREE: a branching node (two or more children) folds; a
 * single-child chain compresses into one full-path row — nothing a
 * fold would hide. Pure derivation over the door's canonical order. */

const entry = (key: string) => ({ key, block: `sha256:${key.replaceAll("/", "-")}` })

test("a single-child chain never folds — the full path shows as one row, at any depth", () => {
  const tree = storeTreeOf([entry("model/config"), entry("prefix/entry")])
  assert.deepEqual(
    tree.map((node) => [node.kind, node.label]),
    [
      ["leaf", "model/config"],
      ["leaf", "prefix/entry"],
    ],
    "two lone chains are two full-path leaves — no group wraps a single descendant",
  )
})

test("two or more children make a foldable group; compression still applies to the unbranched stem above the fork", () => {
  const tree = storeTreeOf([entry("tools/browse"), entry("tools/render"), entry("applications/glass/call"), entry("applications/glass/theme")])
  assert.equal(tree.length, 2)
  const tools = tree[0] as StoreGroup
  assert.equal(tools.kind, "group")
  assert.equal(tools.label, "tools")
  assert.equal(tools.count, 2)
  assert.deepEqual(
    tools.children.map((child) => (child as StoreLeaf).label),
    ["browse", "render"],
    "members show their path RELATIVE to the group — the group already names the stem",
  )
  const apps = tree[1] as StoreGroup
  assert.equal(apps.label, "applications/glass", "the unbranched stem compresses INTO the group label")
  assert.equal(apps.path, "applications/glass")
  assert.deepEqual(
    apps.children.map((child) => (child as StoreLeaf).label),
    ["call", "theme"],
  )
})

test("nesting: a fork below a fork is a group inside a group, counts fold up, canonical order survives", () => {
  const tree = storeTreeOf([entry("tools/web/fetch"), entry("tools/web/search"), entry("tools/bash")])
  const tools = tree[0] as StoreGroup
  assert.equal(tools.count, 3)
  const web = tools.children[0] as StoreGroup
  assert.equal(web.kind, "group")
  assert.equal(web.label, "web")
  assert.equal(web.count, 2)
  assert.equal((tools.children[1] as StoreLeaf).label, "bash")
})

test("a key that is both a value and a namespace keeps its own row first, named whole", () => {
  const tree = storeTreeOf([entry("tools"), entry("tools/browse"), entry("tools/render")])
  const tools = tree[0] as StoreGroup
  assert.equal(tools.kind, "group")
  assert.equal((tools.children[0] as StoreLeaf).label, "tools", "the double role stays unambiguous — the full key names the value row")
  assert.equal(tools.count, 3)
})

test("a folded group still answers whether it holds the showing block — a selection never goes invisible", () => {
  const tree = storeTreeOf([entry("tools/browse"), entry("tools/render")])
  const tools = tree[0] as StoreGroup
  assert.equal(treeHoldsBlock(tools, "sha256:tools-browse"), true)
  assert.equal(treeHoldsBlock(tools, "sha256:elsewhere"), false)
})
