import { test } from "node:test"
import assert from "node:assert/strict"
import { readDrafts, rebindDrafts, writeDrafts } from "../../clients/glass/src/drafts.ts"

/** Per-head composer drafts: glass-local memory under its own storage
 * key, read charitably — losing a draft loses typing, never a fact.
 * §5.13: drafts belong to the record line they were typed toward. */

test("drafts round-trip with their line; garbage and foreign shapes read as nothing", () => {
  assert.deepEqual(readDrafts(writeDrafts({ line: "l1", drafts: { main: "half a thought", "workers/a": "ping" } })), {
    line: "l1",
    drafts: { main: "half a thought", "workers/a": "ping" },
  })
  assert.deepEqual(readDrafts(null), { line: "", drafts: {} })
  assert.deepEqual(readDrafts("not json {"), { line: "", drafts: {} })
  assert.deepEqual(readDrafts(JSON.stringify({ v: 2, drafts: { main: "kept" } })), { line: "", drafts: {} })
})

test("a foreign entry drops alone; an empty draft never persists as an entry", () => {
  assert.deepEqual(readDrafts(JSON.stringify({ v: 1, drafts: { main: "kept", other: 42, empty: "" } })), { line: "", drafts: { main: "kept" } })
})

test("§5.13 drafts belong to the line they were typed toward — first sight binds, a reset drops them", () => {
  const unbound = { line: "", drafts: { main: "half a thought" } }
  assert.deepEqual(rebindDrafts(unbound, "l1"), { line: "l1", drafts: { main: "half a thought" } }) // first sight adopts
  const bound = { line: "l1", drafts: { main: "half a thought" } }
  assert.equal(rebindDrafts(bound, "l1"), bound) // the same line keeps the words
  assert.equal(rebindDrafts(bound, ""), bound) // an unnamed line never rebinds
  assert.deepEqual(rebindDrafts(bound, "l2"), { line: "l2", drafts: {} }) // a dead line's words never surface on a fresh one
})
