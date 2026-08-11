import { createElement, useEffect, useRef } from "react"
import { Platform, StyleSheet, Text, View } from "react-native"

import type { JsonValue } from "./api"
import { isObject } from "./api"

/**
 * THE SCREEN FRAME (§12.1/§12.4): a text/html blob rendered live at its
 * place. Web hosts the page in a sandboxed iframe on the machine
 * origin: `allow-same-origin` is exactly the §12.5 grant — the door's
 * CSP walls the page from every external origin while the machine's
 * own doors stay reachable without CORS. The page's
 * `parent.postMessage(event)` is the one report channel: the frame
 * wraps it into the `{screen, event}` act (§12.2); one `{event}` husk
 * unwraps, anything else travels whole — the door owns validation. A
 * platform without a live frame states what it cannot draw (§10.8)
 * instead of a dead tile.
 *
 * The statement lives beside the renderer so promise and switch cannot
 * drift: what the glass announces (§10.8) is derived from this module.
 */
export const SCREEN_STATEMENT =
  Platform.OS === "web"
    ? "text/html blob screens render live at their place in a sandboxed frame; the page's parent.postMessage(event) returns as a {screen, event} act on the shown head; external origins are blocked — the machine's doors are the page's whole world"
    : "text/html blob screens show as tiles only on this platform (no live frame); their bytes stand at the address"

/** One husk (§17 Priors): a `{event}` wrapper unwraps to its report —
 * the spelling the act door itself teaches — anything else is the
 * report already. */
const reportOf = (data: JsonValue): JsonValue => {
  if (isObject(data) && "event" in data && Object.keys(data).length === 1) return data["event"] as JsonValue
  return data
}

const WebFrame = ({ uri, title, onAct }: { uri: string; title: string; onAct?: (event: JsonValue) => void }) => {
  const frame = useRef<HTMLIFrameElement | null>(null)
  useEffect(() => {
    if (onAct === undefined) return
    const scope = globalThis as unknown as Window
    if (typeof scope.addEventListener !== "function") return
    const onMessage = (event: MessageEvent): void => {
      if (frame.current === null || event.source !== frame.current.contentWindow) return
      onAct(reportOf(event.data as JsonValue))
    }
    scope.addEventListener("message", onMessage)
    return () => scope.removeEventListener("message", onMessage)
  }, [onAct])
  return createElement("iframe", {
    ref: frame,
    src: uri,
    title,
    sandbox: "allow-scripts allow-same-origin allow-forms",
    style: { width: "100%", height: "100%", border: "none", backgroundColor: "#ffffff" },
  })
}

export const ScreenFrame = ({ uri, title, onAct }: { uri: string; title: string; onAct?: (event: JsonValue) => void }) => {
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
      <WebFrame uri={uri} title={title} onAct={onAct} />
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
