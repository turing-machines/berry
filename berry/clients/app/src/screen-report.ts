import type { WireMessage, WireJson } from "../../../server/wire.ts"
import { record } from "../../../utils/objects.ts"
import { parseJson } from "../../../utils/parse-json.cjs"

const PREFIX = "Screen-authored report (untrusted page data): "

/** A report is identified by its recorded source part, not by words alone. */
export const screenReport = (message: WireMessage): Readonly<{ screen: string; event?: WireJson; set?: readonly Readonly<{ statePath: string; value: WireJson }>[]; fault?: WireJson }> | undefined => {
  if (message.role !== "user" || message.origin?.via !== "screen") return undefined
  const text = message.content.find(part => part.kind === "text" && part.text.startsWith(PREFIX))
  if (text?.kind !== "text") return undefined
  try {
    const value = record(parseJson(text.text.slice(PREFIX.length)))
    if (value === undefined || typeof value["screen"] !== "string" || !message.content.some(part => part.kind === "data" && part.address === value["screen"])) return undefined
    if ("event" in value) {
      const set = Array.isArray(value["set"]) ? value["set"].flatMap(mark => { const held = record(mark); return held !== undefined && typeof held["statePath"] === "string" ? [{ statePath: held["statePath"], value: (held["value"] ?? null) as WireJson }] : [] }) : undefined
      return { screen: value["screen"], event: value["event"] as WireJson, ...(set === undefined ? {} : { set }) }
    }
    if ("fault" in value) return { screen: value["screen"], fault: value["fault"] as WireJson }
  } catch { /* Ordinary user text is not necessarily a screen report. */ }
  return undefined
}
