import { test } from "node:test"
import assert from "node:assert/strict"
import {
  closePane,
  EMPTY_ARRANGEMENT,
  facesOf,
  freshFaces,
  jsonOfPane,
  openBlockPane,
  openPane,
  paneId,
  paneOfJson,
  screensOf,
  type Pane,
} from "../../app/src/panes.ts"

/** The pane model: what stands beside the conversation, as pure
 * values — opening, closing, focus hand-off and the charitable JSON
 * round-trip witness without a browser. */

const headPane: Pane = { kind: "head", head: "workers/a" }
const namePane: Pane = { kind: "name", head: "main", key: "screen/dash" }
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

test("§12.4: screensOf folds a store's screen/* keys into named faces carrying their owning head", () => {
  const names = screensOf("main", [
    { key: "notes/plan", block: "sha256:pp" },
    { key: "screen/dash", block: "sha256:dd" },
    { key: "screen/report", block: "sha256:rr" },
  ])
  assert.deepEqual(names, [
    { head: "main", key: "screen/dash", name: "dash", block: "sha256:dd" },
    { head: "main", key: "screen/report", name: "report", block: "sha256:rr" },
  ])
})

test("machine.md's promise: a LIVE naming raises — and a revision raises again; the baseline (history) never does", () => {
  const dash = { head: "main", key: "screen/dash", name: "dash", block: "sha256:d1" }
  const baseline = facesOf([dash])
  // history: the same face is not fresh against its own baseline
  assert.deepEqual(freshFaces(baseline, [dash]), [])
  // a live naming: a NEW name raises
  const report = { head: "main", key: "screen/report", name: "report", block: "sha256:r1" }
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
      read: "/screen?block=sha256:bb&face=source",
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
