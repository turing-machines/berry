import { test } from "node:test"
import assert from "node:assert/strict"
import type { TracePage, WireBlock } from "../server/wire.ts"
import { pump } from "../clients/app/src/notifications.ts"
import { buildFeed, collapsedFeed } from "../clients/app/src/feed.ts"
import { activityLabel, activityOf, transientOf } from "../clients/app/src/activity.ts"
import { backPane, DEFAULT_UI_STATE, forwardPane, readUiState, withPane, withoutPane, writeUiState } from "../clients/app/src/ui-state.ts"
import { piecesOf, spell } from "../clients/app/src/address.ts"

/**
 * The client's pure folds, pinned from outside the client: the pump —
 * the top mode's one law (a wake during a read re-runs it, so the live
 * table can never miss a write) — and the feed's context boundaries
 * (the OS/360 console's job name, drawn at the boundary).
 */

const settle = (): Promise<void> => new Promise((wake) => setTimeout(wake, 0))

test("the pump is level-triggered — a burst coalesces into one trailing read, and no wake is lost", async () => {
  let reads = 0
  let release: (() => void) | undefined
  const refresh = pump(async () => {
    reads += 1
    await new Promise<void>((wake) => {
      release = wake
    })
  })
  refresh() // the first read begins and holds
  await settle()
  assert.equal(reads, 1)
  refresh()
  refresh()
  refresh() // a burst lands while the read is in flight
  release?.() // the read settles — the level re-runs it exactly once
  await settle()
  assert.equal(reads, 2)
  release?.() // the trailing read settles clean: the pump goes quiet
  await settle()
  assert.equal(reads, 2)
  refresh() // a later wake starts fresh
  await settle()
  assert.equal(reads, 3)
})

/** A minimal page around the given trace — the fold reads nothing else. */
const pageOf = (trace: readonly WireBlock[], queue: readonly string[] = [], boundaries: TracePage["boundaries"] = {}): TracePage => ({
  model: "scripted",
  machineId: "line",
  status: "open",
  trace,
  queue,
  busy: false,
  state: { bindings: {}, config: {} },
  processes: [],
  names: {},
  boundaries,
  descriptors: [],
})

const SWITCHED = `sha256:${"a".repeat(64)}`
const SAVED = `sha256:${"b".repeat(64)}`

test("a clean switch pair folds into a boundary chip wearing the model's own word for the target", () => {
  const items = buildFeed(
    pageOf([
      {
        id: "out1",
        parents: [],
        provenance: "model",
        body: { kind: "output", completion: { stop: "trap", content: [], call: { tool: "switch", args: { system: "disk/routines/research.md", input: "work" } } } },
      },
      {
        id: "res1",
        parents: ["out1"],
        provenance: "processor",
        body: { kind: "result", call: "out1", content: [{ kind: "json", value: { switched: SWITCHED, saved: SAVED, note: "the handoff" } }] },
      },
    ]),
  )
  assert.deepEqual(items, [{ kind: "chip", id: "out1#0", context: "base", label: "context → disk/routines/research.md" }])
})

test("a faulted switch stays a card — the boundary never draws over a refusal", () => {
  const items = buildFeed(
    pageOf([
      {
        id: "out1",
        parents: [],
        provenance: "model",
        body: { kind: "output", completion: { stop: "trap", content: [], call: { tool: "switch", args: { to: "ghost" } } } },
      },
      {
        id: "res1",
        parents: ["out1"],
        provenance: "processor",
        body: { kind: "result", call: "out1", content: [{ kind: "json", value: { fault: "switch_target_unknown" } }] },
      },
    ]),
  )
  assert.equal(items.length, 1)
  assert.equal(items[0]?.kind, "card")
  assert.ok(items[0]?.kind === "card" && items[0].tone === "bad")
})

