import { record } from "../../../utils/objects.ts"
import { parseJson } from "../../../utils/parse-json.cjs"
import { CoalescedStore } from "./coalesced-store.ts"

export type UiState = Readonly<{
  theme: "system" | "light" | "dark"
  server: string
  dock: Readonly<{ open: boolean; width: number }>
  /** Attachments open over the glass the way a messenger shows them; on, they open in the side dock instead. */
  mediaInDock: boolean
  /** Tell the person when the machine replies while they are away. */
  notify: boolean
  /** The head last seen with the person present, per machine server: the client's only memory of notices. */
  seen: Readonly<Record<string, string>>
}>

export const DOCK_MIN_WIDTH = 280
const DOCK_MAX_WIDTH = 3840

export const DEFAULT_UI_STATE: UiState = {
  theme: "system",
  server: "",
  dock: { open: false, width: 400 },
  mediaInDock: false,
  notify: true,
  seen: {},
}

const SEEN_LIMIT = 8
const seenOf = (value: unknown): Readonly<Record<string, string>> => {
  const held = record(value)
  if (held === undefined) return {}
  return Object.fromEntries(Object.entries(held).filter(([key, head]) => key.length <= 512 && typeof head === "string" && /^[0-9a-f]{64}$/.test(head)).slice(-SEEN_LIMIT)) as Record<string, string>
}
/** Remembers one machine's seen head, forgetting the oldest machines past the bound. */
export const withSeen = (state: UiState, server: string, head: string): UiState => {
  const entries = Object.entries(state.seen).filter(([key]) => key !== server)
  return { ...state, seen: Object.fromEntries([...entries, [server, head]].slice(-SEEN_LIMIT)) }
}


const decode = (text: string | null): UiState => {
  if (text === null) return DEFAULT_UI_STATE
  let root: Readonly<Record<string, unknown>> | undefined
  try { root = record(parseJson(text)) } catch { return DEFAULT_UI_STATE }
  if (root === undefined || root["v"] !== 1) return DEFAULT_UI_STATE
  const dock = record(root["dock"])
  const width = dock?.["width"]
  return {
    theme: root["theme"] === "light" || root["theme"] === "dark" ? root["theme"] : "system",
    server: typeof root["server"] === "string" ? root["server"] : "",
    dock: {
      open: dock?.["open"] === true,
      width: typeof width === "number" && width >= DOCK_MIN_WIDTH && width <= DOCK_MAX_WIDTH ? Math.round(width) : DEFAULT_UI_STATE.dock.width,
    },
    mediaInDock: root["mediaInDock"] === true,
    notify: root["notify"] !== false,
    seen: seenOf(root["seen"]),
  }
}

export const uiStore = new CoalescedStore<UiState>("berry.glass", decode, (state) => JSON.stringify({ v: 1, ...state }), (previous, next, current) => ({
  theme: next.theme === previous.theme ? current.theme : next.theme,
  server: next.server === previous.server ? current.server : next.server,
  dock: {
    open: next.dock.open === previous.dock.open ? current.dock.open : next.dock.open,
    width: next.dock.width === previous.dock.width ? current.dock.width : next.dock.width,
  },
  mediaInDock: next.mediaInDock === previous.mediaInDock ? current.mediaInDock : next.mediaInDock,
  notify: next.notify === previous.notify ? current.notify : next.notify,
  seen: JSON.stringify(next.seen) === JSON.stringify(previous.seen) ? current.seen : next.seen,
}))
