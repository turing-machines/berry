import { DOCK_MIN_WIDTH } from "./ui-state.ts"

export const CENTER_MIN_WIDTH = 480
export const SNAP_CLOSE_PX = 40
export const SPLITTER_HIT_WIDTH = 9
export const KEYBOARD_STEP_PX = 16

export type DragResolution = Readonly<{ kind: "size"; width: number }> | Readonly<{ kind: "close" }>

export const dockWidthCap = (container: number): number => Math.max(DOCK_MIN_WIDTH, container - CENTER_MIN_WIDTH)
export const settleWidth = (width: number, container: number): number =>
  Math.round(Math.min(dockWidthCap(container), Math.max(DOCK_MIN_WIDTH, width)))

export const resolveDrag = (startWidth: number, delta: number, container: number): DragResolution => {
  const raw = startWidth + delta
  return raw < DOCK_MIN_WIDTH - SNAP_CLOSE_PX ? { kind: "close" } : { kind: "size", width: settleWidth(raw, container) }
}
