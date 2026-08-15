import { test } from "node:test"
import assert from "node:assert/strict"
import { DEFAULT_UI_STATE, DOCK_MAX_WIDTH, DOCK_MIN_WIDTH, readUiState, rebindLine, writeUiState } from "../../clients/glass/src/ui-state.ts"

/** Glass-local UI state: the reader is charitable — any text in, a
 * whole UiState out. Losing the stored arrangement loses a
 * preference, never a fact, so garbage falls back field by field
 * instead of wedging the layout. */

test("the reader answers defaults for nothing, garbage and foreign versions", () => {
  assert.deepEqual(readUiState(null), DEFAULT_UI_STATE)
  assert.deepEqual(readUiState("not json {"), DEFAULT_UI_STATE)
  assert.deepEqual(readUiState(JSON.stringify({ v: 99, nav: { open: false, width: 500 } })), DEFAULT_UI_STATE)
  assert.deepEqual(readUiState(JSON.stringify([1, 2, 3])), DEFAULT_UI_STATE)
})

test("a written state reads back whole", () => {
  const arranged = {
    nav: { open: false, width: 320 },
    aux: { open: true, width: 480 },
    folded: ["surfaces"],
    center: "workers/a",
    view: "graph" as const,
    panes: [{ kind: "head", head: "workers/a" }],
    active: "head:workers/a",
    exportRoots: [`sha256:${"a".repeat(64)}`],
    theme: "dark" as const,
    line: "l1",
  }
  assert.deepEqual(readUiState(writeUiState(arranged)), arranged)
})

test("§5.13 the arrangement binds to its record line — binding NEVER adopts references, a reset drops them, preferences stand", () => {
  const bound = rebindLine(DEFAULT_UI_STATE, "l1")
  assert.deepEqual(bound, { ...DEFAULT_UI_STATE, line: "l1" }) // an empty arrangement binds clean
  const arranged = {
    ...bound,
    nav: { open: false, width: 320 },
    aux: { open: true, width: 480 },
    folded: ["surfaces"],
    center: "workers/a",
    view: "graph" as const,
    panes: [{ kind: "head", head: "workers/a" }],
    active: "head:workers/a",
    exportRoots: [`sha256:${"a".repeat(64)}`],
    theme: "dark" as const,
  }
  assert.equal(rebindLine(arranged, "l1"), arranged) // the same line keeps the arrangement
  assert.equal(rebindLine(arranged, ""), arranged) // an unnamed line never rebinds
  const reset = rebindLine(arranged, "l2")
  assert.equal(reset.line, "l2")
  // the machine-referencing half drops: those names lived on a dead line
  assert.equal(reset.center, "main")
  assert.deepEqual(reset.panes, [])
  assert.equal(reset.active, "")
  assert.deepEqual(reset.exportRoots, []) // gathered roots named the dead line
  assert.equal(reset.aux.open, false) // no panes — the dock closes
  // the eye's own preferences are nobody's record and stand
  assert.equal(reset.aux.width, 480)
  assert.equal(reset.theme, "dark")
  assert.deepEqual(reset.folded, ["surfaces"])
  assert.deepEqual(reset.nav, { open: false, width: 320 })
  // an arrangement that cannot prove its line ("" — pre-line storage)
  // holds nobody's references: binding wipes them too, never adopts —
  // a glass once adopted such an arrangement whole and a reset
  // machine wore the dead line's panes
  const unproven = { ...arranged, line: "" }
  const claimed = rebindLine(unproven, "l3")
  assert.equal(claimed.line, "l3")
  assert.deepEqual(claimed.panes, [])
  assert.equal(claimed.center, "main")
  assert.equal(claimed.theme, "dark") // the eye's preferences still stand
})

test("each broken field falls back alone — the rest of the arrangement survives", () => {
  const read = readUiState(
    JSON.stringify({
      v: 1,
      nav: { open: "yes", width: 320 },
      aux: { open: true, width: "wide" },
      folded: ["heads", 7, null],
      center: "",
      panes: [{ kind: "head", head: "workers/a" }, "garbage", 7],
      exportRoots: [`sha256:${"b".repeat(64)}`, "not-a-digest", 9],
    }),
  )
  assert.deepEqual(read.nav, { open: DEFAULT_UI_STATE.nav.open, width: 320 })
  assert.deepEqual(read.aux, { open: true, width: DEFAULT_UI_STATE.aux.width })
  assert.deepEqual(read.folded, ["heads"])
  assert.equal(read.center, "main")
  assert.deepEqual(read.panes, [{ kind: "head", head: "workers/a" }])
  assert.deepEqual(read.exportRoots, [`sha256:${"b".repeat(64)}`]) // junk roots drop alone
})

test("a width outside the dock bounds reads as the default — garbage must not wedge the layout shut", () => {
  const narrow = readUiState(JSON.stringify({ v: 1, nav: { open: true, width: DOCK_MIN_WIDTH - 1 } }))
  assert.equal(narrow.nav.width, DEFAULT_UI_STATE.nav.width)
  const vast = readUiState(JSON.stringify({ v: 1, aux: { open: true, width: DOCK_MAX_WIDTH + 1 } }))
  assert.equal(vast.aux.width, DEFAULT_UI_STATE.aux.width)
  const bounded = readUiState(JSON.stringify({ v: 1, nav: { open: true, width: 333.4 } }))
  assert.equal(bounded.nav.width, 333)
})
