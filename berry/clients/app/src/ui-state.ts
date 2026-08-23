import type { MediaRef } from "./api.ts"
import { coalescedStore } from "./coalesced-store.ts"
import { recordOf } from "./record.ts"

/**
 * CLIENT-LOCAL UI STATE, the legacy's law: what the user arranged — the
 * aux dock's visibility and width, the pinned color scheme, the machine's
 * address. Strictly presentation memory: the machine records none of
 * it, and losing it loses an arrangement, never a fact. The reader is
 * tolerant: garbage, a stale version or a foreign shape falls back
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
  | Readonly<{ kind: "media"; refs: readonly MediaRef[]; index: number }>
  /** THE SIGHT: a context's compiled view (GET /compile) — `process`
   * names a saved image, absent means the register file's own; `label`
   * is the eye's caption. The image may be consumed by a reload's time:
   * the panel states the miss, the arrangement stands. */
  | Readonly<{ kind: "sight"; process?: string; label: string }>
  /** THE CONTEXT PANE: one context's thread beside the document (the
   * era's threads over the one chain) — `key` is the context's
   * attribution key (its spawn call's address, or "base"), `label` the
   * eye's caption. A dead key renders an empty thread; the arrangement
   * stands. */
  | Readonly<{ kind: "context"; key: string; label: string }>
  /** THE RECORD PANE: persisted state carries the canonical full address.
   * Abbreviations are tape-local display policy and never durable UI state. */
  | Readonly<{ kind: "record"; address: string }>

/** THE DOCK'S HISTORY, the browser's law: every content that takes the
 * slot is a page; opening pushes the standing page behind, back and
 * forward walk the stack — a reader follows addresses as links through
 * the records and returns the way it came. Bounded; the fold (✕) and a
 * rebound line drop it with the pane. */
export type PaneHistory = Readonly<{ back: readonly PaneJson[]; forward: readonly PaneJson[] }>

export type UiState = Readonly<{
  /** The aux dock (trailing side). */
  aux: DockUiState
  /** The dock's standing pane; null means the slot is empty. */
  pane: PaneJson | null
  /** The pages behind and ahead of the standing pane. */
  history: PaneHistory
  /** The appearance: follow the system, or pin one color scheme. */
  theme: "system" | "light" | "dark"
  /** The machine's endpoint this client speaks to; "" means the default. */
  server: string
  /** §5.13: the record line this arrangement references — "" until the
   * first page binds it. */
  machineId: string
}>

/** Dock width bounds for STORAGE sanity: a persisted width outside
 * them reads as the default — a garbage width must not wedge the
 * layout shut. The live drag has no fixed cap (splitter.ts: the dock
 * grows until the center hits its minimum), and settleWidth clamps
 * the rest against the actual container. */
export const DOCK_MIN_WIDTH = 280
export const DOCK_MAX_WIDTH = 3840

/** How many pages the dock remembers behind the standing one. */
export const HISTORY_CAP = 64

const NO_HISTORY: PaneHistory = { back: [], forward: [] }

export const DEFAULT_UI_STATE: UiState = {
  aux: { open: false, width: 400 },
  pane: null,
  history: NO_HISTORY,
  theme: "system",
  server: "",
  machineId: "",
}

/** §5.13: the machine is the SSOT of what is shown — the page BINDS the
 * arrangement to its record line, and a DIFFERENT line means the
 * machine was reset: everything that references the dead line (the
 * pane, its visibility) drops; the eye's own preferences (theme, the
 * width, the address) are nobody's record and stand. */
export const rebindMachine = (state: UiState, machineId: string): UiState => (machineId === "" || state.machineId === machineId ? state : withoutPane({ ...state, machineId }))

/** The slot's two moves, stated once: content TAKES the slot and the
 * dock opens on it; the slot EMPTIES and the dock folds — closing removes
 * the content whole, never hides it (a zero-sized living element keeps
 * its video playing). The ✕, ⌘J, the header buttons and a rebound line
 * all move the slot through here. */
export const withPane = (state: UiState, pane: PaneJson): UiState => {
  const standing = state.aux.open ? state.pane : null
  if (standing !== null && samePane(standing, pane)) return { ...state, pane, aux: { ...state.aux, open: true } } // the same page again is no move
  const back = standing === null ? state.history.back : [...state.history.back, standing].slice(-HISTORY_CAP)
  return { ...state, pane, aux: { ...state.aux, open: true }, history: { back, forward: [] } }
}
export const withoutPane = (state: UiState): UiState => ({ ...state, pane: null, aux: { ...state.aux, open: false }, history: NO_HISTORY })

/** Back and forward — the browser's two moves over the dock's pages: the standing page steps onto the other stack, the
 * nearest page of the walked stack takes the slot; nothing to walk to is no move. */
