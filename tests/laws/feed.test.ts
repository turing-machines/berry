import { test } from "node:test"
import assert from "node:assert/strict"
import { buildFeed, faceHistoryOf, groupRuns, transientVerdict } from "../../clients/glass/src/feed.ts"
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

test("§13.3 THE ONE FOOTPRINT is visible: a door-provenance sys_run pair stands as the head chip exactly like a model's — only the machine's own plumbing stays out", () => {
  // Witnessed live: the call button's run wore adapter provenance and
  // vanished with the seed pairs — a finished call left an empty feed.
  const doorCall = msg("id-door-call", { role: "tool_call", tool: "sys_run", input: { value: "line/voice", input: "" } }, { kind: "adapter", data: { via: "http" } })
  const doorAck = msg("id-door-ack", { role: "tool_result", call: "id-door-call", status: "ok", head: "run/line-1" }, { kind: "adapter", data: { via: "http" } })
  const seedCall = msg("id-seed-call", { role: "tool_call", tool: "sys_store", input: { key: "k" } }, { kind: "machine", data: { op: "seed" } })
  const seedAck = msg("id-seed-ack", { role: "tool_result", call: "id-seed-call", status: "ok", store: { key: "k" } }, { kind: "machine", data: { op: "seed" } })
  const items = buildFeed(pageOf([seedCall, seedAck, doorCall, doorAck]))
  assert.deepEqual(
    items.flatMap((item) => (item.kind === "head" ? [item.head] : [])),
    ["run/line-1"],
    "the call button's line stands in its spawner's own history",
  )
  assert.ok(!items.some((item) => item.kind === "card"), "the machine's own pairs stay out")
})

test("§6.7 closure evidence stands as the closed head's own chip — a raw user card once dressed every returned worker as an anonymous message", () => {
  const lastWord = msg("id-word", { role: "assistant", parts: [{ kind: "text", text: "the standing report" }] })
  const evidence = msg("id-evidence", {
    role: "user",
    parts: [
      { kind: "json", value: { closed: "run/worker-1" } },
      { kind: "block", block: "id-word" },
    ],
  })
  const items = buildFeed(pageOf([], { "id-word": lastWord }, [evidence]))
  assert.deepEqual(
    items.flatMap((item) => (item.kind === "head" ? [item.head] : [])),
    ["run/worker-1"],
    "the worker's return is the head's own row — its report one tap inside",
  )
})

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
  assert.ok(items.every((item) => item.kind !== "surface")) // nothing runs in history
})

test("§12.4 consecutive evidence coalesces — a batch of pins reads as ONE gallery, the step cards above it, a bubble breaking the run", () => {
  const record: BlockView[] = []
  for (const n of [1, 2, 3]) {
    record.push(msg(`call-${n}`, { role: "tool_call", tool: "pin_file", input: { file: `f0${n}.png` } }))
    record.push(msg(`res-${n}`, { role: "tool_result", call: `call-${n}`, status: "ok", files: { [`f0${n}.png`]: `img-${n}` } }, { kind: "machine", data: { op: "result" } }))
  }
  record.push(msg("words", { role: "assistant", parts: [{ kind: "text", text: "three frames" }] }))
  record.push(msg("call-4", { role: "tool_call", tool: "pin_file", input: { file: "f04.png" } }))
  record.push(msg("res-4", { role: "tool_result", call: "call-4", status: "ok", files: { "f04.png": "img-4" } }, { kind: "machine", data: { op: "result" } }))
  const referenced = Object.fromEntries([1, 2, 3, 4].map((n) => [`img-${n}`, blob(`img-${n}`, "image/png", 10)]))
  const items = buildFeed(pageOf(record, referenced))
  const galleries = items.filter((item) => item.kind === "artifacts")
  assert.equal(galleries.length, 2) // the run of three folds; the words break it; the fourth stands alone
  assert.equal(galleries[0]!.kind === "artifacts" ? galleries[0]!.views.length : 0, 3)
  assert.equal(galleries[1]!.kind === "artifacts" ? galleries[1]!.views.length : 0, 1)
  // the step cards keep their order ABOVE the folded gallery
  const firstGallery = items.findIndex((item) => item.kind === "artifacts")
  assert.ok(items.slice(0, firstGallery).filter((item) => item.kind === "card").length >= 3)
})

