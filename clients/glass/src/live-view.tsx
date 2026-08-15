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
    // the shell composites the real browser over this pane's
    // rectangle; the wire, the driving facade and the hand sense are
    // the shell's (clients/desktop). Presence follows visibility:
    // hosting begins when this pane renders and ends when it unmounts.
    return <ShellAttachPane view={view} />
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

/** THE OCCLUSION LAW: the shell composites the native pane ABOVE the
 * whole page, so the page's own layered surfaces (the settings sheet,
 * a narrow-mode dock, any future overlay) can never paint over it.
 * The one source of truth for what stands on top is the painted DOM
 * itself — probe the pane's rectangle (center + four inset corners)
 * and if any probe's topmost element lies outside the pane's own box,
 * something covers it: the pane's rectangle becomes EMPTY until the
 * cover leaves. No overlay registry to forget, nothing to drift. */
const probePoints = (x: number, y: number, width: number, height: number): ReadonlyArray<readonly [number, number]> => {
  const inset = 3
  return [
    [x + width / 2, y + height / 2],
    [x + inset, y + inset],
    [x + width - inset, y + inset],
    [x + inset, y + height - inset],
    [x + width - inset, y + height - inset],
  ]
}

const HIDDEN_BOUNDS = { x: 0, y: 0, width: 0, height: 0 } as const

const coveredAt = (node: HTMLElement, x: number, y: number, width: number, height: number): boolean =>
  probePoints(x, y, width, height).some(([px, py]) => {
    const top = node.ownerDocument.elementFromPoint(px, py)
    return top !== null && top !== node && !node.contains(top)
  })

const ShellAttachPane = ({ view }: { view: LiveViewEntry }) => {
  const boxRef = useRef<View>(null)
  const [holder, setHolder] = useState<"user" | "model" | null>(null)
  const [fault, setFault] = useState<string | undefined>(undefined)
  // The CONTENT's own title — client-side chrome from the shell seam:
  // the seat label is the machine's, what sits in the seat names
  // itself here and never touches the record.
  const [contentTitle, setContentTitle] = useState<string | undefined>(undefined)
  useEffect(() => {
    const attach = shellOf()?.attach
    if (attach === undefined) return
    let alive = true
    let placed = false
    const measure = (): void => {
      const node = boxRef.current
      node?.measureInWindow((x, y, width, height) => {
        if (!alive || width <= 0 || height <= 0) return
        const dom = node as unknown as HTMLElement
        const bounds = typeof dom.ownerDocument?.elementFromPoint === "function" && coveredAt(dom, x, y, width, height) ? HIDDEN_BOUNDS : { x, y, width, height }
        if (placed) {
          attach.place(view.url, bounds)
          return
        }
        placed = true
        // §5.13 at the shell's memory: the pane's stable identity IS
        // the arrangement's — `live:<process>`. A display title once
        // stood in the name and drifted (a view retitles as it
        // navigates), so recall missed and a restart greeted the user
        // with the start page under a remembered page's title.
        const session = view.line === "" ? undefined : { line: view.line, name: `live:${view.process}` }
        void attach.host(view.url, bounds, session).then((answer) => {
          if (alive && !answer.ok) setFault(answer.error ?? "the shell could not host the pane")
        })
      })
    }
    // The rectangle follows layout, scroll and window changes — the
    // shell composites, the product owns the geometry (§12.9's owner
    // law at the pane scale). DOM mutations re-measure within a frame
    // so an overlay's rise or fall moves the pane at once, not on the
    // next beat.
    const timer = setInterval(measure, 400)
    measure()
    let queued = false
    const held = globalThis as { MutationObserver?: typeof MutationObserver; document?: Document; requestAnimationFrame?: (callback: () => void) => number }
    const observer =
      held.MutationObserver === undefined || held.document === undefined
        ? undefined
        : new held.MutationObserver(() => {
            if (queued) return
            queued = true
            const settle = (): void => {
              queued = false
              measure()
            }
            if (held.requestAnimationFrame === undefined) settle()
            else held.requestAnimationFrame(settle)
          })
    if (observer !== undefined && held.document !== undefined) observer.observe(held.document.body, { childList: true, subtree: true })
    const off = attach.onEvent((event) => {
      if (event.url !== view.url || !alive) return
      if (event.kind === "status") setHolder(event.holder ?? null)
      if (event.kind === "title") setContentTitle(event.title)
      if (event.kind === "ended") setFault("the view ended — the record keeps what it delivered")
    })
    return () => {
      alive = false
      clearInterval(timer)
      observer?.disconnect()
      off()
      attach.release(view.url)
    }
  }, [view.url])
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
      <View ref={boxRef} style={styles.fill} collapsable={false} />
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
