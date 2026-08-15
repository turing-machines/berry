import { test } from "node:test"
import assert from "node:assert/strict"
import { CENTER_MIN_WIDTH, dockWidthCap, resolveDrag, settleWidth, SNAP_CLOSE_PX } from "../../clients/glass/src/splitter.ts"
import { DOCK_MIN_WIDTH } from "../../clients/glass/src/ui-state.ts"

/** The splitter's feel as pure law: clamp, squeeze and snap-close
 * resolve from pointer math alone, witnessed without a browser. */

test("a drag has no fixed cap — the dock grows until the center hits its minimum, and never shrinks under its own", () => {
  const wide = 2000
  assert.deepEqual(resolveDrag(400, 10_000, wide), { kind: "size", width: wide - CENTER_MIN_WIDTH })
  assert.deepEqual(resolveDrag(400, -(400 - DOCK_MIN_WIDTH) - SNAP_CLOSE_PX, wide), { kind: "size", width: DOCK_MIN_WIDTH })
})

test("pulling past the minimum by more than the snap threshold closes the dock — the macOS sidebar gesture", () => {
  assert.deepEqual(resolveDrag(DOCK_MIN_WIDTH, -(SNAP_CLOSE_PX + 1), 2000), { kind: "close" })
  assert.deepEqual(resolveDrag(DOCK_MIN_WIDTH, -SNAP_CLOSE_PX, 2000), { kind: "size", width: DOCK_MIN_WIDTH })
})

test("the center keeps its minimum — a narrow container caps the dock below its own maximum", () => {
  const container = CENTER_MIN_WIDTH + 350
  assert.equal(dockWidthCap(container), 350)
  assert.deepEqual(resolveDrag(300, 10_000, container), { kind: "size", width: 350 })
})

test("a container too narrow for both minimums still yields a legal dock width, never a negative or zero", () => {
  assert.equal(dockWidthCap(500), DOCK_MIN_WIDTH)
  assert.deepEqual(resolveDrag(400, 0, 500), { kind: "size", width: DOCK_MIN_WIDTH })
})

test("a persisted width re-enters the current container through the same bounds", () => {
  assert.equal(settleWidth(1500, CENTER_MIN_WIDTH + 300), 300)
  assert.equal(settleWidth(100, 2000), DOCK_MIN_WIDTH)
  assert.equal(settleWidth(1200, 2000), 1200)
})
