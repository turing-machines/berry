import { test } from "node:test"
import assert from "node:assert/strict"
import type { JsonValue } from "../../core/json.ts"
import { MESSAGE_TYPE } from "../../core/block.ts"
import type { BlockId } from "../../core/codec.ts"
import { isFault } from "../../core/fault.ts"
import { decodeTree, mintTree } from "../../machine/tree.ts"

const blockId = (fill: string): BlockId => `sha256:${fill.repeat(64)}` as BlockId

const refuses = (payload: JsonValue): void => {
  assert.throws(
    () => decodeTree(payload),
    (e: unknown) => isFault(e) && e.fault.code === "tree_manifest_invalid",
  )
}

test("§11.10 the writer and the reader are one codec: order round-trips, even for numeric-looking paths", () => {
  const entries = [
    { path: "10", block: blockId("a") },
    { path: "2", block: blockId("b") },
    { path: "src/main.ts", block: blockId("c") },
  ]
  const manifest = mintTree(entries)
  assert.deepEqual(decodeTree(manifest.payload), entries) // delivery order, not key order
  assert.deepEqual(manifest.parents, entries.map((e) => e.block)) // §4.7: every file attaches as a parent
})

test("§11.10 the JSON values only index the parts — a map naming a missing part cannot half-exist", () => {
  refuses({ role: "user", parts: [{ kind: "json", value: { "a.txt": 2 } }, { kind: "block", block: blockId("a") }] })
  refuses({ role: "user", parts: [{ kind: "json", value: { "a.txt": 0 } }, { kind: "block", block: blockId("a") }] })
  refuses({ role: "user", parts: [{ kind: "json", value: { "a.txt": blockId("a") } }, { kind: "block", block: blockId("a") }] }) // a disguised BlockId is not an index
})

test("§11.10 every part is named by exactly one path", () => {
  refuses({
    role: "user",
    parts: [{ kind: "json", value: { "a.txt": 1, "b.txt": 1 } }, { kind: "block", block: blockId("a") }],
  })
  refuses({ role: "user", parts: [{ kind: "json", value: {} }, { kind: "block", block: blockId("a") }] }) // an unnamed part
})

test("§11.10 a file part is a pin — text in a file position refuses", () => {
  refuses({ role: "user", parts: [{ kind: "json", value: { "a.txt": 1 } }, { kind: "text", text: "not a pin" }] })
  refuses({ role: "user", parts: [{ kind: "text", text: "no map" }, { kind: "block", block: blockId("a") }] })
})

test("§11.10 the writer refuses duplicate or empty paths — the caller resolves rewrites first", () => {
  assert.throws(
    () => mintTree([{ path: "a", block: blockId("a") }, { path: "a", block: blockId("b") }]),
    (e: unknown) => isFault(e) && e.fault.code === "tree_manifest_invalid",
  )
  assert.throws(
    () => mintTree([{ path: "", block: blockId("a") }]),
    (e: unknown) => isFault(e) && e.fault.code === "tree_manifest_invalid",
  )
})

test("§11.10 an empty tree is one lawful address", () => {
  const manifest = mintTree([])
  assert.equal(manifest.type, MESSAGE_TYPE)
  assert.deepEqual(manifest.parents, [])
  assert.deepEqual(decodeTree(manifest.payload), [])
})
