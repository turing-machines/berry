import { isObject, type JsonValue } from "../../server/wire.ts"

/**
 * The frame's pure half (§12.2): how a page's postMessage becomes a
 * report, and which faults may travel. React-free so the laws witness
 * without a browser; screen.tsx renders, this module decides.
 */

/** What travels back through the act door (§12.2): the page's own
 * report, or the frame's report of the page's death. */
export type ScreenReport = Readonly<{ event: JsonValue }> | Readonly<{ fault: JsonValue }>

/** One reading (§17 Priors): a single-key `{fault}` message is the
 * prelude's death report; a single-key `{event}` husk unwraps — the
 * spelling the act door itself teaches; anything else is the page's
 * report whole. */
export const reportOf = (data: JsonValue): ScreenReport => {
  if (isObject(data) && Object.keys(data).length === 1) {
    if ("fault" in data) return { fault: data["fault"] as JsonValue }
    if ("event" in data) return { event: data["event"] as JsonValue }
  }
  return { event: data }
}

/** §7.8: deduplication belongs to the source, and the frame is the
 * source — one gate per mounted frame. A polling page that dies each
 * cycle re-posts one identical fault per cycle; the first sighting
 * teaches, the echoes stop here. An event never dedupes. */
export const faultGate = (): ((report: ScreenReport) => boolean) => {
  const seen = new Set<string>()
  return (report) => {
    if (!("fault" in report)) return true
    const key = JSON.stringify(report.fault) ?? ""
    if (seen.has(key)) return false
    seen.add(key)
    return true
  }
}
