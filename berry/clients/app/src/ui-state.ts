import { record } from "../../../utils/objects.ts"
import { parseJson } from "../../../utils/parse-json.cjs"
import { CoalescedStore } from "./coalesced-store.ts"

export type UiState = Readonly<{
  theme: "system" | "light" | "dark"
  server: string
  dock: Readonly<{ open: boolean; width: number }>
  /** Attachments open over the glass the way a messenger shows them; on, they open in the side dock instead. */
  mediaInDock: boolean
}>

export const DOCK_MIN_WIDTH = 280
const DOCK_MAX_WIDTH = 3840

export const DEFAULT_UI_STATE: UiState = {
  theme: "system",
  server: "",
  dock: { open: false, width: 400 },
  mediaInDock: false,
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
  }
}

export const uiStore = new CoalescedStore<UiState>("berry.glass", decode, (state) => JSON.stringify({ v: 1, ...state }))