test("the return program's input folds into a chip — its return value and json never bubble as the document", () => {
  const items = buildFeed(
    pageOf(
      [
        {
          id: "in1",
          parents: [],
          provenance: "monitor",
          body: {
            kind: "input",
            content: [
              { kind: "json", value: { returned: SWITCHED, idled: SAVED, restored: SAVED, note: "the monitor returned control" } },
              { kind: "text", text: "the last words, clipped…" },
            ],
          },
        },
      ],
      ["in1"],
    ),
  )
  assert.deepEqual(items, [{ kind: "chip", id: "in1", context: "base", label: "context returned", exit: "base", busy: true }])
})

test("the collapsed document folds a guest behind its address — count, state and mail on the seam, the return folded in", () => {
  const page = pageOf(
    [
      { id: "in0", parents: [], provenance: "world", body: { kind: "input", content: [{ kind: "text", text: "spawn the worker" }] } },
      {
        id: "out1",
        parents: [],
        provenance: "model",
        body: { kind: "output", completion: { stop: "trap", content: [], call: { tool: "switch", args: { system: "worker" } } } },
      },
      {
        id: "res1",
        parents: ["out1"],
        provenance: "processor",
        body: { kind: "result", call: "out1", content: [{ kind: "json", value: { switched: SWITCHED, saved: SAVED } }] },
      },
      { id: "out2", parents: ["res1"], provenance: "model", body: { kind: "output", completion: { stop: "halt", content: [{ kind: "text", text: "the worker's word" }] } } },
      {
        id: "in2",
        parents: [],
        provenance: "monitor",
        body: { kind: "input", content: [{ kind: "json", value: { returned: "sha256:x", idled: SAVED, restored: SAVED } }] },
      },
      { id: "out3", parents: [], provenance: "model", body: { kind: "output", completion: { stop: "halt", content: [{ kind: "text", text: "the base speaks again" }] } } },
    ],
    [],
    { res1: { spawn: "out1", system: SWITCHED }, in2: {} },
  )
  const feed = buildFeed(page)
  const rows = [
    { state: "current", mail: 0 },
    { spawn: "out1", state: "returned", mail: 2 },
  ]
  const document = collapsedFeed(feed, "base", rows, false)
  // the word, the address, the base again — the guest's stretch and its
  // return seam stand folded behind the one address
  assert.deepEqual(
    document.map((held) => held.kind),
    ["bubble", "chip", "bubble"],
  )
  const address = document[1]
  assert.ok(address?.kind === "chip")
  assert.equal(address.label, "worker · 1 record · returned · mail 2")
  assert.notEqual(address.busy, true)
  // the guest's own thread: its stretch alone
  assert.deepEqual(
    collapsedFeed(feed, "out1", rows, false).map((held) => held.kind),
    ["bubble"],
  )
  // a running guest spins on its address when the machine runs
  const live = collapsedFeed(feed, "base", [{ spawn: "out1", state: "current", mail: 0 }], true)
  const spinning = live.find((held) => held.kind === "chip")
  assert.ok(spinning?.kind === "chip" && spinning.busy === true)
  assert.match(spinning.label, /worker · 1 record · current/)
})

test("the attribution follows the boundaries — a result boundary speaks after its block, an input boundary from its own", () => {
  const items = buildFeed(
    pageOf(
      [
        {
          id: "in0",
          parents: [],
          provenance: "world",
          body: { kind: "input", content: [{ kind: "text", text: "spawn the worker" }] },
        },
        {
          id: "out1",
          parents: [],
          provenance: "model",
          body: { kind: "output", completion: { stop: "trap", content: [], call: { tool: "switch", args: { system: "worker" } } } },
        },
        {
          id: "res1",
          parents: ["out1"],
          provenance: "processor",
          body: { kind: "result", call: "out1", content: [{ kind: "json", value: { switched: SWITCHED, saved: SAVED } }] },
        },
        {
          id: "out2",
          parents: ["res1"],
          provenance: "model",
          body: { kind: "output", completion: { stop: "halt", content: [{ kind: "text", text: "the worker's word" }] } },
        },
        {
          id: "in2",
          parents: [],
          provenance: "monitor",
          body: { kind: "input", content: [{ kind: "json", value: { returned: "sha256:x", idled: SAVED, restored: SAVED } }] },
        },
        {
          id: "out3",
          parents: [],
          provenance: "model",
          body: { kind: "output", completion: { stop: "halt", content: [{ kind: "text", text: "the base speaks again" }] } },
        },
      ],
      [],
      { res1: { spawn: "out1", system: SWITCHED }, in2: {} },
    ),
  )
  assert.deepEqual(
    items.map((held) => [held.kind, held.context]),
    [
      ["bubble", "base"], // the operator's word, before the seam
      ["chip", "base"], // the boundary chip keeps the caller's attribution — the pair is the seam
      ["bubble", "out1"], // the guest's stretch: after the result boundary
      ["chip", "base"], // the return's input enters the restored base from its own block
      ["bubble", "base"], // and the base speaks on
    ],
  )
})

