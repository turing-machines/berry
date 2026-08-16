import { createElement, useEffect, useRef, useState } from "react"
import { Platform, StyleSheet, Text, View } from "react-native"

import type { LiveViewEntry } from "./panes"
import { EMBED_AUTHORITY } from "./page"
import { serverUrl } from "../../packages/protocol/server-url"
import { shellOf } from "../../packages/shell-api/shell-api"
import { color } from "../../packages/ui/theme"

/**
 * THE LIVE-VIEW MOUNT (§11.17): a live process's own interface at its
 * ephemeral address, embedded for exactly the process's lifetime. The
 * pane holds the PROCESS IDENTITY; the address resolves through the
 * machine index on every render — a dead process's historical URL
 * never becomes a surface again, and the shell folds the pane through
 * the same arrangement law as an explicit close. Direct input here
 * goes to the PROGRAM and never becomes record content — that is the
 * seam's reason to exist (a password typed here stays out of the
 * append-only history), and this statement is the mount's own promise.
 */
export const LiveViewMount = ({ view, alive }: { view: LiveViewEntry | undefined; alive?: boolean }) => {
  if (view === undefined) {
    // §12: two absences, two truths — a live process that published
    // nothing is not an ended one (the two once collapsed into one
    // dead face at a surface slot naming a viewless server).
    return (
      <View style={styles.empty}>
        <Text style={styles.emptyText}>
          {alive === true
            ? "The process is live but has published no view yet — a program declares its interface on stdout, or the spawn provisions an attach view."
            : "The process ended — its live view is gone; the record keeps what it delivered."}
        </Text>
      </View>
    )
  }
  const shell = shellOf()
  if (view.transport === "attach" && shell?.attach !== undefined && shell.capabilities.attachOffer === view.attach?.offer) {
    // §12.8 in-dock: this view is RESERVED to this shell's own offer —
    // it lives in THE PERSISTENT SEAT (aux-dock.tsx), mounted for the
    // VIEW's lifetime, never a tab's. This mount is only reached by a
    // secondary face (a surface slot naming the process); it points
    // at the seat instead of raising a second guest.
    return (
      <View style={styles.empty}>
        <Text style={styles.emptyText}>{`"${view.title}" is live in the side dock — one pane, one seat; open its pane to use it.`}</Text>
      </View>
    )
  }
  if (view.transport === "attach") {
    // §12.8: this view is reserved to ANOTHER client's offer — the
    // application presents wherever that client presents it, never in
    // this panel. The pane's job is the seam's evidence (§12.12,
    // served on the view) and, while nobody hosts, the PERFORMABLE
    // mend — the exact command, machine address and offer filled in
    // (a live user asked "what do I even connect??" at a pane that
    // named no command). The wire's own absolute address carries the
    // machine's origin; a malformed one falls back to THE one
    // server-url ladder — a second spelling here once printed the
    // recall port as the machine's.
    const origin = (() => {
      try {
        return new URL(view.url).origin
      } catch {
        return serverUrl
      }
    })()
    const facts = view.attach
    const hosted = facts?.hostConnected === true
    const standing = hosted
      ? `hosted by ${facts?.host ?? "a client"}${facts?.driverConnected === true ? " — driver connected" : " — driver not connected"}`
      : `waiting for a host — reserved to offer "${facts?.offer ?? "?"}"`
    return (
      <View style={styles.fill}>
        <View style={styles.bar}>
          <Text style={styles.title} numberOfLines={1}>
            {view.title}
          </Text>
          <Text style={styles.standing} numberOfLines={1}>
            {standing}
          </Text>
        </View>
        {hosted ? (
          <View style={styles.empty}>
            <Text style={styles.emptyText}>
              {`"${view.title}" is hosted by client "${facts?.host ?? "unknown"}" — the application presents where that client presents it, not in this panel. The agent drives it through the machine; everything you do in it stays native and off the record.`}
            </Text>
          </View>
        ) : (
          <View style={styles.attachHelp}>
            <Text style={styles.emptyText}>
              {facts?.host !== undefined
                ? `This view's tenancy is held by client "${facts.host}", which is not connected right now — the view waits for that client; it never migrates silently. Reopen that client, or stop the process and spawn with a different offer.`
                : `Nothing is hosting this view yet. It is reserved to offer "${facts?.offer ?? "?"}" — start the client that announces that offer. For the bridge:`}
            </Text>
            {facts?.host === undefined ? (
              <Text style={styles.command} selectable>
                {`node clients/attach-host/main.mjs --machine ${origin} --offer ${facts?.offer ?? "external-browser"}`}
              </Text>
            ) : null}
            <Text style={styles.emptyText}>This panel turns live the moment the reserved host connects — the machine refuses any other client at the wire.</Text>
          </View>
        )}
      </View>
    )
  }
  if (Platform.OS !== "web") {
    return (
      <View style={styles.empty}>
        <Text style={styles.emptyText}>{`"${view.title}" is live at the process — no embedded frame on this platform.`}</Text>
      </View>
    )
  }
  return (
    <View style={styles.fill}>
      <View style={styles.bar}>
        <Text style={styles.title} numberOfLines={1}>
          {view.title}
        </Text>
        <Text style={styles.standing} numberOfLines={1}>
          live — input goes to the program, not the record
        </Text>
      </View>
      {createElement("iframe", {
        src: view.url,
        title: view.title,
        // §11.17: the `live-view` authority profile, whole — the
        // process's own origin, no machine authority.
        sandbox: EMBED_AUTHORITY["live-view"],
        style: { width: "100%", height: "100%", border: "none", backgroundColor: color.surface },
      })}
    </View>
  )
}

/** The <webview> element's face to this module — the OOPIF guest the
 * page composites like any other box: dialogs z-index above it, a
 * zero-sized element keeps living (content, logins, audio intact). */
