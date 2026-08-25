import assert from "node:assert/strict"
import { test } from "node:test"
import { BlockDraft } from "../memory/block.ts"
import { Memory } from "../memory/memory.ts"
import { Tree } from "../memory/tree.ts"

test("Tree has one canonical address for one finite labelled map", () => {
  const memory = Memory.volatile()
  const alpha = memory.append(BlockDraft.data([{ kind: "text", text: "alpha" }], "world"))
  const beta = memory.append(BlockDraft.data([{ kind: "text", text: "beta" }], "world"))
  const left = new Tree([{ label: "beta", address: beta }, { label: "alpha", address: alpha }]).write(memory)
  const right = new Tree([{ label: "alpha", address: alpha }, { label: "beta", address: beta }]).write(memory)

  assert.equal(left.value, right.value)
  const block = memory.read(left)
  assert.ok(block)
  assert.deepEqual(block.content, [
    { kind: "json", value: { tree: ["alpha", "beta"] } },
    { kind: "block", block: alpha },
    { kind: "block", block: beta },
  ])
  assert.deepEqual(Tree.from(block).entries, [{ label: "alpha", address: alpha }, { label: "beta", address: beta }])
})

test("Tree permits aliases, pins each target once, and resolves paths one hop at a time", () => {
  const memory = Memory.volatile()
  const value = memory.append(BlockDraft.data([{ kind: "text", text: "value" }], "world"))
  const child = new Tree([{ label: "first", address: value }, { label: "second", address: value }]).write(memory)
  const root = new Tree([{ label: "child", address: child }]).write(memory)

  assert.equal(memory.read(child)?.parents.length, 1)
  assert.equal(Tree.at(memory, root, ["child", "second"])?.equals(value), true)
  assert.equal(Tree.at(memory, root, ["missing"]), undefined)
})

test("Tree refuses manifests whose labels and typed edges disagree", () => {
  const memory = Memory.volatile()
  const value = memory.append(BlockDraft.data([{ kind: "text", text: "value" }], "world"))
  const duplicate = memory.append(BlockDraft.data([
    { kind: "json", value: { tree: ["a", "a"] } },
    { kind: "block", block: value },
    { kind: "block", block: value },
  ], "world"))
  const unnamed = memory.append(BlockDraft.data([
    { kind: "json", value: { tree: [] } },
    { kind: "block", block: value },
  ], "world"))
  const reorderedAlias = memory.append(BlockDraft.data([
    { kind: "json", value: { tree: ["b", "a"] } },
    { kind: "block", block: value },
    { kind: "block", block: value },
  ], "world"))

  assert.throws(() => Tree.from(memory.read(duplicate) as NonNullable<ReturnType<typeof memory.read>>), /canonical order/)
  assert.throws(() => Tree.from(memory.read(unnamed) as NonNullable<ReturnType<typeof memory.read>>), /does not name every part/)
  assert.throws(() => Tree.from(memory.read(reorderedAlias) as NonNullable<ReturnType<typeof memory.read>>), /canonical order/)
  assert.equal(Tree.of(memory.read(duplicate)), undefined)
  assert.equal(Tree.of(memory.read(unnamed)), undefined)
  assert.equal(Tree.of(memory.read(reorderedAlias)), undefined)
})
