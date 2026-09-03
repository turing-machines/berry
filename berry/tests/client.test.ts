import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import type { TracePage, WireBlock, WireBody, WireCall, WireJson, WireOutputItem } from "../server/wire.ts"
import { RefreshPump } from "../clients/app/src/notifications.ts"
import { buildFeed, collapsedFeed, foldWork, type FeedItem } from "../clients/app/src/feed.ts"
import { activityLabel, activityOf, transientOf } from "../clients/app/src/activity.ts"
import { closeTab, DEFAULT_UI_STATE, foldDock, openTab, readUiState, retireViews, stepTab, unfoldDock, writeUiState } from "../clients/app/src/ui-state.ts"
import { piecesOf, spell } from "../clients/app/src/address.ts"
import { MemorySelection } from "../clients/app/src/memory-entry.ts"
import { GlassRoute, isCanonicalAddress } from "../clients/app/src/route.ts"
import { entriesOf, nameHalves } from "../clients/app/src/entry.ts"
import { atTailOf, followsAfter, TAIL_SLACK } from "../clients/app/src/tail-follow.ts"
import { presentedBindings, resultBindings } from "../clients/app/src/bindings.ts"

/**
 * The client's pure folds, pinned from outside the client: the pump —
 * the top mode's one law (a wake during a read re-runs it, so the live
 * table can never miss a write) — and the feed's context boundaries
 * (the OS/360 console's job name, drawn at the boundary).
 */

const settle = (): Promise<void> => new Promise((wake) => setTimeout(wake, 0))
const toolCall = (tool: string, args: WireJson): WireCall => ({ kind: "call", tool, args })
const outputBody = (...items: readonly WireOutputItem[]): WireBody => ({ kind: "output", status: "completed", items })
const incomplete = (...items: readonly WireOutputItem[]): WireBody => ({ kind: "output", status: "incomplete", items })

test("the state panel names resolver-relative aliases only when they are distinct capabilities", () => {
  assert.deepEqual(presentedBindings({
    "computer.md": "computer",
    "./computer.md": "computer",
    "./relative-only": "relative",
    first: "shared",
    second: "shared",
  }), [
    ["computer.md", "computer"],
    ["./relative-only", "relative"],
    ["first", "shared"],
    ["second", "shared"],
  ])
})

test("result attachment bindings are one exact ordered suffix", () => {
  assert.deepEqual(resultBindings([
    { kind: "json", value: { ok: true } },
    { kind: "json", value: { kind: "files", bindings: ["a.png", "b.png"] } },
    { kind: "block", block: "a" },
    { kind: "block", block: "b" },
  ]), [
    { name: "a.png", block: "a" },
    { name: "b.png", block: "b" },
  ])
  assert.deepEqual(resultBindings([
    { kind: "json", value: { bindings: ["a.png"] } },
    { kind: "block", block: "a" },
    { kind: "text", text: "not part of the relation" },
  ]), [])
  assert.deepEqual(resultBindings([
    { kind: "json", value: { bindings: ["same", "same"] } },
    { kind: "block", block: "a" },
    { kind: "block", block: "b" },
  ]), [])
})

test("attachment entries are one typed projection of Payload and Tree blocks", () => {
  const payload: WireBlock = {
    id: "payload",
    parents: [],
    provenance: "world",
    body: { kind: "bytes", mediaType: "text/plain", size: 12, chunks: [] },
  }
  const tree: WireBlock = {
    id: "tree",
    parents: ["payload"],
    provenance: "world",
    body: { kind: "data", content: [{ kind: "json", value: { tree: ["note.txt"] } }, { kind: "block", block: "payload" }] },
  }
  const entries = entriesOf(
    [{ block: "payload", name: "note.txt" }, { block: "tree", name: "workspace" }],
    new Map([[payload.id, payload], [tree.id, tree]]),
    { payload: (block) => `/blob/${block}`, bundle: (root) => `/bundle/${root}` },
  )
  assert.deepEqual(entries, [
    { block: "payload", kind: "document", mediaType: "text/plain", size: 12, name: "note.txt", meta: "12 B · text/plain", uri: "/blob/payload", download: "/blob/payload" },
    { block: "tree", kind: "tree", name: "workspace", meta: "1 entry · tree", children: [{ name: "note.txt", block: "payload" }], exportUrl: "/bundle/tree" },
  ])
})

test("read_file payloads use one media-agnostic attachment projection", () => {
  const media = [
    ["image", "frame.png", "image/png"],
    ["video", "clip.mp4", "video/mp4"],
    ["audio", "voice.mp3", "audio/mpeg"],
    ["pdf", "paper.pdf", "application/pdf"],
    ["document", "notes.md", "text/markdown"],
    ["document", "archive.zip", "application/zip"],
  ] as const
  const descriptors = new Map<string, WireBlock>(media.map(([, , mediaType], at) => {
    const id = `payload-${at}`
    return [id, { id, parents: [], provenance: "world", body: { kind: "bytes", mediaType, size: at + 1, chunks: [] } }]
  }))
  const entries = entriesOf(
    media.map(([, name], at) => ({ block: `payload-${at}`, name })),
    descriptors,
    { payload: (block) => `/blob/${block}`, bundle: (root) => `/bundle/${root}` },
  )
  assert.deepEqual(entries.map((entry) => [entry.kind, entry.name, entry.mediaType]), media)

  const attachments = readFileSync(new URL("../clients/app/src/attachments.tsx", import.meta.url), "utf8")
  assert.match(attachments, /lone\.kind === "audio"/)
  assert.match(attachments, /<DomMedia tag="audio" uri=\{lone\.uri\}/)
  assert.match(attachments, /\{metaLabel\(entry\)\}/)
})

