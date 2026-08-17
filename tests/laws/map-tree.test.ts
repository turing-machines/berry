import { test } from "node:test"
import assert from "node:assert/strict"
import { mapTreeOf, treeHoldsBlock, type MapGroup, type MapLeaf } from "../../clients/glass/src/map-tree.ts"

/** THE MAP TREE: a branching node (two or more children) folds; a
 * single-child chain compresses into one full-path row — nothing a
 * fold would hide; groups stand before leaves, each run alphabetical,
 * at every depth. Pure derivation over the door's entry list. */

const entry = (key: string) => ({ key, block: `sha256:${key.replaceAll("/", "-")}` })

test("a single-child chain never folds — the full path shows as one row, at any depth", () => {
  const tree = mapTreeOf([entry("model/config"), entry("notes/entry")])
  assert.deepEqual(
    tree.map((node) => [node.kind, node.label]),
    [
      ["leaf", "model/config"],
      ["leaf", "notes/entry"],
    ],
    "two lone chains are two full-path leaves — no group wraps a single descendant",
  )
})

test("two or more children make a foldable group; compression still applies to the unbranched stem above the fork; groups order alphabetically", () => {
  const tree = mapTreeOf([entry("tools/browse"), entry("tools/render"), entry("applications/glass/call"), entry("applications/glass/theme")])
  assert.equal(tree.length, 2)
  const apps = tree[0] as MapGroup
  assert.equal(apps.label, "applications/glass", "the unbranched stem compresses INTO the group label — and groups sort alphabetically")
  assert.equal(apps.path, "applications/glass")
  assert.deepEqual(
    apps.children.map((child) => (child as MapLeaf).label),
    ["call", "theme"],
  )
  const tools = tree[1] as MapGroup
  assert.equal(tools.kind, "group")
  assert.equal(tools.label, "tools")
  assert.equal(tools.count, 2)
  assert.deepEqual(
    tools.children.map((child) => (child as MapLeaf).label),
    ["browse", "render"],
    "members show their path RELATIVE to the group — the group already names the stem",
  )
})

test("nesting: a fork below a fork is a group inside a group, counts fold up, groups stand before leaves at every depth", () => {
  const tree = mapTreeOf([entry("tools/web/fetch"), entry("tools/web/search"), entry("tools/bash")])
  const tools = tree[0] as MapGroup
  assert.equal(tools.count, 3)
  const web = tools.children[0] as MapGroup
  assert.equal(web.kind, "group")
  assert.equal(web.label, "web")
  assert.equal(web.count, 2)
  assert.equal((tools.children[1] as MapLeaf).label, "bash", "the leaf follows the group whatever the alphabet says")
})

test("groups stand before leaves, each run alphabetical — the file-manager order the head store reads in", () => {
  const tree = mapTreeOf([
    entry("context"),
    entry("head"),
    entry("window/after"),
    entry("run/call/spec"),
    entry("run/main/spec"),
    entry("prompts/identity"),
    entry("prompts/machine"),
    entry("model/config"),
  ])
  assert.deepEqual(
    tree.map((node) => [node.kind, node.label]),
    [
      ["group", "prompts"],
      ["group", "run"],
      ["leaf", "context"],
      ["leaf", "head"],
      ["leaf", "model/config"],
      ["leaf", "window/after"],
    ],
    "folders first alphabetically, then files alphabetically — compressed chains count as the leaves they are",
  )
})

test("a key that is both a value and a namespace keeps its own row first, named whole", () => {
  const tree = mapTreeOf([entry("tools"), entry("tools/browse"), entry("tools/render")])
  const tools = tree[0] as MapGroup
  assert.equal(tools.kind, "group")
  assert.equal((tools.children[0] as MapLeaf).label, "tools", "the double role stays unambiguous — the full key names the value row")
  assert.equal(tools.count, 3)
})

test("a folded group still answers whether it holds the showing block — a selection never goes invisible", () => {
  const tree = mapTreeOf([entry("tools/browse"), entry("tools/render")])
  const tools = tree[0] as MapGroup
  assert.equal(treeHoldsBlock(tools, "sha256:tools-browse"), true)
  assert.equal(treeHoldsBlock(tools, "sha256:elsewhere"), false)
})