test("§12.4 a tree-framed result stands as ONE site chip — one address, the frame door decides its road", () => {
  const manifest = msg("id-tree", { role: "assistant", parts: [{ kind: "json", value: { "index.html": 1, "app.js": 2 } }, { kind: "block", block: "x" }, { kind: "block", block: "y" }] })
  const result = msg("id-result", { role: "tool_result", call: "id-call", status: "ok", tree: "id-tree" }, { kind: "machine", data: { op: "result" } })
  const items = buildFeed(pageOf([result], { "id-tree": manifest }))
  const artifacts = items.find((item) => item.kind === "artifacts")
  assert.ok(artifacts !== undefined && artifacts.kind === "artifacts")
  assert.deepEqual(artifacts.views, [{ kind: "tree", block: "id-tree", name: "site", files: 2 }])
})

test("an operation error keeps the tool card healthy and presents the entity refusal as information", () => {
  const call = msg("id-call", { role: "tool_call", tool: "mcp_client", input: { tool: "browser_navigate" } })
  const result = msg(
    "id-result",
    {
      role: "tool_result",
      call: "id-call",
      status: "ok",
      operation: { status: "error", code: "mcp_tool_error", message: "browser is not installed" },
      exit: { code: 1, signal: null },
    },
    { kind: "machine", data: { op: "result" } },
  )
  const card = buildFeed(pageOf([call, result])).find((item) => item.kind === "card")
  assert.ok(card !== undefined && card.kind === "card")
  assert.equal(card.tone, "info")
  assert.match(card.preview, /mcp_tool_error.*browser is not installed/)
})

