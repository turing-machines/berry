import { createElement, useEffect, useRef } from "react"
import { Platform, StyleSheet, Text, View } from "react-native"

import type { HostAppearance } from "../../server/wire"
import type { JsonValue } from "./api"
import { hostTokens } from "./palette"
import { faultGate, reportOf, type ScreenReport } from "./screen-report"
import { color } from "./theme"

export type { ScreenReport } from "./screen-report"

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
 * The frame also HANDS the glass's appearance in (§12.5): a
 * HostAppearance message on load and on every sky flip, which the
 * projection's prelude materializes as `--host-*` custom properties —
 * the page opts in by referencing them, nothing is restyled unasked.
 *
 * The statement lives beside the renderer so promise and switch cannot
 * drift: what the glass announces (§10.8) is derived from this module.
 */
export const SCREEN_STATEMENT =
  Platform.OS === "web"
    ? "text/html blob screens render live at their place in a sandboxed frame with normal network access; the page's parent.postMessage(event) returns as a {screen, event} act on the shown head; a page's death — a script error, a failed resource — returns as a {screen, fault} act; the glass hands its appearance in as --host-* custom properties and a data-host-theme attribute on the page root — reference them ONLY for a page meant to follow the glass's look (they override your fallbacks under either sky); a page with its own committed art direction states its own colors and leaves --host-* out"
    : "text/html blob screens show as tiles only on this platform (no live frame); their bytes stand at the address"

/** The sky the glass is actually showing: the shell's pinned
 * `data-theme` wins; otherwise the system decides — the same
 * resolution order palette.ts states for the root stylesheet. */
const skyOf = (): "light" | "dark" => {
  const scope = globalThis as { document?: Document; matchMedia?: (query: string) => MediaQueryList }
  const pinned = scope.document?.documentElement.getAttribute("data-theme")
  if (pinned === "light" || pinned === "dark") return pinned
  return scope.matchMedia?.("(prefers-color-scheme: dark)").matches === true ? "dark" : "light"
}

const appearanceOf = (theme: "light" | "dark"): HostAppearance => ({ host: { theme, tokens: hostTokens(theme) } })

const WebFrame = ({ uri, title, onReport }: { uri: string; title: string; onReport?: (report: ScreenReport) => void }) => {
  const frame = useRef<HTMLIFrameElement | null>(null)
  // §7.8: deduplication belongs to the source, and the FRAME is the
  // source — one gate covering every road (feed, dock, viewer). The
  // gate itself is pure (screen-report.ts); a fresh mount starts clean.
  const gate = useRef<(report: ScreenReport) => boolean>(faultGate())
  const sendAppearance = (): void => {
    frame.current?.contentWindow?.postMessage(appearanceOf(skyOf()), "*")
  }
  useEffect(() => {
    if (onReport === undefined) return
    const scope = globalThis as unknown as Window
    if (typeof scope.addEventListener !== "function") return
    const onMessage = (event: MessageEvent): void => {
      if (frame.current === null || event.source !== frame.current.contentWindow) return
      const report = reportOf(event.data as JsonValue)
      if (!gate.current(report)) return
      onReport(report)
    }
    scope.addEventListener("message", onMessage)
    return () => scope.removeEventListener("message", onMessage)
  }, [onReport])
  // §12.5: the sky follows the glass live — a pinned flip moves the
  // root attribute, a system flip moves the media query; either
  // re-hands the appearance to every mounted frame.
  useEffect(() => {
    const scope = globalThis as { document?: Document; matchMedia?: (query: string) => MediaQueryList }
    const root = scope.document?.documentElement
    if (root === undefined) return
    const observer = new MutationObserver(sendAppearance)
    observer.observe(root, { attributes: true, attributeFilter: ["data-theme"] })
    const media = scope.matchMedia?.("(prefers-color-scheme: dark)")
    media?.addEventListener?.("change", sendAppearance)
    return () => {
      observer.disconnect()
      media?.removeEventListener?.("change", sendAppearance)
    }
  }, [])
  return createElement("iframe", {
    ref: frame,
    src: uri,
    title,
    onLoad: sendAppearance,
    // §12.5: the sandbox isolates the page from the hosting app — it
    // never jails the page itself: modals (a form's alert) and popups
    // stay available, as they would in any browser tab.
    sandbox: "allow-scripts allow-same-origin allow-forms allow-modals allow-popups",
    style: { width: "100%", height: "100%", border: "none", backgroundColor: color.surface },
  })
}

export const ScreenFrame = ({ uri, title, onReport, fill = false }: { uri: string; title: string; onReport?: (report: ScreenReport) => void; fill?: boolean }) => {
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
  // A standing surface (a dock pane) fills its host edge to edge; a
  // frame at a feed or viewer place stays a bounded card.
  return (
    <View style={fill ? styles.frameFill : styles.frame}>
      <WebFrame uri={uri} title={title} onReport={onReport} />
    </View>
  )
}

const styles = StyleSheet.create({
  frameFill: { flex: 1, alignSelf: "stretch", backgroundColor: color.surface },
  frame: {
    alignSelf: "stretch",
    height: 380,
    borderRadius: 14,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: color.border,
    backgroundColor: color.surface,
  },
  fallback: {
    alignSelf: "stretch",
    borderRadius: 14,
    borderWidth: 1,
    borderColor: color.border,
    backgroundColor: color.fill,
    padding: 14,
    gap: 4,
  },
  fallbackTitle: { color: color.ink, fontSize: 13, fontWeight: "600" },
  fallbackNote: { color: color.inkMuted, fontSize: 12 },
})
