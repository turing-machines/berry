import { createElement, useEffect, useRef, useState } from "react"
import { Platform, StyleSheet, Text, View } from "react-native"
import { CoalescedStore } from "./coalesced-store.ts"
import { shellOf } from "./shell.ts"
import { color } from "./theme.ts"

/**
 * THE PANE GUEST: the client-rasterized face of a live view — a REAL
 * browser guest the desktop shell renders natively. The guest lives in
 * the DOM as a `<webview>` (OOPIF: it composites INSIDE the page, so
 * sheets cover it like any box and a zero-sized element keeps living —
 * content, logins, audio intact; the legacy's canon). The shell binds
 * the machine's host wire to the guest's debugger (paneHost); the human
 * operates the page directly and that input never comes near the
 * record, while the driving program reaches the same page through the
 * machine's opaque byte relay.
 *
 * Only the desktop shell can raise a guest: a plain browser cannot
 * host foreign pages natively, so the web face states where the pane
 * presents and the process keeps running.
 */

/** The pane's start page — a freshly hosted guest must state its own
 * readiness and give the HUMAN a hand (the driver has the wire; the
 * human has no URL bar). Fully self-contained data: URL: no network,
 * nothing to break. */
const START_PAGE = `<!doctype html><meta charset="utf-8"><title>Berry pane</title>
<style>
  /* the guest's prefers-color-scheme follows the shell's pinned
     themeSource (Electron's dark-mode canon) — the start page answers
     both faces; boot literals, never the glass's design system */
  :root { color-scheme: light dark; }
  body { margin: 0; height: 100vh; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 14px; font: 14px system-ui, sans-serif; background: #ffffff; color: #3a4150; }
  form { display: flex; gap: 8px; width: min(480px, 84vw); }
  input { flex: 1; font: inherit; padding: 9px 12px; border: 1px solid #c9cedb; border-radius: 6px; outline-color: #1d6ef2; background: #ffffff; color: inherit; }
  button { font: inherit; padding: 9px 16px; border: 0; border-radius: 6px; background: #1d6ef2; color: #fff; cursor: pointer; }
  p { max-width: min(480px, 84vw); text-align: center; color: #8790a0; font-size: 12.5px; margin: 0; }
  @media (prefers-color-scheme: dark) {
    body { background: #1b2029; color: #aab3c0; }
    input { background: #232936; border-color: #3a4150; }
    p { color: #7d8698; }
  }
</style>
<form id="go"><input id="q" placeholder="Search or enter address" autofocus><button>Go</button></form>
<p>The agent can drive this pane, and so can you — everything you do here is native and never lands on the record.</p>
<script>
  document.getElementById("go").onsubmit = (event) => {
    event.preventDefault()
    const value = document.getElementById("q").value.trim()
    if (value === "") return
    location.href = /^https?:\\/\\//.test(value)
      ? value
      : value.includes(".") && !value.includes(" ")
        ? "https://" + value
        : "https://duckduckgo.com/?q=" + encodeURIComponent(value)
  }
</script>`

const START_PAGE_URL = `data:text/html;charset=utf-8,${encodeURIComponent(START_PAGE)}`

// THE WAKE ADDRESS (the legacy's lesson: a restarted stack once greeted
// the user with a search box where their page had been): the guest dies
// with its element — a folded dock, a restarted shell — but where it
// stood is the EYE's own arrangement memory, client-local like every
// arrangement, never the record's. The next guest of the same process
// wakes on the remembered address; absent one, the start page.
const WAKE_CAP = 20
const readWake = (text: string | null): Record<string, string> => {
  try {
    const held: unknown = JSON.parse(text ?? "{}")
    return typeof held === "object" && held !== null && !Array.isArray(held) ? (held as Record<string, string>) : {}
  } catch {
    return {}
  }
}
const wakeStore = new CoalescedStore<Record<string, string>>("berry:pane-wake", readWake, (value) => JSON.stringify(value))
const recallWake = (process: string): string | undefined => {
  const held = wakeStore.held()[process]
  return typeof held === "string" && /^https?:/.test(held) ? held : undefined
}
const rememberWake = (process: string, url: string): void => {
  const held = { ...wakeStore.held() }
  delete held[process]
  held[process] = url
  const keys = Object.keys(held)
  for (const stale of keys.slice(0, Math.max(0, keys.length - WAKE_CAP))) delete held[stale]
  wakeStore.save(held)
}

