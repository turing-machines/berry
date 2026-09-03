import type { MediaRef } from "./api.ts"
import { CoalescedStore } from "./coalesced-store.ts"
import { recordOf } from "./record.ts"
import { isCanonicalAddress } from "./route.ts"

/**
 * CLIENT-LOCAL UI STATE, the legacy's law: what the user arranged — the
 * aux dock's visibility and width, its open tabs, the pinned color
 * scheme, the machine's address. Strictly presentation memory: the
 * machine records none of it, and losing it loses an arrangement, never
 * a fact. The reader is tolerant: garbage, a stale version or a foreign
 * shape falls back to defaults field by field — the reader hints, the
 * writer stays plain.
 */
export type DockUiState = Readonly<{ open: boolean; width: number }>

/** One dock tab's content as plain JSON, the legacy's law: the content
 * survives a reload with the arrangement — a media tab holds refs
 * (block + the name the sender gave), never derived entries, so the
 * render rebuilds against the live page. A foreign shape drops alone;
 * the fold leaves the rest standing. */
export type PaneJson =
  | Readonly<{ kind: "state" }>
  | Readonly<{ kind: "media"; refs: readonly MediaRef[]; index: number }>
  /** THE SIGHT: a context's compiled view (GET /compile) — `process`
   * names a saved process context, absent means the register file's own;
   * `label` is the eye's caption. The process may be consumed by a reload's time:
   * the panel states the miss, the arrangement stands. */
  | Readonly<{ kind: "sight"; process?: string; label: string }>
  /** THE FRAME PANE: one activation's thread beside the document (the
   * debugger's stack frame) — `key` is the frame: its call record's
   * address, or "base" for the top; `label` the eye's caption. A dead key
   * renders an empty thread; the arrangement stands. */
  | Readonly<{ kind: "frame"; key: string; label: string }>
  /** THE SURFACE PANE: a named face beside the chat — the pane holds the
   * {context, name} key, never the block: the fold decides the present
   * face on every projection, a re-declaration swaps it in place, a
   * takedown states itself. */
  | Readonly<{ kind: "surface"; context: string; name: string }>
  /** THE VIEW PANE: a live process view — the pane holds the PROCESS
   * identity and a caption, never the address: the registry's page row
   * re-resolves the URL every render, so a dead process's historical
   * address never returns; the pane states the end instead. */
  | Readonly<{ kind: "view"; process: string; title: string }>

/** THE DOCK IS TABS: every content the eye opened stands as a tab in
 * opening order — opening content that already stands ACTIVATES its
 * tab, new content appends and activates, closing a tab removes exactly
 * it and the neighbor takes the slot. Folding the dock hides the
 * arrangement without losing it: the content unmounts whole (nothing
 * hidden stays alive), the tabs remain plain JSON, and reopening shows
 * them again. */
export type UiState = Readonly<{
  /** The aux dock (trailing side). */
  aux: DockUiState
  /** The dock's open tabs; empty means the dock has nothing to show. */
  tabs: readonly PaneJson[]
  /** The standing tab's index; clamped into the tabs on every read. */
  active: number
  /** The appearance: follow the system, or pin one color scheme. */
  theme: "system" | "light" | "dark"
  /** The machine's endpoint this client speaks to; "" means the default. */
  server: string
  /** §5.13: the record line this arrangement references — "" until the
   * first page binds it. */
  machineId: string
  /** Physical availability domain inside the installation. */
  epoch: string
}>

/** Dock width bounds for STORAGE sanity: a persisted width outside
 * them reads as the default — a garbage width must not wedge the
 * layout shut. The live drag has no fixed cap (splitter.ts: the dock
 * grows until the center hits its minimum), and settleWidth clamps
 * the rest against the actual container. */
export const DOCK_MIN_WIDTH = 280
const DOCK_MAX_WIDTH = 3840

/** How many tabs the strip holds; opening past the cap drops the oldest. */
const TAB_CAP = 12

