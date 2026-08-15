import { isObject, type JsonValue } from "../../../server/wire.ts"

/**
 * GLASS-LOCAL UI STATE: what the user arranged — which head stands in
 * the center, which docks are open and how wide, which sections are
 * folded, the drafts not yet sent. Strictly presentation memory: the
 * machine records none of it (no `ui/*` store keys — the fold stays
 * the one truth about what is SHOWN, §12.4), and losing it loses an
 * arrangement, never a fact. The reader is charitable (§17 in
 * spirit): garbage, a stale version or a foreign shape falls back to
 * defaults field by field — the reader mends, the writer stays plain.
 *
 * The machine is the SSOT of what is shown (§5.13): the arrangement's
 * machine-referencing half — the center head, the panes — belongs to
 * ONE record line and dies with it (`rebindLine`); only the eye's own
 * preferences (theme, widths, folds) outlive a
 * reset.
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
  /** What the center SHOWS: the selected head's conversation, or the
   * machine's whole record (§10.6 — the graph door's surface). */
  view: "head" | "graph"
  /** The aux dock's panes as plain JSON — panes.ts reads them
   * charitably, so a foreign pane drops alone. */
  panes: readonly JsonValue[]
  /** The active pane's id, "" when none. */
  active: string
  /** §10.6: the export tray's gathered roots — block ids of THIS line,
   * kept across a reload; a reset machine drops them with everything
   * that names the dead line. */
  exportRoots: readonly string[]
  /** The appearance: follow the system, or pin one sky. */
  theme: "system" | "light" | "dark"
  /** §5.13: the record line this arrangement references — "" until the
   * first /heads answer binds it. */
  line: string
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
  view: "head",
  panes: [],
  active: "",
  exportRoots: [],
  theme: "system",
  line: "",
}

/** §5.13: the machine is the SSOT of what is shown. The /heads answer
 * BINDS the arrangement to its record line, and binding NEVER adopts
 * references: the machine-referencing half (the center head, the
 * panes) stands only under the exact line that made it — a different
 * line means the machine was reset, and an arrangement that cannot
 * prove its line ("" too) holds nobody's references (a glass once
 * adopted a pre-line arrangement whole and a reset machine wore the
 * dead line's panes). The eye's own preferences (theme, dock widths,
 * folds) are nobody's record and stand. */
export const rebindLine = (state: UiState, line: string): UiState => {
  if (line === "" || state.line === line) return state
  return {
    ...state,
    line,
    center: DEFAULT_UI_STATE.center,
    panes: DEFAULT_UI_STATE.panes,
    active: DEFAULT_UI_STATE.active,
    exportRoots: DEFAULT_UI_STATE.exportRoots,
    aux: { ...state.aux, open: false },
  }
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
  const exportRoots = parsed["exportRoots"]
  return {
    nav: readDock(parsed["nav"], DEFAULT_UI_STATE.nav),
    aux: readDock(parsed["aux"], DEFAULT_UI_STATE.aux),
    folded: Array.isArray(folded) ? folded.filter((name): name is string => typeof name === "string") : DEFAULT_UI_STATE.folded,
    center: typeof parsed["center"] === "string" && parsed["center"] !== "" ? parsed["center"] : DEFAULT_UI_STATE.center,
    view: parsed["view"] === "graph" ? "graph" : DEFAULT_UI_STATE.view,
    panes: Array.isArray(panes) ? panes.filter(isObject) : DEFAULT_UI_STATE.panes,
    active: typeof parsed["active"] === "string" ? parsed["active"] : DEFAULT_UI_STATE.active,
    exportRoots: Array.isArray(exportRoots)
      ? exportRoots.filter((root): root is string => typeof root === "string" && root.startsWith("sha256:"))
      : DEFAULT_UI_STATE.exportRoots,
    theme: parsed["theme"] === "light" || parsed["theme"] === "dark" ? parsed["theme"] : DEFAULT_UI_STATE.theme,
    line: typeof parsed["line"] === "string" ? parsed["line"] : DEFAULT_UI_STATE.line,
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
