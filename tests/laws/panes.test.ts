import { test } from "node:test"
import assert from "node:assert/strict"
import {
  closePane,
  dockOpenAfter,
  EMPTY_ARRANGEMENT,
  facesOf,
  freshFaces,
  jsonOfPane,
  openBlockPane,
  openPane,
  paneId,
  paneOfJson,
  slotViewsOf,
  surfacesOf,
  type LiveViewEntry,
  type Pane,
} from "../../clients/glass/src/panes.ts"

/** The pane model: what stands beside the conversation, as pure
 * values — opening, closing, focus hand-off and the charitable JSON
 * round-trip witness without a browser. */

const headPane: Pane = { kind: "head", head: "workers/a" }
const namePane: Pane = { kind: "name", head: "main", key: "surface/dash" }
const filePane: Pane = {
  kind: "file",
  head: "main",
  entry: { kind: "image", key: "k1", name: "chart.png", meta: "12 KB · image/png", mediaType: "image/png", block: "sha256:aa" },
}

test("opening a pane that already stands activates it instead of doubling", () => {
  const one = openPane(EMPTY_ARRANGEMENT, headPane)
  const two = openPane(one, namePane)
  assert.equal(two.panes.length, 2)
  assert.equal(two.active, paneId(namePane))
  const again = openPane(two, headPane)
  assert.equal(again.panes.length, 2)
  assert.equal(again.active, paneId(headPane))
})

test("closing the active pane hands focus to its neighbor; closing the last empties the arrangement", () => {
  const three = openPane(openPane(openPane(EMPTY_ARRANGEMENT, headPane), namePane), filePane)
  const afterMiddle = closePane({ panes: three.panes, active: paneId(namePane) }, paneId(namePane))
  assert.equal(afterMiddle.active, paneId(filePane)) // the neighbor after takes focus
  const afterEnd = closePane(afterMiddle, paneId(filePane))
  assert.equal(afterEnd.active, paneId(headPane)) // no neighbor after — the one before
  const empty = closePane(afterEnd, paneId(headPane))
  assert.deepEqual(empty, { panes: [], active: "" })
})

test("closing an inactive pane never moves focus", () => {
  const two = openPane(openPane(EMPTY_ARRANGEMENT, headPane), namePane)
  const closed = closePane(two, paneId(headPane))
  assert.equal(closed.active, paneId(namePane))
  assert.equal(closed.panes.length, 1)
})

test("the dock's visibility is the eye's: a raise shows it, a fold leaves it where it stood, empty hides — the index beat can never blink it open", () => {
  assert.equal(dockOpenAfter("fold", 2, false), false, "a fold pass over a closed dock leaves it closed — the blink class")
  assert.equal(dockOpenAfter("fold", 2, true), true)
  assert.equal(dockOpenAfter("raise", 2, false), true)
  assert.equal(dockOpenAfter("raise", 1, true), true)
  assert.equal(dockOpenAfter("raise", 0, false), false, "an empty dock has nothing to show")
  assert.equal(dockOpenAfter("fold", 0, true), false, "the last pane's departure takes the dock down")
})

test("§12.4: surfacesOf folds a store's surface/* keys into named faces carrying their owning head", () => {
  const names = surfacesOf("main", [
    { key: "notes/plan", block: "sha256:pp" },
    { key: "surface/dash", block: "sha256:dd" },
    { key: "surface/report", block: "sha256:rr" },
  ])
  assert.deepEqual(names, [
    { head: "main", key: "surface/dash", name: "dash", block: "sha256:dd" },
    { head: "main", key: "surface/report", name: "report", block: "sha256:rr" },
  ])
})

test("machine.md's promise: a LIVE naming raises — and a revision raises again; the baseline (history) never does", () => {
  const dash = { head: "main", key: "surface/dash", name: "dash", block: "sha256:d1" }
  const baseline = facesOf([dash])
  // history: the same face is not fresh against its own baseline
  assert.deepEqual(freshFaces(baseline, [dash]), [])
  // a live naming: a NEW name raises
  const report = { head: "main", key: "surface/report", name: "report", block: "sha256:r1" }
  assert.deepEqual(freshFaces(baseline, [dash, report]), [report])
  // a revision: the SAME name with a new block is a new presentation act
  const revised = { ...dash, block: "sha256:d2" }
  assert.deepEqual(freshFaces(baseline, [revised]), [revised])
})

