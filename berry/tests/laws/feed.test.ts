import { test } from "node:test"
import assert from "node:assert/strict"
import { buildFeed } from "../../app/src/feed.ts"
import type { BlockView, RecordPage } from "../../server/wire.ts"

/** §12.4 on the glass: landing is evidence, showing is naming. The
 * fold is pure — the record in, the rows out — so the law witnesses
 * here without a browser. */

const msg = (id: string, payload: unknown, provenance: unknown = { kind: "model", data: null }): BlockView =>
  ({ id, type: "message", payload, provenance }) as unknown as BlockView

const blob = (id: string, mediaType: string, size: number): BlockView =>
  ({ id, type: "blob", payload: { blob: `sha256:${"b".repeat(64)}`, mediaType, size }, provenance: { kind: "process", data: null } }) as unknown as BlockView

const pageOf = (record: readonly BlockView[], referenced: Readonly<{ [id: string]: BlockView }> = {}): RecordPage =>
  ({ head: "main", status: "resting", queued: 0, record, referenced }) as unknown as RecordPage

test("§12.4 landing is evidence — minted files stand as artifact chips, EVERY media type alike, never a running frame", () => {
  const call = msg("id-call", { role: "tool_call", tool: "write_file", input: { file: "page.html" } })
  const result = msg(
    "id-result",
    { role: "tool_result", call: "id-call", status: "ok", files: { "page.html": "id-html", "app.js": "id-js" } },
    { kind: "machine", data: { op: "result" } },
  )
  const items = buildFeed(pageOf([call, result], { "id-html": blob("id-html", "text/html", 100), "id-js": blob("id-js", "text/javascript", 50) }))
  const artifacts = items.filter((item) => item.kind === "artifacts")
  assert.equal(artifacts.length, 1)
  const views = artifacts[0]!.kind === "artifacts" ? artifacts[0]!.views : []
  // html and js land identically: chips with the path as the name —
  // the html specialness died with frames-in-history
  assert.deepEqual(
    views.map((view) => (view.kind === "media" ? `${view.name}:${view.mediaType}` : view.kind)).sort(),
    ["app.js:text/javascript", "page.html:text/html"],
  )
  assert.ok(items.every((item) => item.kind !== "screen")) // nothing runs in history
})

test("§12.4 a tree-framed result stands as ONE site chip — one address, the frame door decides its road", () => {
  const manifest = msg("id-tree", { role: "assistant", parts: [{ kind: "json", value: { "index.html": 1, "app.js": 2 } }, { kind: "block", block: "x" }, { kind: "block", block: "y" }] })
  const result = msg("id-result", { role: "tool_result", call: "id-call", status: "ok", tree: "id-tree" }, { kind: "machine", data: { op: "result" } })
  const items = buildFeed(pageOf([result], { "id-tree": manifest }))
  const artifacts = items.find((item) => item.kind === "artifacts")
  assert.ok(artifacts !== undefined && artifacts.kind === "artifacts")
  assert.deepEqual(artifacts.views, [{ kind: "tree", block: "id-tree", name: "site", files: 2 }])
})

test("§12.4 showing is naming — a screen/<name> store records the presentation; a clear records the takedown; other keys stay silent", () => {
  const shown = msg("id-shown", { role: "tool_result", call: "c1", status: "ok", store: { key: "screen/dashboard", block: "id-html" } }, { kind: "machine", data: { op: "result" } })
  const other = msg("id-other", { role: "tool_result", call: "c2", status: "ok", store: { key: "notes/plan", block: "id-html" } }, { kind: "machine", data: { op: "result" } })
  const cleared = msg("id-cleared", { role: "tool_result", call: "c3", status: "ok", store: { key: "screen/dashboard", block: null } }, { kind: "machine", data: { op: "result" } })
  const items = buildFeed(pageOf([shown, other, cleared]))
  const screens = items.filter((item) => item.kind === "screen")
  assert.equal(screens.length, 1)
  assert.deepEqual(screens[0], { kind: "screen", id: "id-shown·screen", name: "dashboard", block: "id-html" })
  const takedown = items.find((item) => item.kind === "card" && item.title === "screen dashboard")
  assert.ok(takedown !== undefined && takedown.kind === "card" && takedown.body.includes("taken down"))
})
