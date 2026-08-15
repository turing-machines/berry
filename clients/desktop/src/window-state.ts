/**
 * WINDOW STATE — where the shell's one window stood: bounds and the
 * maximized fact, persisted in userData and restored at launch. An
 * eye preference like the glass's dock widths: bound to no record
 * line, surviving resets. The reader is charitable and BOUNDED —
 * a garbage rectangle must not open the window off every display
 * (main.ts clamps against the actual screen at restore). Pure — the
 * fs lives in main.ts.
 */

export type WindowState = Readonly<{ x?: number; y?: number; width: number; height: number; maximized: boolean }>

export const DEFAULT_WINDOW_STATE: WindowState = { width: 1280, height: 860, maximized: false }

const MIN_SIZE = 320
const MAX_SIZE = 32768

const finiteInt = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? Math.round(value) : undefined)

export const readWindowState = (text: string | null): WindowState => {
  if (text === null) return DEFAULT_WINDOW_STATE
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return DEFAULT_WINDOW_STATE
  }
  if (typeof parsed !== "object" || parsed === null || (parsed as { v?: unknown }).v !== 1) return DEFAULT_WINDOW_STATE
  const held = parsed as { x?: unknown; y?: unknown; width?: unknown; height?: unknown; maximized?: unknown }
  const width = finiteInt(held.width)
  const height = finiteInt(held.height)
  if (width === undefined || height === undefined || width < MIN_SIZE || height < MIN_SIZE || width > MAX_SIZE || height > MAX_SIZE) {
    return DEFAULT_WINDOW_STATE
  }
  const x = finiteInt(held.x)
  const y = finiteInt(held.y)
  return {
    ...(x === undefined || Math.abs(x) > MAX_SIZE ? {} : { x }),
    ...(y === undefined || Math.abs(y) > MAX_SIZE ? {} : { y }),
    width,
    height,
    maximized: held.maximized === true,
  }
}

export const writeWindowState = (state: WindowState): string => JSON.stringify({ v: 1, ...state })
