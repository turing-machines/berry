import { coalescedStore } from "./coalesced-store.ts"

/**
 * GLASS-LOCAL UI STATE, the legacy's law: what the user arranged — the
 * aux dock's visibility and width, the pinned sky, the machine's
 * address. Strictly presentation memory: the machine records none of
 * it, and losing it loses an arrangement, never a fact. The reader is
 * charitable: garbage, a stale version or a foreign shape falls back
 * to defaults field by field — the reader hints, the writer stays
 * plain.
 */
export type DockUiState = Readonly<{ open: boolean; width: number }>

/** The aux dock's pane as plain JSON, the legacy's law: the SLOT's
 * content survives a reload with the arrangement — a media pane holds
 * refs (block + the name the sender gave), never derived entries, so
 * the render rebuilds against the live page. A foreign shape drops
 * alone; the fold leaves the content standing for the next raise. */
export type PaneJson =
  | Readonly<{ kind: "state" }>
  | Readonly<{ kind: "media"; refs: readonly Readonly<{ block: string; name?: string }>[]; index: number }>

export type UiState = Readonly<{
  /** The aux dock (trailing side). */
  aux: DockUiState
  /** The dock's standing pane; null means the slot is empty. */
  pane: PaneJson | null
  /** The appearance: follow the system, or pin one sky. */
  theme: "system" | "light" | "dark"
  /** The machine's door this glass speaks to; "" means the default. */
  server: string
}>

/** Dock width bounds for STORAGE sanity: a persisted width outside
 * them reads as the default — a garbage width must not wedge the
 * layout shut. The live drag has no fixed cap (splitter.ts: the dock
 * grows until the center hits its minimum), and settleWidth clamps
 * the rest against the actual container. */
export const DOCK_MIN_WIDTH = 280
export const DOCK_MAX_WIDTH = 3840

export const DEFAULT_UI_STATE: UiState = {
  aux: { open: false, width: 400 },
  pane: null,
  theme: "system",
  server: "",
}

const isRecord = (value: unknown): value is { readonly [key: string]: unknown } =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const readPane = (value: unknown): PaneJson | null => {
  if (!isRecord(value)) return null
  if (value["kind"] === "state") return { kind: "state" }
  if (value["kind"] !== "media" || !Array.isArray(value["refs"])) return null
  const refs = value["refs"].flatMap((held) => {
    if (!isRecord(held) || typeof held["block"] !== "string" || !held["block"].startsWith("sha256:")) return []
    return [{ block: held["block"], ...(typeof held["name"] === "string" ? { name: held["name"] } : {}) }]
  })
  if (refs.length === 0) return null
  const index = value["index"]
  return { kind: "media", refs, index: typeof index === "number" ? Math.min(Math.max(0, Math.round(index)), refs.length - 1) : 0 }
}

const readDock = (value: unknown, fallback: DockUiState): DockUiState => {
  if (!isRecord(value)) return fallback
  const width = value["width"]
  return {
    open: typeof value["open"] === "boolean" ? value["open"] : fallback.open,
    width: typeof width === "number" && width >= DOCK_MIN_WIDTH && width <= DOCK_MAX_WIDTH ? Math.round(width) : fallback.width,
  }
}

/** The charitable reader: any text in, a whole UiState out. */
export const readUiState = (text: string | null): UiState => {
  if (text === null) return DEFAULT_UI_STATE
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return DEFAULT_UI_STATE
  }
  if (!isRecord(parsed) || parsed["v"] !== 1) return DEFAULT_UI_STATE
  return {
    aux: readDock(parsed["aux"], DEFAULT_UI_STATE.aux),
    pane: readPane(parsed["pane"]),
    theme: parsed["theme"] === "light" || parsed["theme"] === "dark" ? parsed["theme"] : DEFAULT_UI_STATE.theme,
    server: typeof parsed["server"] === "string" ? parsed["server"] : DEFAULT_UI_STATE.server,
  }
}

export const writeUiState = (state: UiState): string => JSON.stringify({ v: 1, ...state })

const STORAGE_KEY = "berry.ui"

const store = coalescedStore<UiState>(STORAGE_KEY, readUiState, writeUiState)

export const loadUiState = (): UiState => store.held()

/** Saves coalesce: a drag emits dozens of widths, the store sees one. */
export const saveUiState = (state: UiState): void => store.save(state)