test("the chip: one geometry for every document attachment, the file name whole on one line, the directory giving way before the meta", () => {
  // the halves: the directory keeps its slash, a bare name has none
  assert.deepEqual(nameHalves("ps-dashboard/server.js"), { directory: "ps-dashboard/", base: "server.js" })
  assert.deepEqual(nameHalves("a/b/c.txt"), { directory: "a/b/", base: "c.txt" })
  assert.deepEqual(nameHalves("stats.py"), { directory: "", base: "stats.py" })
  const attachments = readFileSync(new URL("../clients/app/src/attachments.tsx", import.meta.url), "utf8")
  // the one box: the constant's width and height, no min, no max
  assert.match(attachments, /chip: \{\n\s+width: CHIP\.width,\n\s+height: CHIP\.height,/)
  assert.doesNotMatch(attachments, /maxWidth: 320|minHeight: 92/)
  // the name never wraps; the directory shrinks and the meta holds
  assert.match(attachments, /<Text style=\{styles\.chipName\} numberOfLines=\{1\}>/)
  assert.match(attachments, /chipPath: \{[^}]*flexShrink: 1/)
  assert.match(attachments, /chipMeta: \{[^}]*flexShrink: 0/)
  // every document road draws the chip: the lone value, the grid, the staged file
  assert.equal((attachments.match(/<ChipBody entry=/g) ?? []).length, 3)
})

test("message prose stays inside the glass column even when a protocol word has no break", () => {
  const rows = readFileSync(new URL("../clients/app/src/rows.tsx", import.meta.url), "utf8")

  assert.match(rows, /overflowWrap: "anywhere"/)
  assert.match(rows, /wordBreak: "break-word"/)
  assert.match(rows, /stackUser: \{ maxWidth: "86%", minWidth: 0/)
  assert.match(rows, /bubbleUserText: \{ maxWidth: "100%", minWidth: 0, flexShrink: 1/)
  assert.match(rows, /assistantText: \{ maxWidth: "100%", minWidth: 0, flexShrink: 1/)
  assert.match(rows, /processText: \{ maxWidth: "100%", minWidth: 0, flexShrink: 1/)
})

test("process provenance projects as a collapsed event card, never as a user bubble: the envelope is title chrome, consecutive events of one process coalesce, and control sequences leave the view", () => {
  const event = (id: string, sequence: number, text: string, bytes = 4): WireBlock => ({
    id,
    parents: [],
    provenance: "process",
    body: {
      kind: "input",
      content: [
        { kind: "json", value: { process: "process:fixture:0", sequence, event: "stdout", bytes } },
        { kind: "text", text },
      ],
    },
  })

  const feed = buildFeed(pageOf([event("e0", 0, "done")]))
  assert.equal(feed.length, 1)
  // a quoted frame draws its text in place, captioned by its source's word and the count the wire bound left behind
  const SOURCE = `sha256:${"c".repeat(64)}`
  const quoted: WireBlock = {
    id: "q0",
    parents: [SOURCE],
    provenance: "process",
    body: {
      kind: "input",
      content: [
        { kind: "json", value: { process: "process:fixture:0", sequence: 0, event: "stdout", bytes: 4096 } },
        { kind: "quote", block: SOURCE, text: "long output", length: 4096 },
      ],
    },
  }
  const quoting = buildFeed(pageOf([quoted]))[0]
  assert.ok(quoting?.kind === "process")
  assert.deepEqual(quoting.segments, [{ kind: "text", text: `long output\n${spell(SOURCE)} · +4085 chars` }])
  const lone = feed[0]
  assert.ok(lone?.kind === "process")
  // the envelope is chrome, never prose; the words alone remain segments
  assert.deepEqual(lone.meta, { process: "process:fixture:0", event: "stdout", bytes: 4 })
  assert.deepEqual(lone.segments, [{ kind: "text", text: "done" }])
  assert.equal(lone.fold, undefined)

  // a repainting TUI: ANSI paint and cursor arithmetic leave the view,
  // and the run of events collapses to ONE card counting them all
  const run = buildFeed(pageOf([
    event("e1", 1, "\u001b[35mframe one\u001b[0m\r", 10),
    event("e2", 2, "\u001b[2K\u001b[1A\u001b[35mframe two\u001b[0m", 20),
    event("e3", 3, "frame three", 30),
  ]))
  assert.equal(run.length, 1)
  const card = run[0]
  assert.ok(card?.kind === "process")
  assert.deepEqual(card.fold, { events: 3, bytes: 60 })
  assert.deepEqual(card.segments, [{ kind: "text", text: "frame three" }])
  assert.equal(card.meta?.event, "stdout")
})

test("the pump is level-triggered — a burst coalesces into one trailing read, and no wake is lost", async () => {
  let reads = 0
  let release: (() => void) | undefined
  const refresh = new RefreshPump(async () => {
    reads += 1
    await new Promise<void>((wake) => {
      release = wake
    })
  })
  refresh.wake() // the first read begins and holds
  await settle()
  assert.equal(reads, 1)
  refresh.wake()
  refresh.wake()
  refresh.wake() // a burst lands while the read is in flight
  release?.() // the read settles — the level re-runs it exactly once
  await settle()
  assert.equal(reads, 2)
  release?.() // the trailing read settles clean: the pump goes quiet
  await settle()
  assert.equal(reads, 2)
  refresh.wake() // a later wake starts fresh
  await settle()
  assert.equal(reads, 3)
})

/** A minimal page around the given trace — the fold reads nothing else. */
const pageOf = (
  trace: readonly WireBlock[],
  queue: readonly string[] = [],
  frames: TracePage["frames"] = [{ state: "current" }],
  busy = false,
  descriptors: TracePage["descriptors"] = [],
): TracePage => ({
  model: "scripted",
  models: [],
  install: false,
  machineId: "line",
  epoch: "epoch",
  status: "open",
  trace,
  queue,
  busy,
  state: { bindings: {}, config: {} },
  frames,
  names: {},
  descriptors,
  views: [],
})

const DECL = `sha256:${"a".repeat(64)}`
const STORED = `sha256:${"b".repeat(64)}`

test("the receipt keeps the chip spinning and the RETURN closes it: a call's receipt names the frame entry and stays pending; the returned child head derives that frame and lands in chronology", () => {
  const top = { id: "call1", parents: [DECL], provenance: "model" as const, body: outputBody({ kind: "text", text: "launching" }, toolCall("call", { system: `#${DECL.slice(7, 19)}`, base: "head", argument: "the task" })) }
  const entry = { id: "f1", parents: [DECL, "call1"], provenance: "processor" as const, body: outputBody({ kind: "json", value: { fork: 0 } }) }
  const receipt = { id: "rc1", parents: ["call1", "f1"], provenance: "processor" as const, body: { kind: "result" as const, call: "call1", content: [{ kind: "json" as const, value: { ok: true } }, { kind: "block" as const, block: "f1" }] } }
  const childEnd = { id: "c2", parents: ["f1"], provenance: "model" as const, body: outputBody({ kind: "text", text: "child done" }) }
  const landed = { id: "ret1", parents: ["rc1", "c2"], provenance: "processor" as const, body: { kind: "result" as const, content: [{ kind: "block" as const, block: "c2" }] } }

  const running = pageOf([top, entry, receipt, childEnd], [], [{ state: "current" }, { frame: "f1", system: DECL, state: "current" }], true)
  const launched = buildFeed(running).find((item) => item.kind === "card" && item.id === "call1#0")
  assert.ok(launched?.kind === "card" && launched.tone === "pending") // the receipt is the launch, never the value

  const done = pageOf([top, entry, receipt, childEnd, landed], [], [{ state: "current" }, { frame: "f1", system: DECL, state: "returned" }])
  const feed = buildFeed(done)
  const chip = feed.find((item) => item.kind === "card" && item.id === "call1#0")
  assert.ok(chip?.kind === "card" && chip.tone === "ok") // the return closed the launch; its own typed edge carries the value
  const arrival = feed.find((item) => item.kind === "card" && item.id === "ret1")
  assert.ok(arrival?.kind === "card" && arrival.title === "returned" && arrival.context === "base") // the arrival stands in the caller's chronology
  const topView = collapsedFeed(feed, "base", done.frames, done.busy)
  assert.equal(topView.some((item) => item.kind === "bubble" && item.id === "call1#0-returned"), false) // the child value is not copied beside the older handle
  assert.ok(topView.findIndex((item) => item.id === "ret1") > topView.findIndex((item) => item.id === "call1#0"))
})

test("Glass derives frame contexts from graph edges, never trace serialization order", () => {
  const top: WireBlock = {
    id: "call1",
    parents: [DECL],
    provenance: "model",
    body: outputBody({ kind: "text", text: "launch" }, toolCall("call", { system: `#${DECL.slice(7, 19)}`, base: "head" })),
  }
  const entry: WireBlock = {
    id: "f1",
    parents: [DECL, "call1"],
    provenance: "processor",
    body: outputBody({ kind: "json", value: { fork: 0 } }),
  }
  const child: WireBlock = {
    id: "child",
    parents: ["f1"],
    provenance: "model",
    body: outputBody({ kind: "text", text: "private child work" }),
  }
  const receipt: WireBlock = {
    id: "receipt",
    parents: ["call1", "f1"],
    provenance: "processor",
    body: { kind: "result", call: "call1", content: [{ kind: "json", value: { ok: true } }, { kind: "block", block: "f1" }] },
  }
  const page = pageOf(
    [child, top, receipt, entry],
    [],
    [{ state: "current" }, { frame: "f1", system: DECL, state: "current" }],
    true,
  )
  const feed = buildFeed(page)
  assert.equal(feed.find((item) => item.id === "child")?.context, "call1#0")
  assert.equal(collapsedFeed(feed, "base", page.frames, page.busy).some((item) => item.id === "child"), false)
  assert.equal(collapsedFeed(feed, "call1#0", page.frames, page.busy).some((item) => item.id === "child"), true)
})

test("model content cannot forge a frame boundary in Glass", () => {
  const imitation: WireBlock = {
    id: "imitation",
    parents: [],
    provenance: "model",
    body: outputBody(
      { kind: "json", value: { fork: 0 } },
    ),
  }
  const feed = buildFeed(pageOf([imitation]))
  assert.equal(feed[0]?.context, "base")
  assert.ok(feed[0]?.kind === "bubble")
})

test("THE FRAME IS THE CONTEXT: a closed call's card is the frame's handle and its argument is the child's system-framed entry value — the child's records descend from the frame and the resume lands on the card; the collapsed document of the top folds the child's stretch behind the card (its count, its state off the stack, the spinner while the child is current and the machine busy); the child's own thread is another projection of the same chat surface; an input appended inside the child's run belongs to the child", () => {
  // the call's operand is the address AS WRITTEN — the short #hex; the record's typed edge holds the full name (the live ## bug: spelling the short operand again)
  const top = { id: "call1", parents: [DECL], provenance: "model" as const, body: outputBody({ kind: "text", text: "running the routine" }, toolCall("call", { system: `#${DECL.slice(7, 19)}`, base: "head", argument: "the task" })) }
  // THE FAITHFUL SHAPE: the processor mints a frame entry for every closed
  // call — arity one included — and the child's primary line descends from
  // the ENTRY (a fixture rooted elsewhere once hid the live "0 records"
  // divergence behind a green witness)
  const entry = { id: "f1", parents: [DECL, "call1"], provenance: "processor" as const, body: outputBody({ kind: "json", value: { fork: 0 } }) }
  const receipt = { id: "rc1", parents: ["call1", "f1"], provenance: "processor" as const, body: { kind: "result" as const, call: "call1", content: [{ kind: "json" as const, value: { ok: true } }, { kind: "block" as const, block: "f1" }] } }
  const childOut = { id: "c1", parents: ["f1"], provenance: "model" as const, body: outputBody({ kind: "text", text: "child at work" }, toolCall("store", { blocks: [{ content: [{ kind: "text", text: "x" }] }] })) }
  const childResult = { id: "r1", parents: ["c1"], provenance: "processor" as const, body: { kind: "result" as const, call: "c1", content: [{ kind: "block" as const, block: STORED }] } }
  const aside = { id: "in1", parents: ["r1"], provenance: "world" as const, body: { kind: "input" as const, content: [{ kind: "text" as const, text: "an aside mid-run" }] } }
  const childEnd = { id: "c2", parents: ["in1"], provenance: "model" as const, body: outputBody({ kind: "text", text: "done" }) }
  const resume = { id: "res", parents: ["rc1", "c2"], provenance: "processor" as const, body: { kind: "result" as const, content: [{ kind: "block" as const, block: "c2" }] } }
  const after = { id: "top2", parents: ["res"], provenance: "model" as const, body: outputBody({ kind: "text", text: "the routine returned" }) }
  // while the child runs: the stack says the child is current, the page is busy
  const running = pageOf([top, entry, receipt, childOut, childResult, aside, childEnd], [], [{ state: "current" }, { frame: "f1", system: DECL, state: "current" }], true)
  const feed = buildFeed(running)
  assert.deepEqual(feed.map((item) => [item.kind, item.context]), [
    ["bubble", "base"],
    ["card", "base"],
    ["bubble", "call1#0"],
    ["bubble", "call1#0"],
    ["card", "call1#0"],
    ["bubble", "call1#0"],
    ["bubble", "call1#0"],
  ]) // the caller's words and call card at the top; the argument projection and everything the child wrote under the child's frame — one context key, `call#at`
  const card = feed[1]
  assert.ok(card?.kind === "card" && card.enter?.key === "call1#0" && card.enter.target === "f1" && card.enter.frame === "f1" && card.tone === "pending")
  const document = collapsedFeed(feed, "base", running.frames, running.busy)
  assert.deepEqual(document.map((item) => item.kind), ["bubble", "chip"]) // the top's thread: the child's stretch folded behind the card's handle
  const handle = document[1]
  assert.ok(handle?.kind === "chip" && handle.enter?.key === "call1#0" && handle.busy === true)
  assert.equal(handle.label, "call #f1 · 4 records · current")
  const child = collapsedFeed(feed, "call1#0", running.frames, running.busy)
  assert.deepEqual(child.map((item) => item.kind), ["bubble", "bubble", "card", "bubble", "bubble"]) // the frame's projection begins with the call argument
  const argument = child[0]
  assert.ok(argument?.kind === "bubble" && argument.side === "user" && argument.seam === "argument")
  assert.deepEqual(argument.segments, [{ kind: "text", text: "the task" }])
  // after the return: the resume lands on the call card, the child is returned, the top speaks again
  const done = pageOf([top, entry, receipt, childOut, childResult, aside, childEnd, resume, after], [], [{ state: "current" }, { frame: "f1", system: DECL, state: "returned" }])
  const later = buildFeed(done)
  const landed = later.find((item) => item.kind === "card" && item.enter !== undefined)
  assert.ok(landed?.kind === "card" && landed.tone === "ok")
  const arrival = later.find((item) => item.id === "res")
  assert.ok(arrival?.kind === "card" && arrival.title === "returned" && arrival.body.endsWith("#c2"))
  const folded = collapsedFeed(later, "base", done.frames, done.busy)
  assert.deepEqual(folded.map((item) => item.kind), ["bubble", "chip", "card", "bubble"])
  assert.equal(folded.some((item) => item.kind === "bubble" && item.id === "call1#0-returned"), false)
  assert.equal((folded[1] as { label: string }).label, "call #f1 · 4 records · returned")
  assert.equal((folded[1] as { busy?: boolean }).busy, undefined)
})

test("a collapsed caller resolves the child head's recorded file link at the chronological return without exposing the child output", () => {
  const report = `sha256:${"d".repeat(64)}`
  const descriptor: WireBlock = {
    id: report,
    parents: [],
    provenance: "process",
    body: { kind: "bytes", mediaType: "text/markdown", size: 72_000, chunks: [] },
  }
  const call: WireBlock = {
    id: "shot-call",
    parents: [DECL],
    provenance: "model",
    body: outputBody(toolCall("call", { system: DECL, base: "head", argument: "write the report" })),
  }
  // the faithful shape: the processor's frame entry is the child's frame
  const shotFrame: WireBlock = {
    id: "shot-frame",
    parents: [DECL, "shot-call"],
    provenance: "processor",
    body: outputBody({ kind: "json", value: { fork: 0 } }),
  }
  const written: WireBlock = {
    id: "report-written",
    parents: ["shot-frame", report],
    provenance: "processor",
    body: {
      kind: "result",
      call: "write-file",
      content: [{ kind: "json", value: { ok: true, bindings: ["ai-agents-market-2026-final.md"] } }, { kind: "block", block: report }],
    },
  }
  const final: WireBlock = {
    id: "shot-final",
    parents: ["report-written", report],
    provenance: "model",
    body: outputBody({ kind: "text", text: "Готово: [ai-agents-market-2026-final.md](ai-agents-market-2026-final.md)" }),
  }
  const receipt: WireBlock = {
    id: "shot-receipt",
    parents: ["shot-call", "shot-frame"],
    provenance: "processor",
    body: {
      kind: "result",
      call: "shot-call",
      content: [{ kind: "json", value: { ok: true } }, { kind: "block", block: "shot-frame" }],
    },
  }
  const returned: WireBlock = {
    id: "shot-return",
    parents: ["shot-receipt", "shot-final"],
    provenance: "processor",
    body: {
      kind: "result",
      content: [{ kind: "json", value: { ok: true } }, { kind: "block", block: "shot-final" }],
    },
  }
  const page = pageOf([call, shotFrame, receipt, written, final, returned], [], [{ state: "current" }, { frame: "shot-frame", system: DECL, state: "returned" }], false, [descriptor])

  const feed = buildFeed(page)
  const folded = collapsedFeed(feed, "base", page.frames, page.busy)

  assert.deepEqual(folded.map((item) => item.kind), ["chip", "card", "attachments"])
  assert.ok(folded[1]?.kind === "card" && folded[1].id === "shot-return" && folded[1].body.endsWith("#shot-final"))
  assert.deepEqual(folded[2], { kind: "attachments", id: "shot-return-attachments", context: "base", refs: [{ block: report, name: "ai-agents-market-2026-final.md" }] })
  assert.equal(folded.some((item) => item.kind === "bubble" && item.id === "shot-call#0-returned"), false)
  const child = collapsedFeed(feed, "shot-call#0", page.frames, page.busy)
  const finalBubble = child.find((item) => item.kind === "bubble" && item.id === "shot-final")
  assert.ok(finalBubble?.kind === "bubble")
  // the words keep the written name as a link; the value draws in the gallery under them
  assert.deepEqual(finalBubble.segments, [
    { kind: "text", text: "Готово: " },
    { kind: "address", address: report, notation: report.slice(7, 19), label: "ai-agents-market-2026-final.md" },
    { kind: "media", block: report, name: "ai-agents-market-2026-final.md" },
  ])
})

test("a visible payload address remains an address until markdown explicitly places media", () => {
  const program = `sha256:${"a".repeat(64)}`
  const descriptor: WireBlock = {
    id: program,
    parents: [],
    provenance: "world",
    body: { kind: "bytes", mediaType: "application/octet-stream", size: 14_000, chunks: [] },
  }
  const output: WireBlock = {
    id: "program-answer",
    parents: [program],
    provenance: "model",
    body: outputBody({ kind: "text", text: `The gateway is at the visible Block address #${"a".repeat(12)}.` }),
  }

  const [item] = buildFeed(pageOf([output], [], [{ state: "current" }], false, [descriptor]))

  assert.ok(item?.kind === "bubble")
  assert.deepEqual(item.segments, [
    { kind: "text", text: "The gateway is at the visible Block address " },
    { kind: "address", address: program, notation: "a".repeat(12) },
    { kind: "text", text: "." },
  ])
})

test("a placement replaces exactly its own characters: the blank lines around a picture stay, so the heading after it is still a heading", () => {
  // Witness (glass 2026-09-02): "built the chart.Trump sentiment## What came out" — the
  // cut around the placement stripped the document's own newlines
  const shot = `sha256:${"e".repeat(64)}`
  const output: WireBlock = {
    id: "answer",
    parents: [shot],
    provenance: "model",
    body: outputBody({ kind: "text", text: `built the chart.\n\n![Trump sentiment](#${"e".repeat(12)})\n\n## What came out\n` }),
  }
  const descriptor: WireBlock = { id: shot, parents: [], provenance: "world", body: { kind: "bytes", mediaType: "image/png", size: 3, chunks: [] } }
  const [item] = buildFeed(pageOf([output], [], [{ state: "current" }], false, [descriptor]))
  assert.ok(item?.kind === "bubble")
  // classic markdown: the picture stands where its reference stood, the blank lines around it kept
  assert.deepEqual(item.segments, [
    { kind: "text", text: "built the chart.\n\n" },
    { kind: "media", block: shot, name: "Trump sentiment" },
    { kind: "text", text: "\n\n## What came out" },
  ])
})

test("a picture stands in place and never repeats below; the gallery mirrors the words' last naming of the rest, with names read as words without the marks around them", () => {
  // Witness (glass 2026-09-02): the chart placed first led the gallery while
  // "files beside: json, py, png" read it third; the names wore backticks
  const data = `sha256:${"a".repeat(64)}`
  const plot = `sha256:${"b".repeat(64)}`
  const chart = `sha256:${"e".repeat(64)}`
  const output: WireBlock = {
    id: "answer",
    parents: [data, plot, chart],
    provenance: "model",
    body: outputBody({ kind: "text", text: `built the chart.\n\n![Trump sentiment](#${"e".repeat(12)})\n\nFiles beside: [\`data.json\`](#${"a".repeat(12)}), [**plot.py**](#${"b".repeat(12)}), [\`chart.png\`](#${"e".repeat(12)}).` }),
  }
  const descriptors: WireBlock[] = [
    { id: data, parents: [], provenance: "world", body: { kind: "bytes", mediaType: "application/json", size: 3, chunks: [] } },
    { id: plot, parents: [], provenance: "world", body: { kind: "bytes", mediaType: "text/x-python", size: 3, chunks: [] } },
    { id: chart, parents: [], provenance: "world", body: { kind: "bytes", mediaType: "image/png", size: 3, chunks: [] } },
  ]
  const [item] = buildFeed(pageOf([output], [], [{ state: "current" }], false, descriptors))
  assert.ok(item?.kind === "bubble")
  assert.deepEqual(item.segments[1], { kind: "media", block: chart, name: "Trump sentiment" })
  const links = item.segments.filter((segment) => segment.kind === "address")
  assert.deepEqual(links.map((segment) => (segment.kind === "address" ? segment.label : undefined)), ["data.json", "plot.py", "chart.png"])
  // the chart drew in place: the gallery under the words holds the files, in the enumeration's order
  const gallery = item.segments.filter((segment, at) => segment.kind === "media" && at > 1)
  assert.deepEqual(gallery, [
    { kind: "media", block: data, name: "data.json" },
    { kind: "media", block: plot, name: "plot.py" },
  ])
})

test("a payload-qualified markdown reference consumes its whole wrapper", () => {
  const shot = `sha256:${"e".repeat(64)}`
  const output: WireBlock = {
    id: "answer",
    parents: [shot],
    provenance: "model",
    body: outputBody({ kind: "text", text: `Before ![YouTube](payload #${"e".repeat(12)}) after` }),
  }
  const descriptor: WireBlock = {
    id: shot,
    parents: [],
    provenance: "world",
    body: { kind: "bytes", mediaType: "image/png", size: 3, chunks: [] },
  }

  const [item] = buildFeed(pageOf([output], [], [{ state: "current" }], false, [descriptor]))

  assert.ok(item?.kind === "bubble")
  assert.deepEqual(item.segments, [
    { kind: "text", text: "Before " },
    { kind: "media", block: shot, name: "YouTube" },
    { kind: "text", text: " after" },
  ])
})

test("explicit media follows one result receipt to its unique carried payload", () => {
  const shot = `sha256:${"7".repeat(64)}`
  const receipt = `sha256:${"b".repeat(64)}`
  const call: WireBlock = {
    id: "shot-call",
    parents: [],
    provenance: "model",
    body: outputBody(toolCall("run", {})),
  }
  const result: WireBlock = {
    id: receipt,
    parents: ["shot-call", shot],
    provenance: "processor",
    body: {
      kind: "result",
      call: "shot-call",
      content: [
        { kind: "json", value: { ok: true } },
        { kind: "block", block: shot },
      ],
    },
  }
  const output: WireBlock = {
    id: "answer",
    parents: [receipt],
    provenance: "model",
    body: outputBody({ kind: "text", text: `Before ![YouTube](payload://#${"b".repeat(12)}) after` }),
  }
  const descriptor: WireBlock = {
    id: shot,
    parents: [],
    provenance: "process",
    body: { kind: "bytes", mediaType: "image/png", size: 29_811, chunks: [] },
  }

  const answer = buildFeed(pageOf([call, result, output], [], [{ state: "current" }], false, [descriptor]))
    .find((item) => item.kind === "bubble" && item.id === "answer")

  assert.ok(answer?.kind === "bubble")
  assert.deepEqual(answer.segments, [
    { kind: "text", text: "Before " },
    { kind: "media", block: shot, name: "YouTube" },
    { kind: "text", text: " after" },
  ])

  const other = `sha256:${"8".repeat(64)}`
  const plural: WireBlock = {
    ...result,
    parents: ["shot-call", shot, other],
    body: {
      kind: "result",
      call: "shot-call",
      content: [
        { kind: "json", value: { ok: true } },
        { kind: "block", block: shot },
        { kind: "block", block: other },
      ],
    },
  }
  const otherDescriptor: WireBlock = {
    ...descriptor,
    id: other,
  }
  const refused = buildFeed(pageOf([call, plural, output], [], [{ state: "current" }], false, [descriptor, otherDescriptor]))
    .find((item) => item.kind === "bubble" && item.id === "answer")

  assert.ok(refused?.kind === "bubble")
  assert.equal(refused.segments.some((segment) => segment.kind === "media"), false)
})

test("declared result attachments render immediately, coalesce across call cards, and never infer undeclared edges", () => {
  const first = `sha256:${"1".repeat(64)}`
  const second = `sha256:${"2".repeat(64)}`
  const descriptor = (id: string): WireBlock => ({
    id,
    parents: [],
    provenance: "world",
    body: { kind: "bytes", mediaType: "image/png", size: 3, chunks: [] },
  })
  const call = (id: string, path: string): WireBlock => ({
    id,
    parents: [],
    provenance: "model",
    body: outputBody(toolCall("read_file", { path })),
  })
  const result = (id: string, callId: string, path: string, block: string): WireBlock => ({
    id,
    parents: [callId, block],
    provenance: "processor",
    body: {
      kind: "result",
      call: callId,
      content: [
        { kind: "json", value: { ok: true, bindings: [path] } },
        { kind: "block", block },
      ],
    },
  })
  const trace = [
    call("call-a", "a.png"),
    result("result-a", "call-a", "a.png", first),
    call("call-b", "b.png"),
    result("result-b", "call-b", "b.png", second),
  ]
  const feed = buildFeed(pageOf(trace, [], [{ state: "current" }], false, [descriptor(first), descriptor(second)]))

  assert.deepEqual(feed.map((item) => item.kind), ["card", "card", "attachments"])
  const evidence = feed.find((item) => item.kind === "attachments")
  assert.ok(evidence?.kind === "attachments")
  assert.deepEqual(evidence.refs, [{ block: first, name: "a.png" }, { block: second, name: "b.png" }])

  const undeclared = { ...trace[1] as WireBlock, body: { kind: "result" as const, call: "call-a", content: [{ kind: "json" as const, value: { ok: true } }, { kind: "block" as const, block: first }] } }
  assert.equal(buildFeed(pageOf([trace[0] as WireBlock, undeclared], [], [{ state: "current" }], false, [descriptor(first)])).some((item) => item.kind === "attachments"), false)
})

test("a standard Markdown file link resolves through its recorded result binding and owns the default gallery", () => {
  const report = `sha256:${"3".repeat(64)}`
  const call: WireBlock = {
    id: "read-call",
    parents: [],
    provenance: "model",
    body: outputBody(toolCall("read_file", { path: "youtube.png" })),
  }
  const result: WireBlock = {
    id: "read-result",
    parents: ["read-call", report],
    provenance: "processor",
    body: {
      kind: "result",
      call: "read-call",
      content: [{ kind: "json", value: { ok: true, bindings: ["report.md"] } }, { kind: "block", block: report }],
    },
  }
  const answer: WireBlock = {
    id: "read-answer",
    parents: ["read-result", report],
    provenance: "model",
    body: outputBody({ kind: "text", text: "Report: [AI agents](report.md)" }),
  }
  const descriptor: WireBlock = { id: report, parents: [], provenance: "world", body: { kind: "bytes", mediaType: "text/markdown", size: 72_000, chunks: [] } }
  const page = pageOf([call, result, answer], [], [{ state: "current" }], false, [descriptor])
  const feed = buildFeed(page)
  const bubble = feed.find((item) => item.kind === "bubble" && item.id === "read-answer")

  assert.equal(feed.some((item) => item.kind === "attachments"), false)
  assert.ok(bubble?.kind === "bubble")
  assert.deepEqual(bubble.segments, [
    { kind: "text", text: "Report: " },
    { kind: "address", address: report, notation: report.slice(7, 19), label: "AI agents" },
    { kind: "media", block: report, name: "AI agents" },
  ])
})

test("Markdown image syntax cannot disguise a non-image payload as inline media", () => {
  const report = `sha256:${"4".repeat(64)}`
  const output: WireBlock = {
    id: "report-answer",
    parents: [report],
    provenance: "model",
    body: outputBody({ kind: "text", text: "![Report](report.md)" }),
  }
  const descriptor: WireBlock = { id: report, parents: [], provenance: "world", body: { kind: "bytes", mediaType: "text/markdown", size: 10, chunks: [] } }
  const page = pageOf([output], [], [{ state: "current" }], false, [descriptor])
  const named = { ...page, state: { ...page.state, bindings: { "report.md": report } } }

  const [item] = buildFeed(named)
  assert.ok(item?.kind === "bubble")
  assert.deepEqual(item.segments, [{ kind: "text", text: "![Report](report.md)" }])
})

test("a recorded filename renders only through its exact typed payload edge", () => {
  const shot = `sha256:${"f".repeat(64)}`
  const output: WireBlock = {
    id: "named-answer",
    parents: [shot],
    provenance: "model",
    body: outputBody({ kind: "text", text: "Before ![YouTube](youtube.png) after" }),
  }
  const descriptor: WireBlock = {
    id: shot,
    parents: [],
    provenance: "world",
    body: { kind: "bytes", mediaType: "image/png", size: 3, chunks: [] },
  }
  const page = pageOf([output], [], [{ state: "current" }], false, [descriptor])
  const namedPage = { ...page, state: { ...page.state, bindings: { "youtube.png": shot, "./youtube.png": shot } } }

  const [item] = buildFeed(namedPage)

  assert.ok(item?.kind === "bubble")
  assert.deepEqual(item.segments, [
    { kind: "text", text: "Before " },
    { kind: "media", block: shot, name: "YouTube" },
    { kind: "text", text: " after" },
  ])

  const untyped = pageOf([{ ...output, parents: [] }], [], [{ state: "current" }], false, [descriptor])
  const namedUntyped = { ...untyped, state: { ...untyped.state, bindings: { "youtube.png": shot, "./youtube.png": shot } } }
  const [plain] = buildFeed(namedUntyped)
  assert.ok(plain?.kind === "bubble")
  assert.deepEqual(plain.segments, [{ kind: "text", text: "Before ![YouTube](youtube.png) after" }])
})

test("fork slots keep distinct arguments and fold each recorded branch behind only its own handle", () => {
  const system = `sha256:${"c".repeat(64)}`
  const request: WireBlock = {
    id: "fork-request",
    parents: [system],
    provenance: "model",
    body: outputBody(
      toolCall("call", { system, base: "head", argument: "first brief" }),
      toolCall("call", { system, base: "head", argument: "second brief" }),
    ),
  }
  const frame = (id: string, at: number): WireBlock => ({
    id,
    parents: [system, "fork-request"],
    provenance: "processor",
    body: outputBody({ kind: "json", value: { fork: at } }),
  })
  const child = (id: string, frameId: string, text: string): WireBlock => ({
    id,
    parents: [frameId],
    provenance: "model",
    body: outputBody({ kind: "text", text }),
  })
  const result = (id: string, at: number, value: string): WireBlock => ({
    id,
    parents: ["fork-request", value],
    provenance: "processor",
    body: { kind: "result", call: "fork-request", at, content: [{ kind: "json", value: { ok: true } }, { kind: "block", block: value }] },
  })
  const firstFrame = frame("frame-0", 0)
  const secondFrame = frame("frame-1", 1)
  const firstAnswer = child("answer-0", "frame-0", "first answer")
  const secondAnswer = child("answer-1", "frame-1", "second answer")
  const trace = [
    request,
    firstFrame,
    firstAnswer,
    secondFrame,
    secondAnswer,
    result("result-0", 0, "answer-0"),
    result("result-1", 1, "answer-1"),
  ]
  const page = pageOf(trace, [], [{ state: "current" }, { frame: "frame-0", system, state: "returned" }, { frame: "frame-1", system, state: "returned" }])
  const feed = buildFeed(page)
  const handles = feed.filter((held) => held.kind === "card" && held.enter !== undefined)
  assert.equal(handles.length, 2)
  assert.deepEqual(handles.map((held) => held.kind === "card" ? held.enter : undefined), [
    { key: "fork-request#0", target: "frame-0", frame: "frame-0" },
    { key: "fork-request#1", target: "frame-1", frame: "frame-1" },
  ])
  const first = collapsedFeed(feed, "fork-request#0", page.frames, false)
  const second = collapsedFeed(feed, "fork-request#1", page.frames, false)
  assert.deepEqual(first.filter((held) => held.kind === "bubble").map((held) => held.kind === "bubble" ? held.segments : []), [
    [{ kind: "text", text: "first brief" }],
    [{ kind: "text", text: "first answer" }],
  ])
  assert.deepEqual(second.filter((held) => held.kind === "bubble").map((held) => held.kind === "bubble" ? held.segments : []), [
    [{ kind: "text", text: "second brief" }],
    [{ kind: "text", text: "second answer" }],
  ])

  const live = pageOf(
    [request, firstFrame, firstAnswer, secondFrame],
    [],
    [{ state: "current" }, { frame: "frame-0", system, state: "returned" }, { frame: "frame-1", system, state: "current" }],
    true,
  )
  const liveFeed = buildFeed(live)
  const liveTop = collapsedFeed(liveFeed, "base", live.frames, live.busy)
  const liveHandles = liveTop.filter((held) => held.kind === "chip")
  assert.deepEqual(liveHandles.map((held) => held.kind === "chip" ? [held.label, held.busy ?? false] : []), [
    ["call #frame-0 · 1 record · returned", false],
    ["call #frame-1 · 0 records · current", true],
  ])
  assert.deepEqual(collapsedFeed(liveFeed, "fork-request#0", live.frames, live.busy).map((held) => held.kind), ["bubble", "bubble"])
  assert.deepEqual(collapsedFeed(liveFeed, "fork-request#1", live.frames, live.busy).map((held) => held.kind), ["bubble"])
})

test("the glass renders committed words verbatim and never extracts an address envelope from content", () => {
  const items = buildFeed(
    pageOf([
      {
        id: "out1",
        parents: [],
        provenance: "model",
        body: outputBody({ kind: "text", text: "[01aae2c46667]I have everything I need" }),
      },
    ]),
  )
  assert.equal(items.length, 1)
  assert.ok(items[0]?.kind === "bubble")
  assert.deepEqual(items[0].segments, [{ kind: "text", text: "[01aae2c46667]I have everything I need" }])
})

test("bracketed text without a typed target remains text", () => {
  const items = buildFeed(
    pageOf([
      {
        id: "out1",
        parents: [],
        provenance: "model",
        body: outputBody({ kind: "text", text: "evidence [01aae2c46667] is unavailable" }),
      },
    ]),
  )
  assert.ok(items[0]?.kind === "bubble")
  assert.deepEqual(items[0].segments, [{ kind: "text", text: "evidence [01aae2c46667] is unavailable" }])
})

test("/memory is a first-class route and stale record-pane state has no representation", () => {
  const address = `sha256:${"a".repeat(64)}`
  const memory = GlassRoute.memory(address)
  assert.equal(memory.href, `/memory?address=${encodeURIComponent(address)}`)
  assert.deepEqual(GlassRoute.parse("/memory", `?address=${encodeURIComponent(address)}`), memory)
  assert.equal(isCanonicalAddress(memory.address ?? ""), true)
  assert.equal(isCanonicalAddress(GlassRoute.parse("/memory", "?address=short").address ?? ""), false)
  assert.equal(GlassRoute.parse("/").kind, "chat")
  assert.deepEqual(readUiState(JSON.stringify({ v: 1, pane: { kind: "record", address } })).tabs, [])
})

test("the memory view verifies one addressed entry, resolves only visible unique prefixes, and derives typed edges", () => {
  const parent = `sha256:ab12cd34${"1".repeat(56)}`
  const sibling = `sha256:ab12cd34${"2".repeat(56)}`
  const root = `sha256:${"f".repeat(64)}`
  const last: WireBlock = {
    id: root,
    parents: [parent, sibling],
    provenance: "model",
    body: outputBody({ kind: "block", block: sibling }),
  }
  const selection = new MemorySelection(root, { kind: "block", block: last, size: 123 })
  const visible = [root, parent, sibling]
  assert.deepEqual(selection.resolve(root, visible), { address: root })
  assert.deepEqual(selection.resolve("#ab12cd341", visible), { address: parent })
  assert.deepEqual(selection.resolve("#ab12cd34", visible), { fault: "address_ambiguous" })
  assert.deepEqual(selection.resolve("#01234567", visible), { fault: "address_unknown" })
  assert.deepEqual(MemorySelection.edges(last), [{ role: "content", address: sibling }])
  const blob = `sha256:${"e".repeat(64)}`
  const selectedBlob = new MemorySelection(blob, { kind: "blob", address: blob, size: 3 })
  assert.equal(selectedBlob.block, undefined)
  assert.throws(() => new MemorySelection(root, { kind: "blob", address: blob, size: 3 }), /memory_address_mismatch/)
})

test("a typed block reference matching an inline address is not rendered twice", () => {
  const target = `sha256:ab12cd34ef56${"1".repeat(52)}`
  const items = buildFeed(
    pageOf([
      {
        id: "out1",
        parents: [target],
        provenance: "model",
        body: outputBody({ kind: "text", text: "evidence [AB12CD34EF56]" }, { kind: "block", block: target }),
      },
    ]),
  )
  assert.ok(items[0]?.kind === "bubble")
  assert.deepEqual(items[0].segments, [
    { kind: "text", text: "evidence " },
    { kind: "address", address: target, notation: "ab12cd34ef56" },
  ])
})

test("an ambiguous bracketed prefix remains text — and an output's edges draw only where its words cite them, never as a chip row after the text", () => {
  const one = `sha256:ab12cd34${"1".repeat(56)}`
  const two = `sha256:ab12cd34${"2".repeat(56)}`
  const items = buildFeed(
    pageOf([
      {
        id: "out1",
        parents: [one, two],
        provenance: "model",
        body: outputBody({ kind: "text", text: "evidence [ab12cd34]" }, { kind: "block", block: one }, { kind: "block", block: two }),
      },
    ]),
  )
  assert.ok(items[0]?.kind === "bubble")
  assert.deepEqual(items[0].segments, [{ kind: "text", text: "evidence [ab12cd34]" }])
})

test("a result with no card to land on is a card of its own; a refused call lands its fault on the call card", () => {
  const nothingAsked = buildFeed(
    pageOf([
      { id: "out1", parents: [], provenance: "model", body: incomplete({ kind: "text", text: "on to q4" }) },
      { id: "res1", parents: ["out1"], provenance: "processor", body: { kind: "result", call: "out1", content: [{ kind: "json", value: { error: "parse_failure" } }, { kind: "text", text: "parse_failure: an empty turn" }] } },
    ]),
  )
  assert.deepEqual(nothingAsked.map((item) => item.kind), ["bubble", "card"])
  const card = nothingAsked[1]
  assert.ok(card?.kind === "card" && card.title === "parse_failure" && card.tone === "bad" && card.body.includes("an empty turn"))
  const refusedCall = buildFeed(
    pageOf([
      { id: "out2", parents: [], provenance: "model", body: outputBody({ kind: "text", text: "loading q4" }, toolCall("load", { from: ["#5ebd40dc7de5"] })) },
      { id: "res2", parents: ["out2"], provenance: "processor", body: { kind: "result", call: "out2", content: [{ kind: "json", value: { ok: false, error: { code: "address_not_found", message: "not visible" } } }, { kind: "text", text: "address_not_found: #5ebd40dc7de5" }] } },
    ]),
  )
  assert.deepEqual(refusedCall.map((item) => item.kind), ["bubble", "card"])
  const loadCard = refusedCall[1]
  assert.ok(loadCard?.kind === "card" && loadCard.title === "load" && loadCard.tone === "bad" && /→ .*address_not_found: #5ebd40dc7de5/s.test(loadCard.body))
})

test("an observed status is words on the card's label, never a red failure", () => {
  // the command ran and exited 1 (grep found nothing): ok stays true, the
  // label carries the exit, and the card wears the ordinary tone
  const ran = buildFeed(
    pageOf([
      { id: "out3", parents: [], provenance: "model", body: outputBody(toolCall("bash", { command: "grep -c marker page.html" })) },
      { id: "res3", parents: ["out3"], provenance: "processor", body: { kind: "result", call: "out3", content: [{ kind: "json", value: { ok: true, exitCode: 1, signal: null, stdoutBytes: 2, stderrBytes: 0 } }, { kind: "text", text: "stdout\n0" }] } },
    ]),
  )
  const bash = ran.find((item) => item.kind === "card")
  assert.ok(bash?.kind === "card" && bash.title === "bash · exit 1" && bash.tone === "ok")
  const plain = buildFeed(
    pageOf([
      { id: "out4", parents: [], provenance: "model", body: outputBody(toolCall("bash", { command: "true" })) },
      { id: "res4", parents: ["out4"], provenance: "processor", body: { kind: "result", call: "out4", content: [{ kind: "json", value: { ok: true, exitCode: 0, signal: null, stdoutBytes: 0, stderrBytes: 0 } }] } },
    ]),
  )
  const quiet = plain.find((item) => item.kind === "card")
  assert.ok(quiet?.kind === "card" && quiet.title === "bash" && quiet.tone === "ok")
})

test("an unanswered historical bundle slot is a missing terminal, never perpetual activity", () => {
  const request: WireBlock = {
    id: "request",
    parents: [],
    provenance: "model",
    body: outputBody(
      toolCall("store", { blocks: [{ content: [{ kind: "text", text: "one" }] }] }),
      toolCall("store", { blocks: [{ content: [{ kind: "text", text: "two" }] }] }),
    ),
  }
  const first: WireBlock = {
    id: "first",
    parents: ["request"],
    provenance: "processor",
    body: { kind: "result", call: "request", at: 0, content: [{ kind: "json", value: { ok: true } }] },
  }
  const later: WireBlock = {
    id: "later",
    parents: ["first"],
    provenance: "model",
    body: outputBody({ kind: "text", text: "continued" }),
  }

  const cards = buildFeed(pageOf([request, first, later])).filter((item) => item.kind === "card")

  assert.equal(cards.length, 2)
  assert.equal(cards[0]?.tone, "ok")
  assert.equal(cards[1]?.tone, "bad")
  assert.match(cards[1]?.body ?? "", /missing result/)
})

test("a pair's block part writes its address on the card — the name the machine answered a store or a load with, never the thing", () => {
  const stored = `sha256:${"b".repeat(64)}`
  const items = buildFeed(
    pageOf([
      { id: "out1", parents: [], provenance: "model", body: outputBody(toolCall("store", { blocks: [{ content: [{ kind: "text", text: "a note" }] }] })) },
      { id: "res1", parents: ["out1", stored], provenance: "processor", body: { kind: "result", call: "out1", content: [{ kind: "block", block: stored }] } },
    ]),
  )
  const card = items[0]
  assert.ok(card?.kind === "card" && card.tone === "ok" && card.body.endsWith(`→ #${"b".repeat(12)}`))
})

test("the activity hears a call forming: after the words the ghost stands and the chip says `calling <tool> · <chars>`; with no words the call is the phase; a cut withdraws it with the rest", () => {
  const page = pageOf([])
  const turn = "sha256:" + "c".repeat(64)
  let transient = transientOf(undefined, { kind: "start", turn })
  transient = transientOf(transient, { kind: "delta", turn, text: "now the queue:" })
  assert.deepEqual(activityOf(page, transient), { kind: "answer", text: "now the queue:" })
  assert.equal(activityLabel(activityOf(page, transient), "m"), "answering") // the pass is open: a spinning chip under the ghost, always
  transient = transientOf(transient, { kind: "call", turn, name: "tree", chars: 312 })
  const answering = activityOf(page, transient)
  assert.deepEqual(answering, { kind: "answer", text: "now the queue:", call: { name: "tree", chars: 312 } }) // the ghost stands…
  assert.equal(activityLabel(answering, "m"), "calling tree · 312") // …and the chip names the call forming under it
  const wordless = transientOf(transientOf(undefined, { kind: "reasoning", turn, chars: 40 }), { kind: "call", turn, name: "store", chars: 1200 })
  assert.deepEqual(activityOf(page, wordless), { kind: "call", name: "store", chars: 1200 }) // the call after the thought, no words: the call is the phase
  assert.equal(activityLabel(activityOf(page, wordless), "m"), "calling store · 1200")
  const cut = transientOf(transient, { kind: "abort", turn })
  assert.deepEqual(cut, { turn, started: false, text: "", reasoning: 0 }) // the cut withdraws words and call alike, keeps the turn
  assert.deepEqual(activityOf(page, cut), { kind: "idle" })
})

test("a running bundle's activity line never repeats what the chips spin: call slots are unnamed, only outside tools speak, an all-call bundle draws nothing", () => {
  const request = (calls: readonly string[]): TracePage => ({
    ...pageOf([{
      id: "req",
      parents: [],
      provenance: "model",
      body: outputBody(...calls.map((tool) => toolCall(tool, {}))),
    }], [], [{ state: "current" }], true),
    tip: "req",
  })
  const pure = activityOf(request(["call", "call", "call"]), undefined)
  assert.deepEqual(pure, { kind: "work", tools: [] })
  assert.equal(activityLabel(pure, "m"), undefined) // the three spinning chips carry the whole story
  const mixed = activityOf(request(["call", "web_fetch", "web_fetch"]), undefined)
  assert.equal(activityLabel(mixed, "m"), "running web_fetch, web_fetch")
  // SSOT of status: after the top answered a word, its busy-ness IS the
  // children's work — their chips show it, the top draws no "working"
  const answered = pageOf([], [], [{ state: "current" }, { frame: "f1", system: `sha256:${"d".repeat(64)}`, state: "current" }], true)
  assert.equal(activityLabel(activityOf(answered, undefined), "m"), undefined)
  const alone = pageOf([], [], [{ state: "current" }], true)
  assert.equal(activityLabel(activityOf(alone, undefined), "m"), "working") // nothing else speaks: the line may
})

test("the glass's one address reader: every notation the model writes — the handle, the bracketed short address, a full sha256, the markdown link over any of them — cuts to the same link when a typed edge answers it; a markdown label that is words stays the label, one that is the address itself gives way to the spelling; an unanswered notation stays prose", () => {
  const target = `sha256:95309513c949${"a".repeat(52)}`
  const other = `sha256:e535508932d6${"b".repeat(52)}`
  assert.equal(spell(target), "#95309513c949")
  assert.deepEqual(piecesOf("see #95309513c949 and [95309513C949] and [#95309513c949]", [target]), [
    { kind: "text", text: "see " },
    { kind: "address", address: target, notation: "95309513c949" },
    { kind: "text", text: " and " },
    { kind: "address", address: target, notation: "95309513c949" },
    { kind: "text", text: " and " },
    { kind: "address", address: target, notation: "95309513c949" },
  ])
  // the markdown link a live model wrote: [#addr](#addr) is one link, not brackets around two
  assert.deepEqual(piecesOf("> Source: [#95309513c949](#95309513c949)", [target]), [
    { kind: "text", text: "> Source: " },
    { kind: "address", address: target, notation: "95309513c949" },
  ])
  assert.deepEqual(piecesOf(`[the report](${target})`, [target]), [{ kind: "address", address: target, notation: target.slice(7), label: "the report" }])
  assert.deepEqual(piecesOf("not mine #e535508932d6", [target]), [{ kind: "text", text: "not mine #e535508932d6" }]) // no edge answers: prose
  assert.deepEqual(piecesOf("two: #95309513c949 #e535508932d6", [target, other]).filter((p) => p.kind === "address").length, 2)
  // the live model's invented URL: [`#addr`](../r/addr) — an invented path around the hex is the same pointer, the
  // backticked label is the address itself; one chip, no markdown garbage around it
  assert.deepEqual(piecesOf("data: [`#95309513c949`](../r/95309513c949) here", [target]), [
    { kind: "text", text: "data: " },
    { kind: "address", address: target, notation: "95309513c949" },
    { kind: "text", text: " here" },
  ])
  assert.deepEqual(piecesOf("[the digest](records/95309513c949)", [target]), [{ kind: "address", address: target, notation: "95309513c949", label: "the digest" }])
  // a foreign URL that happens to end in hex: no edge answers it — prose whole
  assert.deepEqual(piecesOf("[commit](https://example.com/commit/e535508932d6)", [target]), [{ kind: "text", text: "[commit](https://example.com/commit/e535508932d6)" }])
})

test("the dock is tabs: opening appends or activates, closing a tab removes exactly it, folding keeps the tabs, the last close folds, and the arrangement round-trips through the store", () => {
  const a = { kind: "sight" as const, process: `sha256:${"1".repeat(64)}`, label: "first sight" }
  const b = { kind: "sight" as const, process: `sha256:${"2".repeat(64)}`, label: "second sight" }
  const c = { kind: "frame" as const, key: `sha256:${"3".repeat(64)}`, label: "a frame" }
  let state = openTab(DEFAULT_UI_STATE, { kind: "state" })
  state = openTab(state, a)
  state = openTab(state, b)
  assert.deepEqual([state.tabs, state.active, state.aux.open], [[{ kind: "state" }, a, b], 2, true])
  // an equal standing tab activates instead of duplicating
  state = openTab(state, a)
  assert.deepEqual([state.tabs.length, state.active], [3, 1])
  // tab identity is the content's key, never its caption: the same
  // frame under another label focuses the standing tab and refreshes
  // its spelling
  const framed = openTab(state, c)
  const relabeled = openTab(framed, { ...c, label: "another caption" })
  assert.equal(relabeled.tabs.length, framed.tabs.length)
  assert.deepEqual(relabeled.tabs[relabeled.active], { ...c, label: "another caption" })
  const resight = openTab(framed, { kind: "sight" as const, process: a.process, label: "renamed sight" })
  assert.equal(resight.tabs.length, framed.tabs.length)
  // stepping walks the strip and clamps at its ends
  assert.equal(stepTab(state, 1).active, 2)
  assert.equal(stepTab(stepTab(state, -1), -1).active, 0)
  assert.equal(stepTab(state, 9).active, 2)
  // folding keeps the tabs; reopening shows them again; the store
  // round-trips the whole arrangement
  const folded = foldDock(state)
  assert.deepEqual([folded.aux.open, folded.tabs], [false, state.tabs])
  assert.equal(unfoldDock(folded).aux.open, true)
  assert.deepEqual(readUiState(writeUiState(folded)).tabs, state.tabs)
  assert.equal(readUiState(writeUiState(folded)).aux.open, false)
  // closing a tab removes exactly it; the neighbor takes the slot
  state = openTab(state, c) // tabs: state, a, b, c — active 3
  assert.deepEqual([closeTab(state, 1).tabs, closeTab(state, 1).active], [[{ kind: "state" }, b, c], 2])
  assert.deepEqual([closeTab(state, 3).tabs, closeTab(state, 3).active], [[{ kind: "state" }, a, b], 2])
  // the last close folds the dock
  let drained = state
  while (drained.tabs.length > 0) drained = closeTab(drained, 0)
  assert.deepEqual([drained.tabs, drained.aux.open], [[], false])
  // one gallery is one tab whatever page of it stands: re-opening at
  // another index revises the standing tab instead of duplicating
  const refs = [{ block: `sha256:${"4".repeat(64)}`, name: "shot.png" }]
  const gallery = openTab(state, { kind: "media" as const, refs, index: 0 })
  const paged = openTab(gallery, { kind: "media" as const, refs, index: 2 })
  assert.equal(paged.tabs.length, gallery.tabs.length)
  const standing = paged.tabs[paged.active]
  assert.deepEqual(standing, { kind: "media", refs, index: 2 })
  // a live-view tab persists as the process identity plus caption — the
  // URL is never stored, it re-resolves from the live registry
  const view = { kind: "view" as const, process: "process:abc:0", title: "terminal" }
  assert.deepEqual(readUiState(writeUiState(openTab(state, view))).tabs.at(-1), view)
  assert.deepEqual(readUiState(JSON.stringify({ v: 1, tabs: [{ kind: "view", process: "not-a-process", title: "x" }] })).tabs, [])
  // the tolerant reader: a foreign tab drops alone, active clamps, and
  // the pre-tab single-pane arrangement reads as one tab
  assert.deepEqual(readUiState(JSON.stringify({ v: 1, tabs: [a, { kind: "record", address: "x" }, b], active: 9 })).tabs, [a, b])
  assert.equal(readUiState(JSON.stringify({ v: 1, tabs: [a, b], active: 9 })).active, 1)
  assert.deepEqual(readUiState(JSON.stringify({ v: 1, pane: a, history: { back: [b], forward: [] } })).tabs, [a])
})

test("work chrome is one disclosure line: consecutive tool and process cards fold into a single work row — singletons included — a frame handle keeps its own row, words break the run, and the one WorkRow draws it without a dot or a ground", () => {
  const card = (id: string, context: string, title: string): FeedItem => ({ kind: "card", id, context, title, body: `${title} body`, tone: "ok" })
  const enterCard: FeedItem = { kind: "card", id: "c-enter", context: "root", title: "call", body: "", tone: "ok", enter: { key: "child", target: "coder" } }
  const processItem: FeedItem = {
    kind: "process",
    id: "p1",
    context: "root",
    segments: [{ kind: "text", text: "done" }],
    meta: { process: "process:fixture:0", event: "stdout", bytes: 4 },
  }
  const words: FeedItem = { kind: "bubble", id: "b1", context: "root", side: "assistant", segments: [{ kind: "text", text: "hello" }] }

  // a run of mixed chrome — tool cards and a process event — is ONE row
  const run = foldWork([card("c1", "root", "read_file"), card("c2", "root", "write_file"), processItem, words])
  assert.deepEqual(run.map((item) => item.kind), ["work", "bubble"])
  const folded = run[0]
  assert.ok(folded?.kind === "work")
  assert.deepEqual(folded.pieces.map((piece) => piece.id), ["c1", "c2", "p1"])
  assert.equal(folded.id, "c1-work")

  // a lone card still becomes a work row — one grammar whatever the count
  const lone = foldWork([card("c1", "root", "read_file")])
  assert.ok(lone[0]?.kind === "work" && lone[0].pieces.length === 1)

  // a frame handle is navigation, not disclosure: it stands alone and breaks the run
  const withEnter = foldWork([card("c1", "root", "read_file"), enterCard, card("c2", "root", "store")])
  assert.deepEqual(withEnter.map((item) => item.kind), ["work", "card", "work"])

  // chrome of different contexts never merges
  const contexts = foldWork([card("c1", "root", "read_file"), card("c2", "other", "read_file")])
  assert.deepEqual(contexts.map((item) => (item.kind === "work" ? item.context : "")), ["root", "other"])

  // the SSOT: rows.tsx delegates every non-enter card and enveloped
  // process to WorkRow, and the line itself carries no dot, no ground
  const rows = readFileSync(new URL("../clients/app/src/rows.tsx", import.meta.url), "utf8")
  assert.match(rows, /item\.enter === undefined\) \{\s*\n\s*return <WorkRow/)
  assert.match(rows, /item\.meta !== undefined\) \{\s*\n\s*return <WorkRow/)
  assert.doesNotMatch(rows, /styles\.dot/)
  const workRow = readFileSync(new URL("../clients/app/src/work-row.tsx", import.meta.url), "utf8")
  assert.doesNotMatch(workRow, /backgroundColor|borderRadius|borderWidth/)
  assert.match(workRow, /accessibilityState=\{\{ expanded: open \}\}/)
  assert.match(workRow, /chevron-down" : "chevron-forward"/)
})

test("the tail law: at the tail the follow holds whoever brought the view there, an upward move is the reader leaving, every other move keeps the standing flag", () => {
  const view = (offset: number, content = 2000, viewport = 600) => ({ offset, content, viewport })
  // the end, and the rounding air under zoom, read as the tail
  assert.equal(atTailOf(view(1400)), true)
  assert.equal(atTailOf(view(1400 - TAIL_SLACK)), true)
  assert.equal(atTailOf(view(1400 - TAIL_SLACK - 1)), false)
  // a pin lands at the end: following, whatever stood before
  assert.equal(followsAfter(false, view(1400), 900), true)
  // the reader's wheel notch up leaves the tail
  assert.equal(followsAfter(true, view(1300), 1400), false)
  // a pin in flight (a jump's animation) moves down short of the end: still following
  assert.equal(followsAfter(true, view(1200), 900), true)
  // a reader in history scrolling down short of the end is still reading
  assert.equal(followsAfter(false, view(1200), 900), false)
  // a shrink that clamps the view lands at the tail: the offset went up
  // by the browser's hand, never the reader's
  assert.equal(followsAfter(true, view(800, 1400), 1400), true)
})


test("THE DEATH CLOSES THE TAB: a live view's tab leaves when the page no longer lists its process, other tabs stand, the last close folds the dock", () => {
  let state = openTab(DEFAULT_UI_STATE, { kind: "state" })
  state = openTab(state, { kind: "view", process: "process:a:0", title: "app" })
  state = openTab(state, { kind: "surface", context: "base", name: "panel" })
  state = openTab(state, { kind: "view", process: "process:b:0", title: "browser" })
  // b is active (last opened); a dies: only a's tab leaves and the active tab follows
  const afterA = retireViews(state, ["process:b:0"])
  assert.deepEqual(afterA.tabs, [{ kind: "state" }, { kind: "surface", context: "base", name: "panel" }, { kind: "view", process: "process:b:0", title: "browser" }])
  assert.equal(afterA.active, 2)
  // nothing to retire is the same state
  assert.equal(retireViews(afterA, ["process:b:0"]), afterA)
  // every live view gone: the view tabs leave, the rest stand
  const afterAll = retireViews(state, [])
  assert.deepEqual(afterAll.tabs, [{ kind: "state" }, { kind: "surface", context: "base", name: "panel" }])
  // a dock of only dead views folds on the last close
  let views = openTab(DEFAULT_UI_STATE, { kind: "view", process: "process:a:0", title: "app" })
  views = openTab(views, { kind: "view", process: "process:b:0", title: "browser" })
  const folded = retireViews(views, [])
  assert.deepEqual([folded.tabs, folded.aux.open], [[], false])
})