test("the one inspector: a block pane navigates in place at its position — never a trail; without one it joins", () => {
  const one = `sha256:${"1".repeat(64)}`
  const two = `sha256:${"2".repeat(64)}`
  // without an inspector standing, a block joins like any pane
  const opened = openBlockPane(openPane(EMPTY_ARRANGEMENT, headPane), one)
  assert.equal(opened.panes.length, 2)
  assert.equal(opened.active, `block:${one}`)
  // a later file pane stands AFTER the inspector; navigating replaces
  // the inspector at ITS position and never touches the neighbors
  const withFile = openPane(opened, filePane)
  const walked = openBlockPane(withFile, two)
  assert.equal(walked.panes.length, 3)
  assert.deepEqual(walked.panes[1], { kind: "block", block: two })
  assert.equal(walked.panes[0]?.kind, "head")
  assert.equal(walked.panes[2]?.kind, "file")
  assert.equal(walked.active, `block:${two}`)
  // re-opening the shown block only activates
  const same = openBlockPane(walked, two)
  assert.equal(same.panes.length, 3)
  assert.equal(same.active, `block:${two}`)
})

test("panes round-trip through JSON; a foreign shape drops the pane alone", () => {
  const blockPane: Pane = { kind: "block", block: `sha256:${"a".repeat(64)}` }
  // a pdf pane keeps its raster road, and every pane keeps the READER's
  // road (§12.4: `read` once silently dropped at the glass-local store,
  // so a restored reading pane degraded to an identity card)
  const pdfPane: Pane = {
    kind: "file",
    head: "main",
    entry: {
      kind: "pdf",
      key: "k2",
      name: "board.pdf",
      meta: "6.5 MB · application/pdf",
      mediaType: "application/pdf",
      uri: "/bytes?block=sha256:bb",
      open: "/bytes?block=sha256:bb",
      read: "/page?block=sha256:bb&face=source",
      block: "sha256:bb",
    },
  }
  for (const pane of [headPane, namePane, filePane, pdfPane, blockPane]) {
    assert.deepEqual(paneOfJson(jsonOfPane(pane)), pane)
  }
  assert.equal(paneOfJson({ kind: "head", head: "" }), undefined)
  assert.equal(paneOfJson({ kind: "name", head: "main", key: "notes/plan" }), undefined)
  assert.equal(paneOfJson({ kind: "file", head: "main", entry: { kind: "wat", key: "k", name: "n", meta: "m" } }), undefined)
  assert.equal(paneOfJson({ kind: "block", block: "a-path-not-a-digest" }), undefined) // a block pane holds an id, never a path
  assert.equal(paneOfJson("garbage"), undefined)
})

test("§12 a surface slot may name a process — the reader is charitable across the literal mints, and non-references stay blocks", async () => {
  const { slotProcessOf } = await import("../../clients/glass/src/panes.ts")
  // bare payload reference
  assert.equal(slotProcessOf({ process: "proc:main:sha256:aa" }), "proc:main:sha256:aa")
  // the literal-value mint: a message with a json part
  assert.equal(
    slotProcessOf({ role: "assistant", parts: [{ kind: "json", value: { process: "proc:main:sha256:bb", screen: "tv" } }] }),
    "proc:main:sha256:bb",
  )
  // non-references show as themselves
  assert.equal(slotProcessOf({ role: "assistant", parts: [{ kind: "text", text: "hello" }] }), undefined)
  assert.equal(slotProcessOf({ process: "not-a-process-id" }), undefined)
  assert.equal(slotProcessOf("plain"), undefined)
})

