import { DOCK_MIN_WIDTH } from "./ui-state.ts"

/**
 * THE DRAG, resolved as one pure decision: pointer math in, the dock's
 * next state out. The component owns capture and cursors; every rule a
 * user feels — the clamp, the squeeze, the snap-close — lives here and
 * witnesses without a browser.
 *
 * Bounds: a dock grows as far as the user pulls it — no fixed cap,
 * only what leaves the center its minimum; it never shrinks below
 * DOCK_MIN_WIDTH by dragging — pulling more than SNAP_CLOSE_PX past
 * the minimum closes it instead, the macOS sidebar gesture. Closing
 * is the only state change a drag can make: reopening is the shell's
 * own affordance.
 */
export const CENTER_MIN_WIDTH = 480
export const SNAP_CLOSE_PX = 40
export const SPLITTER_HIT_WIDTH = 9
export const KEYBOARD_STEP_PX = 16

export type DragResolution = Readonly<{ kind: "size"; width: number }> | Readonly<{ kind: "close" }>

/** The widest a dock may stand inside `container`: everything but the
 * center's minimum; never below the dock minimum, so a narrow window
 * yields a legal (if tight) split until the shell swaps to an overlay. */
export const dockWidthCap = (container: number): number => Math.max(DOCK_MIN_WIDTH, container - CENTER_MIN_WIDTH)

/** One drag step: `delta` is pixels moved toward GROWING the dock —
 * the component turns pointer motion into it (the dock stands trailing:
 * leftward grows) before calling. */
export const resolveDrag = (startWidth: number, delta: number, container: number): DragResolution => {
  const raw = startWidth + delta
  if (raw < DOCK_MIN_WIDTH - SNAP_CLOSE_PX) return { kind: "close" }
  return { kind: "size", width: Math.round(Math.min(dockWidthCap(container), Math.max(DOCK_MIN_WIDTH, raw))) }
}

/** A persisted or restored width re-enters the current container
 * through the same bounds — a stale width from a wider window must not
 * crush the center. */
export const settleWidth = (width: number, container: number): number =>
  Math.round(Math.min(dockWidthCap(container), Math.max(DOCK_MIN_WIDTH, width)))