test("§12.1 a fenced component spec lifts into a card at its message's place — state folds from the acts landed for the block", () => {
  const spec = '```card\n{"card": "choice", "ask": "Deploy?", "options": ["yes", "no"]}\n```'
  const message = msg("id-a", { role: "assistant", parts: [{ kind: "text", text: `Ready.\n\n${spec}` }] })
  const act = msg("id-act", { role: "user", parts: [{ kind: "json", value: { page: "id-a", event: { choice: "yes" } } }] }, { kind: "machine", data: null })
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
  assert.ok(items.some((item) => item.kind === "card" && item.title === "page act"))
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

test("adjacent assistant documents stay two bubbles — the record keeps them distinct and no reading merges or filters them", () => {
  // the scene-break dots died with the chat filter that bred them: the
  // filter erased the acts between two fragments of one working turn,
  // and the dots claimed a pause where the machine had acted — now the
  // acts stand at their place as a named trace row, so the fragments
  // never become false neighbours in the first place
  const runs = groupRuns(
    buildFeed(
      pageOf([
        msg("id-1", { role: "assistant", parts: [{ kind: "text", text: "first answer" }] }),
        msg("id-2", { role: "assistant", parts: [{ kind: "text", text: "second answer" }] }),
      ]),
    ),
  )
  assert.equal(runs.length, 2)
  assert.ok(runs.every((run) => run.kind === "bubble" && run.side === "assistant"))
})

test("§12.4 a name's face history derives from the record's presentation facts — oldest first, takedown marked, other keys silent", () => {
  const prov = { kind: "machine", data: { op: "result" } }
  const record = [
    msg("id-1", { role: "tool_result", call: "c1", status: "ok", store: { key: "surface/dash", block: "id-a" } }, prov),
    msg("id-2", { role: "tool_result", call: "c2", status: "ok", store: { key: "notes/plan", block: "id-x" } }, prov),
    msg("id-3", { role: "tool_result", call: "c3", status: "fault", store: { key: "surface/dash", block: "id-broken" } }, prov),
    msg("id-4", { role: "tool_result", call: "c4", status: "ok", store: { key: "surface/dash", block: "id-b" } }, prov),
    msg("id-5", { role: "tool_result", call: "c5", status: "ok", store: { key: "surface/dash", block: null } }, prov),
  ]
  assert.deepEqual(faceHistoryOf(pageOf(record), "surface/dash"), [
    { block: "id-a", at: "id-1" },
    { block: "id-b", at: "id-4" },
    { block: null, at: "id-5" },
  ])
})

test("§12.4 showing is naming — a surface/<name> store records the presentation; a clear records the takedown; other keys stay silent", () => {
  const shown = msg("id-shown", { role: "tool_result", call: "c1", status: "ok", store: { key: "surface/dashboard", block: "id-html" } }, { kind: "machine", data: { op: "result" } })
  const other = msg("id-other", { role: "tool_result", call: "c2", status: "ok", store: { key: "notes/plan", block: "id-html" } }, { kind: "machine", data: { op: "result" } })
  const cleared = msg("id-cleared", { role: "tool_result", call: "c3", status: "ok", store: { key: "surface/dashboard", block: null } }, { kind: "machine", data: { op: "result" } })
  const items = buildFeed(pageOf([shown, other, cleared]))
  const surfaces = items.filter((item) => item.kind === "surface")
  assert.equal(surfaces.length, 1)
  assert.deepEqual(surfaces[0], { kind: "surface", id: "id-shown·surface", name: "dashboard", block: "id-html" })
  const takedown = items.find((item) => item.kind === "card" && item.title === "surface dashboard")
  assert.ok(takedown !== undefined && takedown.kind === "card" && takedown.body.includes("taken down"))
})

test("\u00a710.6 THE PAGE IS THE PROOF: the transient dies on a moved tip whichever notice arrived first; an unmoved tip keeps or restores, never wipes", () => {
  // Witnessed live: a daemon's stdout queue notice re-read the record
  // inside the commit\u2192settled window \u2014 the landed words stood twice
  // beside their own stream until the settled notice caught up.
  const raced = transientVerdict({ previousTip: "tip-1", tip: "tip-2", awaitedSettlement: false, registerText: undefined })
  assert.deepEqual(raced, { kind: "clear" }, "a moved tip IS the settlement acknowledged \u2014 no duplicate window")
  const settled = transientVerdict({ previousTip: "tip-1", tip: "tip-2", awaitedSettlement: true, registerText: "next words" })
  assert.deepEqual(settled, { kind: "clear" }, "the announced settlement clears through the same one law")
  const idle = transientVerdict({ previousTip: "tip-2", tip: "tip-2", awaitedSettlement: false, registerText: "streaming words" })
  assert.deepEqual(idle, { kind: "restore", text: "streaming words" }, "an unmoved tip re-syncs from the register")
  const lateNotice = transientVerdict({ previousTip: "tip-2", tip: "tip-2", awaitedSettlement: true, registerText: "fresh deltas" })
  assert.deepEqual(lateNotice, { kind: "keep" }, "a late settled notice for a tip already held never wipes the next pass's stream")
  const firstRead = transientVerdict({ previousTip: undefined, tip: "tip-1", awaitedSettlement: false, registerText: "mid-stream words" })
  assert.deepEqual(firstRead, { kind: "restore", text: "mid-stream words" }, "a reload mid-stream restores the register's text")
})

test("§7.5 an inter-head delivery HIDES and leaves the typographer's scene break — never doubled, never at an edge", () => {
  const sent = msg("id-sent", { role: "assistant", parts: [{ kind: "text", text: "Please open YouTube in a browser." }] })
  const envelope = msg("id-envelope", { role: "user", parts: [{ kind: "block", block: "id-sent" }] }, { kind: "machine", data: { op: "send", from: "run/line-1" } })
  const delivery = msg("id-delivery", { role: "user", parts: [{ kind: "block", block: "id-envelope" }] }, { kind: "machine", data: { op: "delivery" } })
  const before = msg("id-before", { role: "assistant", parts: [{ kind: "text", text: "sending it now" }] })
  const after = msg("id-after", { role: "assistant", parts: [{ kind: "text", text: "here is what they said" }] })
  const referenced = { "id-envelope": envelope, "id-sent": sent }
  // between two bubbles: the break stands — two same-voice breaths never merge
  const between = buildFeed(pageOf([before, delivery, after], referenced))
  assert.deepEqual(between.map((item) => item.kind), ["bubble", "break", "bubble"], "the delivery is plumbing; the boundary is typography")
  // at an edge: nothing to separate — no break
  const leading = buildFeed(pageOf([delivery, after], referenced))
  assert.deepEqual(leading.map((item) => item.kind), ["bubble"], "a break never opens the scene")
  const trailing = buildFeed(pageOf([before, delivery], referenced))
  assert.deepEqual(trailing.map((item) => item.kind), ["bubble"], "a break never closes the scene")
  // doubled deliveries collapse to one break
  const doubled = buildFeed(pageOf([before, delivery, delivery, after], referenced))
  assert.deepEqual(doubled.map((item) => item.kind), ["bubble", "break", "bubble"], "adjacent breaks collapse — one boundary, one mark")
})