test("the operator's post folds into a chip — the act on the chain, the note riding the image alone", () => {
  const items = buildFeed(
    pageOf([
      {
        id: "in1",
        parents: [],
        provenance: "world",
        body: { kind: "input", content: [{ kind: "json", value: { posted: SWITCHED, process: SAVED } }] },
      },
    ]),
  )
  assert.equal(items.length, 1)
  assert.ok(items[0]?.kind === "chip" && items[0].label.startsWith("mail → "))
})

test("a monitor input that carries no return stays the document — mail and first activations bubble", () => {
  const items = buildFeed(
    pageOf([
      {
        id: "in1",
        parents: [],
        provenance: "monitor",
        body: { kind: "input", content: [{ kind: "text", text: "progress: half done" }] },
      },
    ]),
  )
  assert.equal(items.length, 1)
  assert.equal(items[0]?.kind, "bubble")
})

test("a stale address-column echo is removed from an existing record instead of becoming a dead link", () => {
  const items = buildFeed(
    pageOf([
      {
        id: "out1",
        parents: [],
        provenance: "model",
        body: { kind: "output", completion: { stop: "halt", content: [{ kind: "text", text: "[01aae2c46667]I have everything I need" }] } },
      },
    ]),
  )
  assert.equal(items.length, 1)
  assert.ok(items[0]?.kind === "bubble")
  assert.deepEqual(items[0].segments, [{ kind: "text", text: "I have everything I need" }])
})

test("bracketed text without a typed target remains text", () => {
  const items = buildFeed(
    pageOf([
      {
        id: "out1",
        parents: [],
        provenance: "model",
        body: { kind: "output", completion: { stop: "halt", content: [{ kind: "text", text: "evidence [01aae2c46667] is unavailable" }] } },
      },
    ]),
  )
  assert.ok(items[0]?.kind === "bubble")
  assert.deepEqual(items[0].segments, [{ kind: "text", text: "evidence [01aae2c46667] is unavailable" }])
})

test("persisted record panes require a canonical full address", () => {
  const short = readUiState(JSON.stringify({ v: 1, pane: { kind: "record", address: "01aae2c46667" } }))
  assert.equal(short.pane, null)
  const address = `sha256:${"a".repeat(64)}`
  const full = readUiState(JSON.stringify({ v: 1, pane: { kind: "record", address } }))
  assert.deepEqual(full.pane, { kind: "record", address })
})

test("a typed block reference matching an inline address is not rendered twice", () => {
  const target = `sha256:ab12cd34ef56${"1".repeat(52)}`
  const items = buildFeed(
    pageOf([
      {
        id: "out1",
        parents: [target],
        provenance: "model",
        body: {
          kind: "output",
          completion: {
            stop: "halt",
            content: [{ kind: "text", text: "evidence [AB12CD34EF56]" }, { kind: "block", block: target }],
          },
        },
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
        body: {
          kind: "output",
          completion: { stop: "halt", content: [{ kind: "text", text: "evidence [ab12cd34]" }, { kind: "block", block: one }, { kind: "block", block: two }] },
        },
      },
    ]),
  )
  assert.ok(items[0]?.kind === "bubble")
  assert.deepEqual(items[0].segments, [{ kind: "text", text: "evidence [ab12cd34]" }])
})

