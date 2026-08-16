import { Ionicons } from "@expo/vector-icons"
import { useEffect, useMemo, useState } from "react"
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native"

import { BerryApi } from "../../packages/protocol/api"
import { EntryPreview, FaceBar, type FaceMode } from "./attachments"
import { BlockPane } from "./block-pane"
import { ExportTray } from "./export-tray"
import { CHIP_ICON } from "./chip"
import { DocView } from "./doc-view"
import type { GalleryEntry } from "./entry"
import { faceHistoryOf, type FaceFact } from "./feed"
import { HeadPane } from "./head-pane"
import { LiveViewMount, ShellAttachPane } from "./live-view"
import { paneId, paneLabel, slotProcessOf, type LiveViewEntry, type Pane, type SurfaceName } from "./panes"
import { PageFrame, type PageReport } from "./page"
import { shellOf } from "../../packages/shell-api/shell-api"
import { color } from "../../packages/ui/theme"

/**
 * THE AUX DOCK: what stands beside the conversation — one active pane
 * at full height, the open panes as a strip of chips above it. A
 * `name` pane is a `surface/<name>` key's PRESENT face: the block
 * resolves through the machine index on every render, so a re-store
 * swaps the face in place and a cleared name states its takedown
 * (§12.4) — the pane never pins a block. Acts return on the pane's
 * owning head (§12.2), and a refused act is stated, never swallowed
 * (§14.10). The frame door still decides every block's road — this
 * dock re-decides nothing.
 */
const paneIcon = (pane: Pane): keyof typeof Ionicons.glyphMap =>
  pane.kind === "head"
    ? CHIP_ICON.head
    : pane.kind === "name"
      ? CHIP_ICON.page
      : pane.kind === "block"
        ? CHIP_ICON.block
        : pane.kind === "live-view"
          ? "pulse-outline"
          : CHIP_ICON[pane.entry.kind]

/** §12.4: the record already holds every naming — History lists them
 * (window-deep, newest first); a tap opens that past face read-only
 * beside. The glass never re-stores a name, so a revert stays the
 * model's act to perform. */
const PastFaces = ({ api, head, name, onOpen }: { api: BerryApi; head: string; name: string; onOpen: (block: string) => void }) => {
  const [facts, setFacts] = useState<readonly FaceFact[]>()
  const [note, setNote] = useState<string>()
  useEffect(() => {
    let alive = true
    api
      .record(head)
      .then((page) => {
        if (alive) setFacts(faceHistoryOf(page, name))
      })
      .catch((cause: unknown) => {
        if (alive) setNote(cause instanceof Error ? cause.message : String(cause))
      })
    return () => {
      alive = false
    }
  }, [api, head, name])
  if (note !== undefined) return <Text style={styles.actNote}>{note}</Text>
  if (facts === undefined || facts.length === 0) {
    return (
      <View style={styles.empty}>
        <Text style={styles.emptyText}>{facts === undefined ? "Reading the record" : "No namings in the visible record"}</Text>
      </View>
    )
  }
  return (
    <ScrollView style={styles.fill}>
      {facts
        .map((fact, at) => (
          <Pressable
            key={fact.at}
            accessibilityLabel={fact.block === null ? `face ${at + 1} taken down` : `open face ${at + 1}`}
            style={styles.pastRow}
            disabled={fact.block === null}
            onPress={() => {
              if (fact.block !== null) onOpen(fact.block)
            }}
          >
            <Ionicons
              name={fact.block === null ? "close-circle-outline" : CHIP_ICON.page}
              size={14}
              color={fact.block === null ? color.inkMuted : color.accent}
            />
            <Text style={styles.pastText}>{`face ${at + 1}${at === facts.length - 1 ? " · present" : ""}`}</Text>
            <Text style={styles.pastMeta} numberOfLines={1}>
              {fact.block === null ? "taken down" : fact.block.slice("sha256:".length, "sha256:".length + 12)}
            </Text>
          </Pressable>
        ))
        .reverse()}
    </ScrollView>
  )
}

