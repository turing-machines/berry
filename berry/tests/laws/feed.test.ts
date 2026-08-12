import { test } from "node:test"
import assert from "node:assert/strict"
import { buildFeed, faceHistoryOf, groupRuns, isAssistantBubble } from "../../app/src/feed.ts"
import type { BlockView, RecordPage } from "../../server/wire.ts"

/** §12.4 on the glass: landing is evidence, showing is naming. The
 * fold is pure — the record in, the rows out — so the law witnesses
 * here without a browser. */

const msg = (id: string, payload: unknown, provenance: unknown = { kind: "model", data: null }): BlockView =>
  ({ id, type: "message", payload, provenance }) as unknown as BlockView

const blob = (id: string, mediaType: string, size: number): BlockView =>
  ({ id, type: "blob", payload: { blob: `sha256:${"b".repeat(64)}`, mediaType, size }, provenance: { kind: "process", data: null } }) as unknown as BlockView

const pageOf = (record: readonly BlockView[], referenced: Readonly<{ [id: string]: BlockView }> = {}, queue: readonly BlockView[] = []): RecordPage =>
  ({ head: "main", status: "resting", record, queue, referenced }) as unknown as RecordPage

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

test("§12.1 a fenced component spec lifts into a card at its message's place — state folds from the acts landed for the block", () => {
  const spec = '```card\n{"card": "choice", "ask": "Deploy?", "options": ["yes", "no"]}\n```'
  const message = msg("id-a", { role: "assistant", parts: [{ kind: "text", text: `Ready.\n\n${spec}` }] })
  const act = msg("id-act", { role: "user", parts: [{ kind: "json", value: { screen: "id-a", event: { choice: "yes" } } }] }, { kind: "machine", data: null })
  const items = buildFeed(pageOf([message, act]))
  const bubble = items.find((item) => item.kind === "bubble" && item.side === "assistant")
  assert.ok(bubble !== undefined && bubble.kind === "bubble")
  assert.equal(bubble.parts.length, 2)
  assert.deepEqual(bubble.parts[0], { kind: "words", text: "Ready." }) // the words stand first, as written
  const lifted = bubble.parts[1]
  assert.ok(lifted !== undefined && lifted.kind === "card") // the card stands at its fence's place
  assert.equal(lifted.face.block, "id-a") // identity is the message's block — the act road
  assert.deepEqual(lifted.face.answers, { choice: "yes" }) // §12.1: state is a fold of the acts
  // the act itself still stands as evidence at its place
  assert.ok(items.some((item) => item.kind === "card" && item.title === "screen act"))
})

test("§12.1 an unreadable spec stays the code it shows — the words untouched, no card, nothing wedged", () => {
  const text = "Look:\n```card\n{broken\n```"
  const items = buildFeed(pageOf([msg("id-a", { role: "assistant", parts: [{ kind: "text", text }] })]))
  const bubble = items.find((item) => item.kind === "bubble")
  assert.ok(bubble !== undefined && bubble.kind === "bubble")
  assert.deepEqual(bubble.parts, [{ kind: "words", text }])
})

test("§7.4 the served queue folds to pending rows at the tail — the machine's own truth of what is accepted and not yet landed", () => {
  // a glass once kept an optimistic pending mirror: it lost the user's
  // words on reload and spun forever on a count after a cancel
  const landed = msg("id-old", { role: "assistant", parts: [{ kind: "text", text: "answered" }] })
  const queued = msg("id-q", { role: "user", parts: [{ kind: "text", text: "not yet landed" }, { kind: "block", block: "id-pic" }] }, { kind: "user", data: null })
  const items = buildFeed(pageOf([landed], { "id-pic": blob("id-pic", "image/png", 9) }, [queued]))
  const tail = items[items.length - 1]
  assert.ok(tail !== undefined && tail.kind === "bubble" && tail.side === "user")
  assert.equal(tail.pending, true) // pending by the machine's word, not a glass echo
  assert.deepEqual(tail.parts, [{ kind: "words", text: "not yet landed" }])
  assert.ok(tail.attachments !== undefined && tail.attachments[0]?.kind === "media") // the queued send renders whole
  // an empty queue leaves no pending rows — a §7.7 flush takes them down
  assert.ok(buildFeed(pageOf([landed])).every((item) => item.kind !== "bubble" || item.pending === undefined))
})

test("the turn-break predicate names adjacent assistant documents — the record keeps turns distinct and the surface parts them", () => {
  // two consecutive assistant answers once read as ONE canvas: flat
  // prose carries no bubble edge, and nothing marked where one answer
  // ended and the next began
  const runs = groupRuns(
    buildFeed(
      pageOf([
        msg("id-1", { role: "assistant", parts: [{ kind: "text", text: "first answer" }] }),
        msg("id-2", { role: "assistant", parts: [{ kind: "text", text: "second answer" }] }),
      ]),
    ),
  )
  assert.equal(runs.length, 2) // two turns, never merged
  assert.ok(isAssistantBubble(runs[0]) && isAssistantBubble(runs[1]))
  assert.ok(!isAssistantBubble(undefined)) // the first turn takes no rule
  // a user reply is its own edge — the rule never parts different speakers
  const user = groupRuns(buildFeed(pageOf([msg("id-u", { role: "user", parts: [{ kind: "text", text: "hi" }] }, { kind: "user", data: null })])))
  assert.ok(!isAssistantBubble(user[0]))
})

test("§12.4 a name's face history derives from the record's presentation facts — oldest first, takedown marked, other keys silent", () => {
  const prov = { kind: "machine", data: { op: "result" } }
  const record = [
    msg("id-1", { role: "tool_result", call: "c1", status: "ok", store: { key: "screen/dash", block: "id-a" } }, prov),
    msg("id-2", { role: "tool_result", call: "c2", status: "ok", store: { key: "notes/plan", block: "id-x" } }, prov),
    msg("id-3", { role: "tool_result", call: "c3", status: "fault", store: { key: "screen/dash", block: "id-broken" } }, prov),
    msg("id-4", { role: "tool_result", call: "c4", status: "ok", store: { key: "screen/dash", block: "id-b" } }, prov),
    msg("id-5", { role: "tool_result", call: "c5", status: "ok", store: { key: "screen/dash", block: null } }, prov),
  ]
  assert.deepEqual(faceHistoryOf(pageOf(record), "screen/dash"), [
    { block: "id-a", at: "id-1" },
    { block: "id-b", at: "id-4" },
    { block: null, at: "id-5" },
  ])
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