export const backPane = (state: UiState): UiState => {
  const target = state.history.back.at(-1)
  if (target === undefined) return state
  return {
    ...state,
    pane: target,
    aux: { ...state.aux, open: true },
    history: { back: state.history.back.slice(0, -1), forward: state.pane === null ? state.history.forward : [state.pane, ...state.history.forward].slice(0, HISTORY_CAP) },
  }
}
export const forwardPane = (state: UiState): UiState => {
  const target = state.history.forward[0]
  if (target === undefined) return state
  return {
    ...state,
    pane: target,
    aux: { ...state.aux, open: true },
    history: { back: state.pane === null ? state.history.back : [...state.history.back, state.pane].slice(-HISTORY_CAP), forward: state.history.forward.slice(1) },
  }
}

const samePane = (a: PaneJson, b: PaneJson): boolean => JSON.stringify(a) === JSON.stringify(b)

const readPane = (raw: unknown): PaneJson | null => {
  const value = recordOf(raw)
  if (value === undefined) return null
  if (value["kind"] === "state") return { kind: "state" }
  if (value["kind"] === "sight") {
    const process = value["process"]
    const label = value["label"]
    if (typeof label !== "string" || label === "") return null
    if (process !== undefined && (typeof process !== "string" || !process.startsWith("sha256:"))) return null
    return { kind: "sight", ...(process === undefined ? {} : { process }), label }
  }
  if (value["kind"] === "context") {
    const key = value["key"]
    const label = value["label"]
    if (typeof key !== "string" || key === "" || typeof label !== "string" || label === "") return null
    return { kind: "context", key, label }
  }
  if (value["kind"] === "record") {
    const address = value["address"]
    if (typeof address !== "string" || !/^sha256:[0-9a-f]{64}$/.test(address)) return null
    return { kind: "record", address }
  }
  if (value["kind"] !== "media" || !Array.isArray(value["refs"])) return null
  const refs = value["refs"].flatMap((item) => {
    // a ref is either notation of "where the payload is": a sha256:…
    // address (pinned bytes) or a disk/… path (the stored file)
    const held = recordOf(item)
    if (held === undefined || typeof held["block"] !== "string" || !(held["block"].startsWith("sha256:") || held["block"].startsWith("disk/"))) return []
    return [{ block: held["block"], ...(typeof held["name"] === "string" ? { name: held["name"] } : {}) }]
  })
  if (refs.length === 0) return null
  const index = value["index"]
  return { kind: "media", refs, index: typeof index === "number" ? Math.min(Math.max(0, Math.round(index)), refs.length - 1) : 0 }
}

const readHistory = (raw: unknown): PaneHistory => {
  const value = recordOf(raw)
  if (value === undefined) return NO_HISTORY
  const pages = (held: unknown): readonly PaneJson[] => (Array.isArray(held) ? held.flatMap((item) => readPane(item) ?? []) : [])
  return { back: pages(value["back"]).slice(-HISTORY_CAP), forward: pages(value["forward"]).slice(0, HISTORY_CAP) }
}

const readDock = (raw: unknown, fallback: DockUiState): DockUiState => {
  const value = recordOf(raw)
  if (value === undefined) return fallback
  const width = value["width"]
  return {
    open: typeof value["open"] === "boolean" ? value["open"] : fallback.open,
    width: typeof width === "number" && width >= DOCK_MIN_WIDTH && width <= DOCK_MAX_WIDTH ? Math.round(width) : fallback.width,
  }
}

/** The tolerant reader: any text in, a whole UiState out. */
export const readUiState = (text: string | null): UiState => {
  if (text === null) return DEFAULT_UI_STATE
  let parsed: Readonly<{ [key: string]: unknown }> | undefined
  try {
    parsed = recordOf(JSON.parse(text))
  } catch {
    return DEFAULT_UI_STATE
  }
  if (parsed === undefined || parsed["v"] !== 1) return DEFAULT_UI_STATE
  return {
    aux: readDock(parsed["aux"], DEFAULT_UI_STATE.aux),
    pane: readPane(parsed["pane"]),
    history: readHistory(parsed["history"]),
    theme: parsed["theme"] === "light" || parsed["theme"] === "dark" ? parsed["theme"] : DEFAULT_UI_STATE.theme,
    server: typeof parsed["server"] === "string" ? parsed["server"] : DEFAULT_UI_STATE.server,
    machineId: typeof parsed["machineId"] === "string" ? parsed["machineId"] : DEFAULT_UI_STATE.machineId,
  }
}

export const writeUiState = (state: UiState): string => JSON.stringify({ v: 1, ...state })

const STORAGE_KEY = "berry.ui"

const store = coalescedStore<UiState>(STORAGE_KEY, readUiState, writeUiState)

export const loadUiState = (): UiState => store.held()

/** Saves coalesce: a drag emits dozens of widths, the store sees one. */
export const saveUiState = (state: UiState): void => store.save(state)