export const DEFAULT_UI_STATE: UiState = {
  aux: { open: false, width: 400 },
  tabs: [],
  active: 0,
  theme: "system",
  server: "",
  machineId: "",
  epoch: "",
}

/** §5.13: the machine is the SSOT of what is shown — the page BINDS the
 * arrangement to its record line, and a DIFFERENT line means the
 * machine was reset: every tab references the dead line and drops; the
 * eye's own preferences (theme, the width) are nobody's record and
 * stand. */
export const rebindMachine = (state: UiState, machineId: string, epoch: string): UiState =>
  machineId === "" || epoch === "" || (state.machineId === machineId && state.epoch === epoch)
    ? state
    : { ...state, machineId, epoch, tabs: [], active: 0, aux: { ...state.aux, open: false } }

/** Tab identity is the content's KEY, never its caption: the same frame
 * under two labels is one tab, the same sight likewise, and one gallery
 * is one tab whatever page or naming it arrived with. Opening a
 * standing identity replaces the tab with the fresh spelling and
 * activates it — focus moves, nothing duplicates. */
const tabKey = (pane: PaneJson): string => {
  if (pane.kind === "state") return "state"
  if (pane.kind === "sight") return `sight ${pane.process ?? ""}`
  if (pane.kind === "frame") return `frame ${pane.key}`
  if (pane.kind === "surface") return `surface ${pane.context} ${pane.name}`
  if (pane.kind === "view") return `view ${pane.process}`
  return `media ${pane.refs.map((held) => held.block).join(" ")}`
}
const samePane = (a: PaneJson, b: PaneJson): boolean => tabKey(a) === tabKey(b)

const clampActive = (tabs: readonly PaneJson[], active: number): number => Math.max(0, Math.min(Math.round(active), tabs.length - 1))

/** Content TAKES the dock: an equal standing tab activates, new content
 * appends and activates; either way the dock opens on it. */
export const openTab = (state: UiState, pane: PaneJson): UiState => {
  const standing = state.tabs.findIndex((held) => samePane(held, pane))
  if (standing >= 0) return { ...state, tabs: state.tabs.map((held, at) => (at === standing ? pane : held)), active: standing, aux: { ...state.aux, open: true } }
  const tabs = [...state.tabs, pane].slice(-TAB_CAP)
  return { ...state, tabs, active: tabs.length - 1, aux: { ...state.aux, open: true } }
}

/** The ✕ on one tab: exactly that content leaves the arrangement; the
 * nearest remaining tab takes the slot; the last close folds the dock. */
export const closeTab = (state: UiState, at: number): UiState => {
  if (at < 0 || at >= state.tabs.length) return state
  const tabs = state.tabs.filter((_, held) => held !== at)
  if (tabs.length === 0) return { ...state, tabs, active: 0, aux: { ...state.aux, open: false } }
  const active = at < state.active ? state.active - 1 : state.active === at ? Math.min(at, tabs.length - 1) : state.active
  return { ...state, tabs, active: clampActive(tabs, active) }
}

/** THE DEATH CLOSES THE TAB: a live view's tab stands only while the page
 * still lists that process's view — the process ended, or withdrew its
 * route — so the tab leaves as its window would, instead of standing on
 * a "the process ended" card the operator must close by hand. Every
 * other tab kind stands. */
export const retireViews = (state: UiState, live: readonly string[]): UiState => {
  let held = state
  for (let at = held.tabs.length - 1; at >= 0; at -= 1) {
    const tab = held.tabs[at]
    if (tab?.kind === "view" && !live.includes(tab.process)) held = closeTab(held, at)
  }
  return held
}

export const activateTab = (state: UiState, at: number): UiState =>
  state.tabs.length === 0 ? state : { ...state, active: clampActive(state.tabs, at), aux: { ...state.aux, open: true } }

/** Alt+←/→ and the mouse's back/forward: step the standing tab. */
export const stepTab = (state: UiState, delta: number): UiState => activateTab(state, state.active + delta)