/** The dock's file pane: THE ONE fallback chain (attachments.tsx
 * EntryPreview) in the pane seat, with the dock's Live|Raw instrument
 * riding on the page branch. A second chain once lived here and
 * diverged from the viewer's. */
const FilePaneBody = ({
  head,
  entry,
  onAct,
  raw,
  onRaw,
}: {
  head: string
  entry: GalleryEntry
  onAct: (head: string, block: string, report: Parameters<NonNullable<Parameters<typeof EntryPreview>[0]["onReport"]>>[1]) => void
  raw: boolean
  onRaw: (raw: boolean) => void
}) => {
  if (entry.kind === "closure") return null
  return <EntryPreview entry={entry} seat="pane" onReport={(block, report) => onAct(head, block, report)} raw={raw} onRaw={onRaw} />
}

/** §12: the live face of a surface slot. A slot naming showable bytes
 * shows them as a page; a slot naming a PROCESS ({"process": ...})
 * resolves through the live index to that process's view and dies with
 * it — the record never holds the address, only the reference.
 * MODULE-scoped: a component minted inside a render is a new type each
 * time, and React remounts the face — an iframe reload on every index
 * notice, where §12.4 promises a swap in place. */
const SlotFace = ({
  api,
  block,
  title,
  views,
  liveProcesses,
  onReport,
}: {
  api: BerryApi
  block: string
  title: string
  views: readonly LiveViewEntry[]
  liveProcesses: ReadonlySet<string>
  onReport: (report: PageReport) => void
}) => {
  const [processRef, setProcessRef] = useState<string | null | undefined>(undefined)
  useEffect(() => {
    let alive = true
    setProcessRef(undefined)
    api
      .block(block)
      .then((envelope) => {
        if (alive) setProcessRef(slotProcessOf(envelope.payload) ?? null)
      })
      .catch(() => {
        if (alive) setProcessRef(null)
      })
    return () => {
      alive = false
    }
  }, [api, block])
  if (processRef === undefined) return <View style={styles.fill} />
  if (processRef !== null) return <LiveViewMount view={views.find((view) => view.process === processRef)} alive={liveProcesses.has(processRef)} />
  return <PageFrame fill uri={api.pageUrl(block)} title={title} onReport={onReport} />
}

