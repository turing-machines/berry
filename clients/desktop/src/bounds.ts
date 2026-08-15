import type { PaneBounds } from "../../packages/shell-api/shell-api.ts"

/** The pane rectangle the renderer reports, made safe for the
 * compositor: finite, integral, non-negative, and never absurd — a
 * malformed rect from a compromised renderer must not become a
 * window-sized overlay or a negative-space crash. */
export const clampBounds = (raw: unknown): PaneBounds | undefined => {
  if (typeof raw !== "object" || raw === null) return undefined
  const held = raw as { x?: unknown; y?: unknown; width?: unknown; height?: unknown }
  const numbers = [held.x, held.y, held.width, held.height]
  if (!numbers.every((value) => typeof value === "number" && Number.isFinite(value))) return undefined
  const x = Math.max(0, Math.floor(held.x as number))
  const y = Math.max(0, Math.floor(held.y as number))
  const width = Math.min(16384, Math.max(0, Math.floor(held.width as number)))
  const height = Math.min(16384, Math.max(0, Math.floor(held.height as number)))
  return { x, y, width, height }
}