/** Folding hides the arrangement without losing it; reopening shows the
 * same tabs. A reopen with nothing to show stays folded. */
export const foldDock = (state: UiState): UiState => ({ ...state, aux: { ...state.aux, open: false } })
export const unfoldDock = (state: UiState): UiState => (state.tabs.length === 0 ? state : { ...state, aux: { ...state.aux, open: true } })

/** Replace the standing tab's content in place (a media pager's index). */
export const withActiveTab = (state: UiState, revise: (pane: PaneJson) => PaneJson): UiState => {
  const standing = state.tabs[state.active]
  if (standing === undefined) return state
  return { ...state, tabs: state.tabs.map((held, at) => (at === state.active ? revise(held) : held)) }
}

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
  if (value["kind"] === "frame") {
    const key = value["key"]
    const label = value["label"]
    if (typeof key !== "string" || key === "" || typeof label !== "string" || label === "") return null
    return { kind: "frame", key, label }
  }
  if (value["kind"] === "surface") {
    const context = value["context"]
    const name = value["name"]
    if (typeof context !== "string" || context === "" || typeof name !== "string" || name === "") return null
    return { kind: "surface", context, name }
  }
  if (value["kind"] === "view") {
    const process = value["process"]
    const title = value["title"]
    if (typeof process !== "string" || !process.startsWith("process:") || typeof title !== "string" || title === "") return null
    return { kind: "view", process, title }
  }
  if (value["kind"] !== "media" || !Array.isArray(value["refs"])) return null
  const refs = value["refs"].flatMap((item) => {
    // A ref is the immutable descriptor address, never a host path.
    const held = recordOf(item)
    if (held === undefined || typeof held["block"] !== "string" || !isCanonicalAddress(held["block"])) return []
    return [{ block: held["block"], ...(typeof held["name"] === "string" ? { name: held["name"] } : {}) }]
  })
  if (refs.length === 0) return null
  const index = value["index"]
  return { kind: "media", refs, index: typeof index === "number" ? Math.min(Math.max(0, Math.round(index)), refs.length - 1) : 0 }
}

/** The tolerant tab reader: a foreign tab drops alone, a duplicate
 * collapses to its first standing, and the pre-tab single-pane
 * arrangement reads as one tab — mercy for the stored past. */
const readTabs = (parsed: Readonly<{ [key: string]: unknown }>): readonly PaneJson[] => {
  const raw = Array.isArray(parsed["tabs"]) ? parsed["tabs"] : [parsed["pane"]]
  const tabs: PaneJson[] = []
  for (const item of raw) {
    const pane = readPane(item)
    if (pane !== null && !tabs.some((held) => samePane(held, pane))) tabs.push(pane)
  }
  return tabs.slice(-TAB_CAP)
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
  const tabs = readTabs(parsed)
  const aux = readDock(parsed["aux"], DEFAULT_UI_STATE.aux)
  return {
    aux: tabs.length === 0 ? { ...aux, open: false } : aux,
    tabs,
    active: tabs.length === 0 ? 0 : clampActive(tabs, typeof parsed["active"] === "number" ? parsed["active"] : tabs.length - 1),
    theme: parsed["theme"] === "light" || parsed["theme"] === "dark" ? parsed["theme"] : DEFAULT_UI_STATE.theme,
    server: typeof parsed["server"] === "string" ? parsed["server"] : DEFAULT_UI_STATE.server,
    machineId: typeof parsed["machineId"] === "string" ? parsed["machineId"] : DEFAULT_UI_STATE.machineId,
    epoch: typeof parsed["epoch"] === "string" ? parsed["epoch"] : DEFAULT_UI_STATE.epoch,
  }
}

export const writeUiState = (state: UiState): string => JSON.stringify({ v: 1, ...state })

const STORAGE_KEY = "berry.ui"

/** The arrangement's store; saves coalesce: a drag emits dozens of widths, the store sees one. */
export const uiStore = new CoalescedStore<UiState>(STORAGE_KEY, readUiState, writeUiState)
