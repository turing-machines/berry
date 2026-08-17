import { test } from "node:test"
import assert from "node:assert/strict"
import { GRAPH_LENSES, inLens, rowMatches, rowOf, type GraphRow } from "../../clients/glass/src/graph-view.ts"
import type { GraphBlockView } from "../../server/wire.ts"

/** The record surface's pure half: envelope in, row out — total and
 * charitable, so the surface can never lose a fact to a reader. */

const view = (at: number, type: string, payload: unknown, provenance: unknown = { kind: "model", data: null }): GraphBlockView =>
  ({ id: `sha256:${"a".repeat(56)}${String(at).padStart(8, "0")}`, type, payload, provenance, parents: [], at }) as unknown as GraphBlockView

test("the one total reading — every block type gets a row, unknown shapes wear their type", () => {
  const call = rowOf(view(5, "message", { role: "tool_call", tool: "write_file", input: { file: "page.html" } }))
  assert.equal(call.kind, "call")
  assert.equal(call.title, "write_file")
  assert.equal(call.line, "page.html") // the call's one human line
  const result = rowOf(view(6, "message", { role: "tool_result", call: "x", status: "ok", files: {}, store: {} }))
  assert.equal(result.kind, "result")
  assert.equal(result.title, "result · ok")
  assert.equal(result.line, "files, store")
  const failed = rowOf(view(7, "message", { role: "tool_result", call: "x", status: "fault", fault: { code: "process_spawn_denied" } }))
  assert.equal(failed.line, "process_spawn_denied") // a failure names its code, never hides
  const words = rowOf(view(8, "message", { role: "assistant", parts: [{ kind: "text", text: "  Hello\n\nworld  " }] }))
  assert.equal(words.kind, "assistant")
  assert.equal(words.line, "Hello world")
  const act = rowOf(view(9, "message", { role: "user", parts: [{ kind: "json", value: { page: "sha256:x", event: { choice: "yes" } } }] }))
  assert.equal(act.line, "page act")
  const file = rowOf(view(10, "blob", { blob: "sha256:b", mediaType: "text/html", size: 120 }, { kind: "process", data: { name: "page.html" } }))
  assert.equal(file.kind, "file")
  assert.equal(file.title, "page.html")
  assert.equal(file.line, "text/html · 120 bytes")
  const unit = rowOf(view(11, "process", { event: "spawned", path: "/workspace/serve.js" }))
  assert.equal(unit.kind, "process")
  assert.equal(unit.title, "process spawned")
  assert.equal(unit.line, "/workspace/serve.js")
  const foreign = rowOf(view(12, "future-type", { anything: true }))
  assert.equal(foreign.kind, "other")
  assert.equal(foreign.title, "future-type") // never a dropped block
})

test("the lenses scope by register — all shows everything, each register only its own", () => {
  const kinds = ["user", "assistant", "system", "call", "result", "file", "process", "other"] as const
  for (const kind of kinds) assert.ok(inLens(kind, "all"))
  assert.ok(inLens("assistant", "words") && inLens("user", "words") && inLens("system", "words"))
  assert.ok(!inLens("call", "words"))
  assert.ok(inLens("call", "work") && inLens("result", "work") && !inLens("file", "work"))
  assert.ok(inLens("file", "files") && !inLens("process", "files"))
  assert.ok(inLens("process", "processes") && !inLens("other", "processes"))
  assert.equal(GRAPH_LENSES[0], "all")
})

test("the search finds by anything a row shows AND by the full id — a pasted digest prefix lands on its block", () => {
  const row: GraphRow = { id: "sha256:abcdef1234", at: 3, kind: "call", title: "write_file", line: "page.html", meta: "model · abcdef12" }
  assert.ok(rowMatches(row, ""))
  assert.ok(rowMatches(row, "  WRITE_file "))
  assert.ok(rowMatches(row, "page.htm"))
  assert.ok(rowMatches(row, "sha256:abcdef"))
  assert.ok(rowMatches(row, "model"))
  assert.ok(!rowMatches(row, "nothing-of-the-sort"))
})