/** The `<webview>` element's face to this module. */
type WebviewElement = HTMLElement &
  Readonly<{
    getWebContentsId: () => number
    addEventListener: (name: string, handler: (event: unknown) => void) => void
    removeEventListener: (name: string, handler: (event: unknown) => void) => void
  }>

export const PaneGuest = ({ process, wireUrl, title }: { process: string; wireUrl: string; title: string }) => {
  const [fault, setFault] = useState<string | undefined>(undefined)
  // the CONTENT's own title — client-side chrome, never the record's
  const [contentTitle, setContentTitle] = useState<string | undefined>(undefined)
  // resolved once at the mount: the wake address, or the human's way in
  const [src] = useState(() => recallWake(process) ?? START_PAGE_URL)
  const guestRef = useRef<WebviewElement | null>(null)
  const paneHost = shellOf()?.paneHost
  useEffect(() => {
    const guest = guestRef.current
    if (paneHost === undefined || guest === null) return
    let alive = true
    let bound = false
    const onReady = (): void => {
      if (bound) return
      bound = true
      try {
        void paneHost(guest.getWebContentsId(), wireUrl).then((answer) => {
          if (alive && !answer.ok) setFault(answer.error ?? "the shell could not bind the pane")
        })
      } catch (error) {
        if (alive) setFault(error instanceof Error ? error.message : String(error))
      }
    }
    const onTitle = (event: unknown): void => {
      const held = (event as { title?: unknown }).title
      if (typeof held === "string") setContentTitle(held.slice(0, 120))
    }
    const onGone = (): void => setFault("the guest's renderer died — close and reopen this tab")
    // every navigation — the human's own hand or the driver's — moves
    // the wake address; in-page route changes count (an SPA's address
    // is its state too)
    const onNavigate = (event: unknown): void => {
      const url = (event as { url?: unknown }).url
      if (typeof url === "string" && /^https?:/.test(url)) rememberWake(process, url)
    }
    guest.addEventListener("dom-ready", onReady)
    guest.addEventListener("page-title-updated", onTitle)
    guest.addEventListener("render-process-gone", onGone)
    guest.addEventListener("did-navigate", onNavigate)
    guest.addEventListener("did-navigate-in-page", onNavigate)
    return () => {
      alive = false
      guest.removeEventListener("dom-ready", onReady)
      guest.removeEventListener("page-title-updated", onTitle)
      guest.removeEventListener("render-process-gone", onGone)
      guest.removeEventListener("did-navigate", onNavigate)
      guest.removeEventListener("did-navigate-in-page", onNavigate)
    }
  }, [paneHost, wireUrl, process])
  if (Platform.OS !== "web" || paneHost === undefined) {
    return (
      <View style={styles.tile}>
        <Text style={styles.tileText}>this pane is a native browser guest — it presents on the desktop glass; the process keeps running</Text>
      </View>
    )
  }
  return (
    <View style={styles.host}>
      <View style={styles.bar}>
        <View style={styles.liveDot} />
        <Text style={styles.barText} numberOfLines={1}>
          {fault ?? `${contentTitle === undefined || contentTitle === "" ? title : contentTitle} — shared: your input is native and off the record`}
        </Text>
      </View>
      <View style={styles.fill}>
        {createElement("webview", {
          ref: guestRef,
          src,
          // the embedder's will-attach-webview hook FORCES this shape
          // whatever the page asked; stating it here is the same law
          partition: "persist:attach",
          webpreferences: "sandbox=yes",
          // the slot's ground between paints follows the theme; a
          // hardcoded white once flashed on every dark-theme mount
          style: { width: "100%", height: "100%", background: color.surface },
        })}
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  host: { flex: 1, minHeight: 0, alignSelf: "stretch" },
  fill: { flex: 1, minHeight: 0 },
  bar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 4,
    borderBottomWidth: 1,
    borderBottomColor: color.border,
    backgroundColor: color.panel,
  },
  liveDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: color.okDot },
  barText: { fontSize: 10, color: color.inkMuted, flexShrink: 1 },
  tile: { flex: 1, alignItems: "center", justifyContent: "center", padding: 16 },
  tileText: { color: color.inkMuted, fontSize: 12, textAlign: "center" },
})
