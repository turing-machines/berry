import { createElement, useEffect, useRef } from "react"
import { Platform, StyleSheet, Text, View } from "react-native"

import type { JsonValue } from "./api"
import { isObject } from "./api"

/**
 * THE SCREEN FRAME (§12.1/§12.4): a text/html blob rendered live at its
 * place. Web hosts the page in a sandboxed iframe on the machine
 * origin — the sandbox isolates the page from the hosting app while
 * `allow-same-origin` keeps the machine's doors readable without
 * CORS, and the page reaches the world like any program (§12.5). The
 * page's `parent.postMessage(event)` is the one report channel: the
 * frame wraps it into the `{screen, event}` act (§12.2); one `{event}`
 * husk unwraps, anything else travels whole — the door owns
 * validation. A platform without a live frame states what it cannot
 * draw (§10.8) instead of a dead tile.
 *
 * The statement lives beside the renderer so promise and switch cannot
 * drift: what the glass announces (§10.8) is derived from this module.
 */
export const SCREEN_STATEMENT =
  Platform.OS === "web"
    ? "text/html blob screens render live at their place in a sandboxed frame with normal network access; the page's parent.postMessage(event) returns as a {screen, event} act on the shown head; a page's death — a script error, a failed resource — returns as a {screen, fault} act"
    : "text/html blob screens show as tiles only on this platform (no live frame); their bytes stand at the address"

/** What travels back through the act door (§12.2): the page's own
 * report, or the frame's report of the page's death. */
export type ScreenReport = Readonly<{ event: JsonValue }> | Readonly<{ fault: JsonValue }>

/** One reading (§17 Priors): a single-key `{fault}` message is the
 * prelude's death report; a single-key `{event}` husk unwraps — the
 * spelling the act door itself teaches; anything else is the page's
 * report whole. */
const reportOf = (data: JsonValue): ScreenReport => {
  if (isObject(data) && Object.keys(data).length === 1) {
    if ("fault" in data) return { fault: data["fault"] as JsonValue }
    if ("event" in data) return { event: data["event"] as JsonValue }
  }
  return { event: data }
}

const WebFrame = ({ uri, title, onReport }: { uri: string; title: string; onReport?: (report: ScreenReport) => void }) => {
  const frame = useRef<HTMLIFrameElement | null>(null)
  // §7.8: deduplication belongs to the source, and the FRAME is the
  // source — one guard covering every road (feed, dock, viewer). A
  // polling page that dies each cycle re-posts one identical fault
  // per cycle; the first sighting teaches, the echoes stop here — a
  // dock frame without this guard once bought seven identical fault
  // landings and six passes of narration. An event never dedupes.
  const reportedFaults = useRef<Set<string>>(new Set())
  useEffect(() => {
    if (onReport === undefined) return
    const scope = globalThis as unknown as Window
    if (typeof scope.addEventListener !== "function") return
    const onMessage = (event: MessageEvent): void => {
      if (frame.current === null || event.source !== frame.current.contentWindow) return
      const report = reportOf(event.data as JsonValue)
      if ("fault" in report) {
        const key = JSON.stringify(report.fault) ?? ""
        if (reportedFaults.current.has(key)) return
        reportedFaults.current.add(key)
      }
      onReport(report)
    }
    scope.addEventListener("message", onMessage)
    return () => scope.removeEventListener("message", onMessage)
  }, [onReport])
  return createElement("iframe", {
    ref: frame,
    src: uri,
    title,
    // §12.5: the sandbox isolates the page from the hosting app — it
    // never jails the page itself: modals (a form's alert) and popups
    // stay available, as they would in any browser tab.
    sandbox: "allow-scripts allow-same-origin allow-forms allow-modals allow-popups",
    style: { width: "100%", height: "100%", border: "none", backgroundColor: "#ffffff" },
  })
}

export const ScreenFrame = ({ uri, title, onReport }: { uri: string; title: string; onReport?: (report: ScreenReport) => void }) => {
  if (Platform.OS !== "web") {
    return (
      <View style={styles.fallback}>
        <Text style={styles.fallbackTitle} numberOfLines={1}>
          {title}
        </Text>
        <Text style={styles.fallbackNote}>screens render live on the web glass; the bytes stand at their address</Text>
      </View>
    )
  }
  return (
    <View style={styles.frame}>
      <WebFrame uri={uri} title={title} onReport={onReport} />
    </View>
  )
}

const styles = StyleSheet.create({
  frame: {
    alignSelf: "stretch",
    height: 380,
    borderRadius: 14,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: "#e3e7ee",
    backgroundColor: "#ffffff",
  },
  fallback: {
    alignSelf: "stretch",
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "#e3e7ee",
    backgroundColor: "#eef1f5",
    padding: 14,
    gap: 4,
  },
  fallbackTitle: { color: "#1c1f26", fontSize: 13, fontWeight: "600" },
  fallbackNote: { color: "#8a8f99", fontSize: 12 },
})
