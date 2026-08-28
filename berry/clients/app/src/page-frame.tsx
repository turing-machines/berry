import { createElement, useCallback, useEffect, useRef } from "react"
import { Platform, StyleSheet, Text, View } from "react-native"
import type { HostAppearance } from "../../../server/wire.ts"
import { SANDBOX_GRANTS } from "../../../server/wire.ts"
import { documentOf } from "./dom.ts"
import { DARK, LIGHT } from "./palette.ts"
import type { PageReport } from "./page-report.ts"
import { faultGate, reportOf } from "./page-report.ts"
import { color } from "./theme.ts"

/**
 * THE PAGE FRAME: a presented page running in a sandbox on an OPAQUE
 * origin — the frame's `sandbox` attribute and the door's CSP are one
 * grant list rendered twice, and `allow-same-origin` is never granted:
 * a model-authored page never calls the machine's doors as the trusted
 * glass. The glass hands its resolved appearance in as `--host-*`
 * custom properties (palette.ts stays the one source of color), plus
 * the page's view identity and the fold of its landed events, so a
 * re-mounted page can restore what its acts recorded. What the page
 * posts up returns through `onReport` — an `{event}` or `{fault}` husk
 * — with identical faults gated per mount.
 */

/** The taught token names, drawn from the one palette: a page meant to
 * follow the glass's look references them; a page with its own art
 * direction leaves them out. */
const hostTokens = (scheme: "light" | "dark"): Readonly<{ [name: string]: string }> => {
  const tokens = scheme === "dark" ? { ...LIGHT, ...DARK } : LIGHT
  return {
    background: tokens.ground,
    surface: tokens.surface,
    panel: tokens.panel,
    ink: tokens.ink,
    "ink-muted": tokens.inkMuted,
    border: tokens.border,
    accent: tokens.accent,
    "on-accent": tokens.onAccent,
    ok: tokens.okDot,
    warn: tokens.warn,
    danger: tokens.danger,
  }
}

const schemeOf = (): "light" | "dark" => {
  const doc = documentOf()
  const pinned = doc?.documentElement.getAttribute("data-theme")
  if (pinned === "light" || pinned === "dark") return pinned
  const media = (globalThis as { matchMedia?: (query: string) => MediaQueryList }).matchMedia?.("(prefers-color-scheme: dark)")
  return media?.matches === true ? "dark" : "light"
}

export const PageFrame = ({
  uri,
  title,
  view,
  events,
  onReport,
}: {
  uri: string
  title: string
  /** the presenting declaration's act identity — the page's own name on the act road */
  view?: Readonly<{ source: string; slot: number }>
  /** the fold of the view's landed events, handed in on every appearance post */
  events?: readonly unknown[]
  onReport?: (report: PageReport) => void
}) => {
  const frame = useRef<HTMLIFrameElement | null>(null)
  const gate = useRef(faultGate())
  const report = useRef(onReport)
  report.current = onReport

  const post = useCallback(() => {
    const target = frame.current?.contentWindow
    if (target === null || target === undefined) return
    const scheme = schemeOf()
    const message: HostAppearance = {
      host: {
        theme: scheme,
        tokens: hostTokens(scheme),
        ...(view === undefined ? {} : { view }),
        ...(events === undefined ? {} : { events: events as HostAppearance["host"]["events"] }),
      },
    }
    target.postMessage(message, "*")
  }, [view, events])

  // a fresh mount of a fresh address starts a fresh gate: a re-raised
  // page reports its first fault again
  useEffect(() => {
    gate.current = faultGate()
  }, [uri])

  // the page's reports: the source check is by the frame's own window —
  // an opaque origin reads as "null", so origin proves nothing
  useEffect(() => {
    const win = documentOf()?.defaultView
    if (win === undefined || win === null) return
    const onMessage = (event: MessageEvent): void => {
      if (frame.current === null || event.source !== frame.current.contentWindow) return
      const held = reportOf(event.data)
      if ("fault" in held && !gate.current(held.fault)) return
      report.current?.(held)
    }
    win.addEventListener("message", onMessage)
    return () => win.removeEventListener("message", onMessage)
  }, [])

  // the appearance follows the glass: a pinned flip moves the root
  // attribute, a system flip moves the media query — both re-post
  useEffect(() => {
    post()
    const doc = documentOf()
    if (doc === undefined) return
    const observer = new MutationObserver(post)
    observer.observe(doc.documentElement, { attributes: true, attributeFilter: ["data-theme"] })
    const media = (globalThis as { matchMedia?: (query: string) => MediaQueryList }).matchMedia?.("(prefers-color-scheme: dark)")
    media?.addEventListener("change", post)
    return () => {
      observer.disconnect()
      media?.removeEventListener("change", post)
    }
  }, [post])

  if (Platform.OS !== "web") {
    return (
      <View style={styles.tile}>
        <Text style={styles.tileText}>pages run on the web glass — the bytes stand at the address</Text>
      </View>
    )
  }
  return createElement("iframe", {
    ref: frame,
    src: uri,
    title,
    sandbox: SANDBOX_GRANTS,
    style: { flex: 1, width: "100%", height: "100%", border: "none", background: color.surface },
    onLoad: post,
  })
}

const styles = StyleSheet.create({
  tile: { flex: 1, alignItems: "center", justifyContent: "center", padding: 16 },
  tileText: { color: color.inkMuted, fontSize: 12, textAlign: "center" },
})
