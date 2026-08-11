import { isObject, type JsonValue } from "../../server/wire.ts"

/**
 * GLASS-LOCAL UI STATE: what the user arranged — which head stands in
 * the center, which docks are open and how wide, which sections are
 * folded, the drafts not yet sent. Strictly presentation memory: the
 * machine records none of it (no `ui/*` store keys — the fold stays
 * the one truth about what is SHOWN, §12.4), and losing it loses an
 * arrangement, never a fact. The reader is charitable (§17 in
 * spirit): garbage, a stale version or a foreign shape falls back to
 * defaults field by field — the reader mends, the writer stays plain.
 */
export type DockUiState = Readonly<{ open: boolean; width: number }>

export type UiState = Readonly<{
  /** The navigator dock (leading side). */
  nav: DockUiState
  /** The aux dock (trailing side). */
  aux: DockUiState
  /** Folded navigator sections, by section name. */
  folded: readonly string[]
  /** The head standing in the center surface. */
  center: string
  /** The aux dock's panes as plain JSON — panes.ts reads them
   * charitably, so a foreign pane drops alone. */
  panes: readonly JsonValue[]
  /** The active pane's id, "" when none. */
  active: string
  /** The feed's reading: true shows the work (tool steps); false folds
   * it to messages and evidence — failures stay visible either way. */
  work: boolean
  /** The appearance: follow the system, or pin one sky. */
  theme: "system" | "light" | "dark"
}>

/** Dock width bounds for STORAGE sanity: a persisted width outside
 * them reads as the default — a garbage width must not wedge the
 * layout shut. The live drag has no fixed cap (splitter.ts: the dock
 * grows until the center hits its minimum); the ceiling here only
 * rejects absurdity beyond any real glass, and settleWidth clamps the
 * rest against the actual container. */
export const DOCK_MIN_WIDTH = 280
export const DOCK_MAX_WIDTH = 3840

export const DEFAULT_UI_STATE: UiState = {
  nav: { open: true, width: 300 },
  aux: { open: false, width: 400 },
  folded: [],
  center: "main",
  panes: [],
  active: "",
  work: true,
  theme: "system",
}

const readDock = (value: JsonValue | undefined, fallback: DockUiState): DockUiState => {
  if (!isObject(value)) return fallback
  const width = value["width"]
  return {
    open: typeof value["open"] === "boolean" ? value["open"] : fallback.open,
    width: typeof width === "number" && width >= DOCK_MIN_WIDTH && width <= DOCK_MAX_WIDTH ? Math.round(width) : fallback.width,
  }
}

/** The charitable reader: any text in, a whole UiState out. */
export const readUiState = (text: string | null): UiState => {
  if (text === null) return DEFAULT_UI_STATE
  let parsed: JsonValue
  try {
    parsed = JSON.parse(text) as JsonValue
  } catch {
    return DEFAULT_UI_STATE
  }
  if (!isObject(parsed) || parsed["v"] !== 1) return DEFAULT_UI_STATE
  const folded = parsed["folded"]
  const panes = parsed["panes"]
  return {
    nav: readDock(parsed["nav"], DEFAULT_UI_STATE.nav),
    aux: readDock(parsed["aux"], DEFAULT_UI_STATE.aux),
    folded: Array.isArray(folded) ? folded.filter((name): name is string => typeof name === "string") : DEFAULT_UI_STATE.folded,
    center: typeof parsed["center"] === "string" && parsed["center"] !== "" ? parsed["center"] : DEFAULT_UI_STATE.center,
    panes: Array.isArray(panes) ? panes.filter(isObject) : DEFAULT_UI_STATE.panes,
    active: typeof parsed["active"] === "string" ? parsed["active"] : DEFAULT_UI_STATE.active,
    work: typeof parsed["work"] === "boolean" ? parsed["work"] : DEFAULT_UI_STATE.work,
    theme: parsed["theme"] === "light" || parsed["theme"] === "dark" ? parsed["theme"] : DEFAULT_UI_STATE.theme,
  }
}

export const writeUiState = (state: UiState): string => JSON.stringify({ v: 1, ...state })

/** Web persists in localStorage; a platform without it keeps the
 * arrangement for the session only — same reader, same writer. */
type TextStore = Readonly<{ read: () => string | null; write: (text: string) => void }>

const STORAGE_KEY = "berry.ui"

const textStore = (): TextStore => {
  const scope = globalThis as { localStorage?: { getItem: (key: string) => string | null; setItem: (key: string, value: string) => void } }
  const local = scope.localStorage
  if (local !== undefined) {
    return {
      read: () => {
        try {
          return local.getItem(STORAGE_KEY)
        } catch {
          return null
        }
      },
      write: (text) => {
        try {
          local.setItem(STORAGE_KEY, text)
        } catch {
          // a full or forbidden storage loses persistence, never the surface
        }
      },
    }
  }
  let held: string | null = null
  return {
    read: () => held,
    write: (text) => {
      held = text
    },
  }
}

const store = textStore()

const SAVE_DELAY_MS = 300

let pending: ReturnType<typeof setTimeout> | undefined
let latest: UiState | undefined

export const loadUiState = (): UiState => readUiState(store.read())

/** Saves coalesce: a drag emits dozens of widths, the store sees one. */
export const saveUiState = (state: UiState): void => {
  latest = state
  if (pending !== undefined) return
  pending = setTimeout(() => {
    pending = undefined
    if (latest !== undefined) store.write(writeUiState(latest))
  }, SAVE_DELAY_MS)
}