test("a result with no card to land on is a card of its own — the trap-record's error as the title, its words as the body, tone bad; a trap output that kept its call gets the call's card and the trap-record lands on it", () => {
  const nothingAsked = buildFeed(
    pageOf([
      { id: "out1", parents: [], provenance: "model", body: { kind: "output", completion: { stop: "trap", content: [{ kind: "text", text: "on to q4" }] } } },
      { id: "res1", parents: ["out1"], provenance: "processor", body: { kind: "result", call: "out1", content: [{ kind: "json", value: { error: "parse_failure" } }, { kind: "text", text: "parse_failure: an empty turn" }] } },
    ]),
  )
  assert.deepEqual(nothingAsked.map((item) => item.kind), ["bubble", "card"])
  const card = nothingAsked[1]
  assert.ok(card?.kind === "card" && card.title === "parse_failure" && card.tone === "bad" && card.body.includes("an empty turn"))
  const refusedCall = buildFeed(
    pageOf([
      { id: "out2", parents: [], provenance: "model", body: { kind: "output", completion: { stop: "trap", content: [{ kind: "text", text: "loading q4" }], call: { tool: "load", args: { address: "#5ebd40dc7de5" } } } } },
      { id: "res2", parents: ["out2"], provenance: "processor", body: { kind: "result", call: "out2", content: [{ kind: "json", value: { error: "address_not_found" } }, { kind: "text", text: "address_not_found: #5ebd40dc7de5" }] } },
    ]),
  )
  assert.deepEqual(refusedCall.map((item) => item.kind), ["bubble", "card"])
  const loadCard = refusedCall[1]
  assert.ok(loadCard?.kind === "card" && loadCard.title === "load" && loadCard.tone === "bad" && /→ .*address_not_found: #5ebd40dc7de5/s.test(loadCard.body))
})

test("a pair's block part writes its address on the card — the name the machine answered a store or a load with, never the thing", () => {
  const stored = `sha256:${"b".repeat(64)}`
  const items = buildFeed(
    pageOf([
      { id: "out1", parents: [], provenance: "model", body: { kind: "output", completion: { stop: "halt", content: [], call: { tool: "store", args: { text: "a note" } } } } },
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
})

test("the dock walks its pages like a browser: opening pushes the standing page behind, back and forward step through them, the same page again is no move, a new page after a step back drops the pages ahead, the fold drops the history, and the arrangement round-trips through the store", () => {
  const a = { kind: "record" as const, address: `sha256:${"1".repeat(64)}` }
  const b = { kind: "record" as const, address: `sha256:${"2".repeat(64)}` }
  const c = { kind: "record" as const, address: `sha256:${"3".repeat(64)}` }
  let state = withPane(DEFAULT_UI_STATE, { kind: "state" })
  assert.deepEqual(state.history, { back: [], forward: [] }) // the slot was empty: nothing behind
  state = withPane(state, a)
  state = withPane(state, b)
  assert.deepEqual(state.history.back, [{ kind: "state" }, a])
  assert.deepEqual(withPane(state, b), state) // the same page again is no move
  state = backPane(state)
  assert.deepEqual([state.pane, state.history.back, state.history.forward], [a, [{ kind: "state" }], [b]])
  state = backPane(state)
  assert.deepEqual([state.pane, state.history.back, state.history.forward], [{ kind: "state" }, [], [a, b]])
  assert.deepEqual(backPane(state), state) // nothing behind: no move
  state = forwardPane(state)
  assert.deepEqual([state.pane, state.history.forward], [a, [b]])
  state = withPane(state, c) // a new page after a step back: the pages ahead drop
  assert.deepEqual([state.pane, state.history.back, state.history.forward], [c, [{ kind: "state" }, a], []])
  assert.deepEqual(readUiState(writeUiState(state)).history, state.history) // the arrangement round-trips
  assert.deepEqual(withoutPane(state).history, { back: [], forward: [] }) // the fold drops it
  assert.deepEqual(readUiState(JSON.stringify({ v: 1, pane: a, history: { back: [{ kind: "record", address: "short" }, b], forward: "garbage" } })).history, { back: [b], forward: [] }) // the tolerant reader
})
