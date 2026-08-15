import { createElement, useEffect, useRef } from "react"
import { Platform, StyleSheet, Text, View } from "react-native"

import { PAGE_SANDBOX_GRANTS, type HostAppearance } from "../../../server/wire"
import type { JsonValue } from "../../packages/protocol/api"
import { hostTokens } from "../../packages/ui/palette"
import { faultGate, reportOf, type PageReport } from "./page-report"
import { color } from "../../packages/ui/theme"

export type { PageReport } from "./page-report"

/**
 * FRAME AUTHORITY (§12.7/§11.17): the closed discriminant that selects
 * an embedded frame's sandbox profile WHOLE — callers name a nature,
 * never assemble grants. `page` is recorded content on an opaque
 * origin (no allow-same-origin: a model-authored page never calls the
 * machine's doors as the trusted glass). `live-view` is a live
 * process's OWN site on its OWN loopback origin — same-origin to
 * itself, which is how its backend serves it; it holds no machine
 * authority because the machine's doors refuse its origin anyway.
 */
export const EMBED_AUTHORITY = {
  page: PAGE_SANDBOX_GRANTS,
  "live-view": `${PAGE_SANDBOX_GRANTS} allow-same-origin`,
} as const

export type EmbedAuthority = keyof typeof EMBED_AUTHORITY

/**
 * THE PAGE FRAME (§12.1/§12.4): a text/html blob rendered live at its
 * place. §12.7: a model-authored page executes on an OPAQUE origin —
 * the sandbox omits `allow-same-origin` and the serving doors pin the
 * same wall in their own CSP, so the page can never call the machine's
 * doors as the trusted glass; it reaches the WEB like any program
 * (§12.5), and machine media still load as no-cors subresources
 * (`<img src="/bytes?block=…">`). An interface that needs live machine
 * data is a PROGRAM publishing a live view (§11.17), whose backend
 * reads the doors server-side at BERRY_URL. The page's
 * `parent.postMessage(event)` is the one report channel: the frame
 * wraps it into the `{page, event}` act (§12.2); one `{event}` husk
 * unwraps, anything else travels whole — the door owns validation. A
 * platform without a live frame states what it cannot draw (§10.8)
 * instead of a dead tile.
 *
 * The frame also HANDS the glass's appearance in (§12.2): a
 * HostAppearance message on load and on every sky flip, which the
 * projection's prelude materializes as `--host-*` custom properties —
 * the page opts in by referencing them, nothing is restyled unasked.
 *
 * The statement lives beside the renderer so promise and switch cannot
 * drift: what the glass announces (§10.8) is derived from this module.
 */
export const PAGE_STATEMENT =
  Platform.OS === "web"
    ? "text/html blob pages render live at their place in a sandboxed frame on an OPAQUE origin: the page reaches the web normally but cannot fetch the machine's doors — bake the data a page shows into it (media may still ride <img src=\"/bytes?block=…\">), and build an interface that needs live machine data as a program publishing a live view instead; the page's parent.postMessage(event) returns as a {page, event} act on the shown head; a page's death — a script error, a failed resource — returns as a {page, fault} act; the glass hands its appearance in as --host-* custom properties and a data-host-theme attribute on the page root — reference them ONLY for a page meant to follow the glass's look (they override your fallbacks under either sky); a page with its own committed art direction states its own colors and leaves --host-* out"
    : "text/html blob pages show as tiles only on this platform (no live frame); their bytes stand at the address"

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

const WebFrame = ({ uri, title, onReport }: { uri: string; title: string; onReport?: (report: PageReport) => void }) => {
  const frame = useRef<HTMLIFrameElement | null>(null)
  // §7.8: deduplication belongs to the source, and the FRAME is the
  // source — one gate covering every road (feed, dock, viewer). The
  // gate itself is pure (page-report.ts); a fresh mount starts clean.
  const gate = useRef<(report: PageReport) => boolean>(faultGate())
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
  // §12.2: the sky follows the glass live — a pinned flip moves the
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
    // §12.7: the `page` authority profile, whole — no
    // allow-same-origin; the serving door pins the same wall in its
    // CSP, one law at every door. §12.5: the sandbox never jails the
    // page itself — modals (a form's alert) and popups stay available,
    // as they would in any browser tab.
    sandbox: EMBED_AUTHORITY.page,
    style: { width: "100%", height: "100%", border: "none", backgroundColor: color.surface },
  })
}

export const PageFrame = ({ uri, title, onReport, fill = false }: { uri: string; title: string; onReport?: (report: PageReport) => void; fill?: boolean }) => {
  if (Platform.OS !== "web") {
    return (
      <View style={styles.fallback}>
        <Text style={styles.fallbackTitle} numberOfLines={1}>
          {title}
        </Text>
        <Text style={styles.fallbackNote}>pages render live on the web glass; the bytes stand at their address</Text>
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