test("§17 Priors: the enumerated surface husk — the EXACT text-part shape a live trajectory minted reads as the reference; anything past the husk stays a block", async () => {
  const { slotProcessOf } = await import("../../clients/glass/src/panes.ts")
  // THE tape's witness, verbatim: the model stored the reference as a
  // JSON-encoded string, the mint made ONE text part, and the dock
  // showed the literal line to the user. The reading heals the
  // standing record with zero migration.
  assert.equal(
    slotProcessOf({
      role: "assistant",
      parts: [{ kind: "text", text: '{"process": "proc:main:sha256:0b4462d8df0e891388d77e37b80dc7870828c1d1bf117263a4f0060b3ac05c51"}' }],
    }),
    "proc:main:sha256:0b4462d8df0e891388d77e37b80dc7870828c1d1bf117263a4f0060b3ac05c51",
  )
  // The screen label rides the husk lawfully.
  assert.equal(slotProcessOf({ role: "assistant", parts: [{ kind: "text", text: '{"process":"proc:main:sha256:cc","screen":"tv"}' }] }), "proc:main:sha256:cc")
  // The negative boundary — each stays a block and faces as itself:
  // extra keys beyond the husk,
  assert.equal(slotProcessOf({ role: "assistant", parts: [{ kind: "text", text: '{"process":"proc:main:sha256:cc","note":"x"}' }] }), undefined)
  // prose around the JSON (a page whose words merely contain a reference),
  assert.equal(slotProcessOf({ role: "assistant", parts: [{ kind: "text", text: 'see {"process":"proc:main:sha256:cc"}' }] }), undefined)
  // a second part beside the text (the husk reads only when it stands alone),
  assert.equal(
    slotProcessOf({ role: "assistant", parts: [{ kind: "text", text: '{"process":"proc:main:sha256:cc"}' }, { kind: "text", text: "more" }] }),
    undefined,
  )
  // and a reference that is not one.
  assert.equal(slotProcessOf({ role: "assistant", parts: [{ kind: "text", text: '{"process":"not-a-process"}' }] }), undefined)
})

test("docs/LIVE.md: streamOf carries the page's stream door verbatim — one entry when it stands, none when it does not", async () => {
  const { streamOf } = await import("../../clients/glass/src/panes.ts")
  const bare = streamOf("h", "line-1", { head: "h", processes: [] })
  assert.deepEqual(bare, [])
  const held = streamOf("h", "line-1", {
    head: "h",
    processes: [],
    stream: { url: "http://127.0.0.1:1/stream/tok", label: "h", connected: true },
  })
  assert.deepEqual(held, [{ head: "h", line: "line-1", url: "http://127.0.0.1:1/stream/tok", label: "h", connected: true }])
})

test("§12.8 THE TAB IS THE EYE'S CLOSE: a slot stands while its tab does — a switch keeps it, a close extinguishes it, a foreign offer never slots", () => {
  const ours: LiveViewEntry = {
    head: "main",
    line: "l1",
    process: "proc:main:sha256:aa",
    url: "http://m/attach/x",
    title: "Browser",
    raise: true,
    transport: "attach",
    attach: { offer: "desktop-pane", hostConnected: false, driverConnected: false },
  }
  const foreign: LiveViewEntry = { ...ours, process: "proc:main:sha256:bb", url: "http://m/attach/y", attach: { offer: "other-pane", hostConnected: false, driverConnected: false } }
  const tab: Pane = { kind: "live-view", process: ours.process }
  const otherTab: Pane = { kind: "head", head: "workers/a" }
  assert.deepEqual(
    slotViewsOf([ours, foreign], [tab, otherTab], "desktop-pane").map((view) => view.process),
    [ours.process],
    "the slot follows the open tab; a foreign offer never slots here",
  )
  // switching the ACTIVE tab is not closing — the tab still stands, the slot lives (audio intact)
  assert.equal(slotViewsOf([ours], [tab], "desktop-pane").length, 1)
  // closing the tab removes it from the arrangement — the slot dies with it, like a real browser tab
  assert.equal(slotViewsOf([ours], [otherTab], "desktop-pane").length, 0, "a closed tab extinguishes the guest — YouTube once kept playing behind a closed chip")
  assert.equal(slotViewsOf([ours], [], "desktop-pane").length, 0)
})
