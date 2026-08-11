import { test } from "node:test"
import assert from "node:assert/strict"
import { readDrafts, writeDrafts } from "../../app/src/drafts.ts"

/** Per-head composer drafts: glass-local memory under its own storage
 * key, read charitably — losing a draft loses typing, never a fact. */

test("drafts round-trip; garbage and foreign shapes read as nothing", () => {
  assert.deepEqual(readDrafts(writeDrafts({ main: "half a thought", "workers/a": "ping" })), { main: "half a thought", "workers/a": "ping" })
  assert.deepEqual(readDrafts(null), {})
  assert.deepEqual(readDrafts("not json {"), {})
  assert.deepEqual(readDrafts(JSON.stringify({ v: 2, drafts: { main: "kept" } })), {})
})

test("a foreign entry drops alone; an empty draft never persists as an entry", () => {
  assert.deepEqual(readDrafts(JSON.stringify({ v: 1, drafts: { main: "kept", other: 42, empty: "" } })), { main: "kept" })
})