type WebviewElement = HTMLElement &
  Readonly<{
    getWebContentsId: () => number
    addEventListener: (name: string, handler: (event: unknown) => void) => void
    removeEventListener: (name: string, handler: (event: unknown) => void) => void
  }>

/** THE PERSISTENT SEAT's face (§12.8): the guest browser as a DOM
 * <webview> — it composites INSIDE the page, so the occlusion law,
 * the frozen-face snapshots and the bounds plumbing of the native-
 * view era are simply gone; the settings sheet covers it the way any
 * sheet covers any box. The shell binds the machine's wire to this
 * guest (attach.connect) and owns what the DOM cannot: the drive
 * facade, the hand sense, the session memory. Mounted by the seat
 * for the VIEW's lifetime — never a tab's. */
export const ShellAttachPane = ({ view }: { view: LiveViewEntry }) => {
  const [holder, setHolder] = useState<"user" | "model" | null>(null)
  const [fault, setFault] = useState<string | undefined>(undefined)
  // The CONTENT's own title — the guest element speaks it directly;
  // client-side chrome that never touches the machine or the record.
  const [contentTitle, setContentTitle] = useState<string | undefined>(undefined)
  // The wake address resolves BEFORE the guest exists (shell memory:
  // last address under the product's identity, or the start page) —
  // a restarted stack once greeted the user with a search box where
  // their page had been.
  const [src, setSrc] = useState<string | undefined>(undefined)
  const guestRef = useRef<WebviewElement | null>(null)
  const session = view.line === "" ? undefined : { line: view.line, name: `live:${view.process}` }
  useEffect(() => {
    const attach = shellOf()?.attach
    if (attach === undefined) return
    let alive = true
    void attach.wake(session).then((address) => {
      if (alive && address !== undefined) setSrc(address)
    })
    const off = attach.onEvent((event) => {
      if (event.url !== view.url || !alive) return
      if (event.kind === "status") setHolder(event.holder ?? null)
      if (event.kind === "ended") setFault("the view ended — the record keeps what it delivered")
    })
    return () => {
      alive = false
      off()
    }
  }, [view.url])
  useEffect(() => {
    const attach = shellOf()?.attach
    const guest = guestRef.current
    if (attach === undefined || guest === null || src === undefined) return
    let alive = true
    let bound = false
    const onReady = (): void => {
      if (bound) return
      bound = true
      try {
        const id = guest.getWebContentsId()
        void attach.connect(view.url, id, session).then((answer) => {
          if (alive && !answer.ok) setFault(answer.error ?? "the shell could not bind the pane")
        })
      } catch (error) {
        if (alive) setFault(error instanceof Error ? error.message : String(error))
      }
    }
    const onTitle = (event: unknown): void => {
      const title = (event as { title?: unknown }).title
      if (typeof title === "string") setContentTitle(title.slice(0, 120))
    }
    const onDead = (): void => setFault("the pane's process died — close and reopen its view")
    // A remembered address that no longer answers still means a live
    // pane: fall back to the start page (the human's way in), never a
    // bare Chromium error with no address bar. One shot, wake only —
    // later navigation failures are the page's own honest story.
    let fellBack = false
    const onFail = (event: unknown): void => {
      const failed = event as { errorCode?: number; validatedURL?: string; isMainFrame?: boolean }
      if (fellBack || failed.isMainFrame === false || failed.errorCode === -3 || failed.validatedURL !== src) return
      fellBack = true
      void attach.wake(undefined).then((address) => {
        if (alive && address !== undefined && address !== src) setSrc(address)
      })
    }
    guest.addEventListener("dom-ready", onReady)
    guest.addEventListener("page-title-updated", onTitle)
    guest.addEventListener("render-process-gone", onDead)
    guest.addEventListener("did-fail-load", onFail)
    return () => {
      alive = false
      guest.removeEventListener("dom-ready", onReady)
      guest.removeEventListener("page-title-updated", onTitle)
      guest.removeEventListener("render-process-gone", onDead)
      guest.removeEventListener("did-fail-load", onFail)
    }
  }, [src, view.url])
  return (
    <View style={styles.fill}>
      <View style={styles.bar}>
        <Text style={styles.title} numberOfLines={1}>
          {contentTitle === undefined || contentTitle === "" ? view.title : `${view.title} · ${contentTitle}`}
        </Text>
        <Text style={holder === "model" ? styles.driving : styles.standing} numberOfLines={1}>
          {fault ?? (holder === "model" ? "agent is driving" : "in-dock — your input is native and off the record")}
        </Text>
      </View>
      <View style={styles.fill} collapsable={false}>
        {src !== undefined &&
          createElement("webview", {
            ref: guestRef,
            src,
            partition: "persist:attach",
            webpreferences: "sandbox=yes",
            allowpopups: "true",
            style: { width: "100%", height: "100%", background: "#ffffff" },
          })}
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  fill: { flex: 1, minHeight: 0 },
  bar: { flexDirection: "row", alignItems: "baseline", gap: 8, paddingHorizontal: 10, paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: color.border },
  title: { fontWeight: "600", fontSize: 13, color: color.ink, flexShrink: 1 },
  standing: { fontSize: 11, color: color.inkMuted, flexShrink: 1 },
  driving: { fontSize: 11, color: color.accent, fontWeight: "600", flexShrink: 1 },
  empty: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24 },
  emptyText: { fontSize: 13, color: color.inkMuted, textAlign: "center" },
  attachHelp: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 10 },
  command: { fontSize: 12, fontFamily: Platform.OS === "web" ? "ui-monospace, monospace" : "monospace", color: color.ink, backgroundColor: color.surface, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 4, borderWidth: 1, borderColor: color.border },
})