export const AuxDock = ({
  serverUrl,
  panes,
  active,
  surfaces,
  views,
  liveProcesses,
  onActivate,
  onClose,
  onToggleHead,
  openHeads,
  onOpenBeside,
  onOpenName,
  onOpenBlock,
  exportRoots,
  onToggleExport,
  onClearExport,
}: {
  serverUrl: string
  panes: readonly Pane[]
  active: string
  surfaces: readonly SurfaceName[]
  /** §11.17: the published live views — resolved per render, so a
   * dead process's pane shows its ending, never a stale address. */
  views: readonly LiveViewEntry[]
  /** §12: every LIVE process id — a viewless live process reads
   * "no view published", never "ended". */
  liveProcesses: ReadonlySet<string>
  onActivate: (id: string) => void
  onClose: (id: string) => void
  onToggleHead: (head: string) => void
  openHeads: ReadonlySet<string>
  onOpenBeside: (head: string, entry: GalleryEntry) => void
  onOpenName: (head: string, key: string) => void
  /** The record's master–detail: a block's parents and part references
   * open their own inspectors beside. */
  onOpenBlock: (block: string) => void
  /** §10.6: the export tray — roots gathered across inspectors for one
   * multi-root bundle; state lives above the dock so a dock toggle
   * never drops the gathering. */
  exportRoots: readonly string[]
  onToggleExport: (block: string) => void
  onClearExport: () => void
}) => {
  const api = useMemo(() => new BerryApi(serverUrl), [serverUrl])
  // §14.10: a refused act is stated, never swallowed.
  const [actNote, setActNote] = useState<string>()
  // Which face each pane shows: live (the default), its source, or —
  // for a name — the record's naming history.
  const [paneModes, setPaneModes] = useState<ReadonlyMap<string, FaceMode>>(new Map())

  const modeOf = (id: string): FaceMode => paneModes.get(id) ?? "live"
  const setMode = (id: string, mode: FaceMode): void => {
    setPaneModes((prior) => new Map(prior).set(id, mode))
  }

  const act = (head: string, block: string, report: Readonly<{ event: unknown }> | Readonly<{ fault: unknown }>): void => {
    void api
      .act(head, block, report as Parameters<BerryApi["act"]>[2])
      .then(() => setActNote(undefined))
      .catch((cause: unknown) => setActNote(cause instanceof Error ? cause.message : String(cause)))
  }

  const pane = panes.find((held) => paneId(held) === active) ?? panes[0]
  const activeId = pane === undefined ? "" : paneId(pane)

  // THE PERSISTENT SEATS (§12.8): every attach view reserved to this
  // shell's own offer holds a seat for exactly the VIEW's lifetime —
  // the guest browser is a DOM <webview> that must never remount on a
  // tab switch (a switch once killed it mid-song and the return
  // reloaded from scratch). The active seat fills the content area;
  // the others stand zero-sized, content and audio intact. The seat
  // list derives from the live index alone: a dead process leaves it,
  // and the guest leaves with it.
  const shell = shellOf()
  const seats = shell?.attach === undefined ? [] : views.filter((view) => view.transport === "attach" && view.attach?.offer === shell.capabilities.attachOffer)

  return (
    <View style={styles.fill}>
      {panes.length > 0 && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.strip} contentContainerStyle={styles.stripContent}>
          {panes.map((held) => {
            const id = paneId(held)
            const isActive = pane !== undefined && paneId(pane) === id
            return (
              <Pressable
                key={id}
                accessibilityLabel={`pane ${paneLabel(held)}`}
                style={[styles.chip, isActive && styles.chipActive]}
                onPress={() => onActivate(id)}
              >
                <Ionicons name={paneIcon(held)} size={12} color={isActive ? color.accent : color.inkMuted} />
                <Text style={[styles.chipText, isActive && styles.chipTextActive]} numberOfLines={1}>
                  {paneLabel(held)}
                </Text>
                <Pressable accessibilityLabel={`close pane ${paneLabel(held)}`} onPress={() => onClose(id)} hitSlop={6}>
                  <Ionicons name="close" size={12} color={color.inkMuted} />
                </Pressable>
              </Pressable>
            )
          })}
        </ScrollView>
      )}

      {actNote !== undefined && (
        <Pressable onPress={() => setActNote(undefined)}>
          <Text style={styles.actNote} numberOfLines={2}>
            {actNote}
          </Text>
        </Pressable>
      )}

      <View style={styles.content}>
      {pane === undefined ? (
        <View style={styles.empty}>
          <Text style={styles.emptyText}>Nothing beside — open a surface or a head</Text>
        </View>
      ) : pane.kind === "head" ? (
        <HeadPane
          serverUrl={serverUrl}
          head={pane.head}
          embedded
          onToggleHead={onToggleHead}
          openHeads={openHeads}
          onOpenBeside={onOpenBeside}
          onOpenName={onOpenName}
        />
      ) : pane.kind === "block" ? (
        <BlockPane serverUrl={serverUrl} block={pane.block} onOpenBlock={onOpenBlock} exportRoots={exportRoots} onToggleExport={onToggleExport} />
      ) : pane.kind === "live-view" ? (
        // §11.17: the mount resolves the address through the index on
        // every render — the pane holds the process identity only.
        <LiveViewMount view={views.find((view) => view.process === pane.process)} alive={liveProcesses.has(pane.process)} />
      ) : pane.kind === "name" ? (
        (() => {
          const face = surfaces.find((surface) => surface.head === pane.head && surface.key === pane.key)
          if (face === undefined) {
            return (
              <View style={styles.empty}>
                <Text style={styles.emptyText}>{`${pane.key.slice("surface/".length)} — taken down`}</Text>
              </View>
            )
          }
          // The name's PRESENT face, live by default — its source one
          // toggle away (the door's source gesture is total: a blob's
          // text, an immediate page's words, a manifest's own
          // entries), and its
          // naming History a second toggle away (§12.4: the record
          // holds every presentation fact; a past face opens beside,
          // read-only — the glass never re-stores).
          const mode = modeOf(activeId)
          return (
            <View style={styles.fill}>
              {Platform.OS === "web" && <FaceBar mode={mode} onMode={(next) => setMode(activeId, next)} withPast />}
              {mode === "raw" ? (
                // §12.2: the door's source face — a blob's bytes and an
                // immediate page's words read the same way. The name is
                // the slot's own — no invented extension: a guessed
                // `.html` once highlighted a markdown report as XML.
                <DocView uri={api.pageSourceUrl(face.block)} name={pane.key} reading="code" />
              ) : mode === "past" ? (
                <PastFaces
                  api={api}
                  head={pane.head}
                  name={pane.key}
                  onOpen={(block) =>
                    onOpenBeside(pane.head, {
                      kind: "page",
                      key: block,
                      name: `${pane.key.slice("surface/".length)} · ${block.slice("sha256:".length, "sha256:".length + 8)}`,
                      meta: "past face",
                      mediaType: "text/html",
                      uri: api.pageUrl(block),
                      open: api.pageUrl(block),
                      read: api.pageSourceUrl(block),
                      block,
                    })
                  }
                />
              ) : (
                <SlotFace api={api} block={face.block} title={pane.key} views={views} liveProcesses={liveProcesses} onReport={(report) => act(pane.head, face.block, report)} />
              )}
            </View>
          )
        })()
      ) : (
        <FilePaneBody head={pane.head} entry={pane.entry} onAct={act} raw={modeOf(activeId) === "raw"} onRaw={(next) => setMode(activeId, next ? "raw" : "live")} />
      )}
      {seats.map((seat) => {
        const shown = pane !== undefined && pane.kind === "live-view" && pane.process === seat.process
        return (
          <View key={seat.process} style={shown ? styles.seatShown : styles.seatHidden} pointerEvents={shown ? "auto" : "none"}>
            <ShellAttachPane view={seat} />
          </View>
        )
      })}
      </View>

      <ExportTray api={api} roots={exportRoots} onRemove={onToggleExport} onClear={onClearExport} />
    </View>
  )
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: { flex: 1, minHeight: 0 },
  // The active seat fills the content area over the pane switch; a
  // resting seat is a zero-sized LIVING element (the webview canon:
  // hide by zero size, never unmount — content and audio stay).
  seatShown: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: color.panel },
  seatHidden: { position: "absolute", width: 0, height: 0, overflow: "hidden" },
  strip: { flexGrow: 0, backgroundColor: color.surface, borderBottomWidth: 1, borderBottomColor: color.border },
  stripContent: { gap: 6, paddingHorizontal: 8, paddingVertical: 6 },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderRadius: 7,
    borderWidth: 1,
    borderColor: color.border,
    backgroundColor: color.surface,
    paddingHorizontal: 8,
    paddingVertical: 4,
    maxWidth: 180,
  },
  chipActive: { backgroundColor: color.accentFill, borderColor: color.accentEdge },
  chipText: { fontSize: 12, color: color.inkSecondary, flexShrink: 1 },
  chipTextActive: { color: color.accentDeep },
  actNote: { color: color.noticeText, fontSize: 12, backgroundColor: color.noticeBg, paddingHorizontal: 10, paddingVertical: 8 },
  pastRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: color.border,
  },
  pastText: { color: color.ink, fontSize: 13, fontWeight: "600" },
  pastMeta: { flex: 1, color: color.inkMuted, fontSize: 12, textAlign: "right" },
  empty: { flex: 1, alignItems: "center", justifyContent: "center", padding: 20 },
  emptyText: { color: color.inkMuted, fontSize: 13, textAlign: "center" },
})
