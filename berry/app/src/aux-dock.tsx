import { Ionicons } from "@expo/vector-icons"
import { useEffect, useMemo, useState } from "react"
import { Image, Linking, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native"

import { BerryApi } from "./api"
import { DomMedia, DomPdf, type GalleryEntry } from "./attachments"
import { BlockPane } from "./block-pane"
import { ExportTray } from "./export-tray"
import { CHIP_ICON } from "./chip"
import { DocView } from "./doc-view"
import { faceHistoryOf, type FaceFact } from "./feed"
import { readingOf } from "./reading"
import { HeadSurface } from "./head-surface"
import { paneId, paneLabel, type Pane, type ScreenName } from "./panes"
import { ScreenFrame } from "./screen"
import { color } from "./theme"

/**
 * THE AUX DOCK: what stands beside the conversation — one active pane
 * at full height, the open panes as a strip of chips above it. A
 * `name` pane is a `screen/<name>` key's PRESENT face: the block
 * resolves through the machine index on every render, so a re-store
 * swaps the face in place and a cleared name states its takedown
 * (§12.4) — the pane never pins a block. Acts return on the pane's
 * owning head (§12.2), and a refused act is stated, never swallowed
 * (§14.10). The frame door still decides every block's road — this
 * dock re-decides nothing.
 */
const paneIcon = (pane: Pane): keyof typeof Ionicons.glyphMap =>
  pane.kind === "head" ? CHIP_ICON.head : pane.kind === "name" ? CHIP_ICON.screen : pane.kind === "block" ? CHIP_ICON.block : CHIP_ICON[pane.entry.kind]

/** A face's readings: its live page, its SOURCE (the reader's Doc|Raw
 * gesture), and — for a NAME — its History: the record's past namings.
 * One segmented bar above the face. */
type FaceMode = "live" | "raw" | "past"

const FaceBar = ({ mode, onMode, withPast = false }: { mode: FaceMode; onMode: (mode: FaceMode) => void; withPast?: boolean }) => {
  const segment = (value: FaceMode, label: string) => (
    <Pressable accessibilityLabel={`${label} face`} style={[styles.mode, mode === value && styles.modeOn]} onPress={() => onMode(value)}>
      <Text style={[styles.modeText, mode === value && styles.modeTextOn]}>{label}</Text>
    </Pressable>
  )
  return (
    <View style={styles.bar}>
      <View style={styles.modes}>
        {segment("live", "Live")}
        {segment("raw", "Raw")}
        {withPast && segment("past", "History")}
      </View>
    </View>
  )
}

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
              name={fact.block === null ? "close-circle-outline" : CHIP_ICON.screen}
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

const FilePaneBody = ({
  head,
  entry,
  onAct,
  raw,
  onRaw,
}: {
  head: string
  entry: GalleryEntry
  onAct: (head: string, block: string, report: Parameters<NonNullable<Parameters<typeof ScreenFrame>[0]["onReport"]>>[0]) => void
  raw: boolean
  onRaw: (raw: boolean) => void
}) => {
  const [broken, setBroken] = useState(false)
  if (entry.kind === "closure") return null
  if (entry.kind === "image" && entry.uri !== undefined && !broken) {
    return <Image source={{ uri: entry.uri }} style={styles.fillImage} resizeMode="contain" onError={() => setBroken(true)} accessibilityLabel={entry.name} />
  }
  // §12.2: pdf is on the substrate-drawn list — the dock hands the
  // byte road to the browser's own raster, re-deciding nothing.
  if (entry.kind === "pdf" && entry.uri !== undefined && Platform.OS === "web") {
    return (
      <View style={styles.fill}>
        <DomPdf uri={entry.uri} title={entry.name} />
      </View>
    )
  }
  if ((entry.kind === "video" || entry.kind === "audio") && entry.uri !== undefined && Platform.OS === "web") {
    return (
      <View style={styles.mediaBody}>
        <DomMedia tag={entry.kind} uri={entry.uri} autoPlay />
      </View>
    )
  }
  if (entry.kind === "screen" && entry.uri !== undefined) {
    const block = entry.block
    // A screen shows its live face by default and its SOURCE one
    // toggle away — the door's source gesture (§12.4): an html blob's
    // text, a tree's own manifest.
    const source = entry.read
    return (
      <View style={styles.fill}>
        {source !== undefined && Platform.OS === "web" && <FaceBar mode={raw ? "raw" : "live"} onMode={(mode) => onRaw(mode === "raw")} />}
        {raw && source !== undefined && Platform.OS === "web" ? (
          <DocView uri={source} name={entry.name} reading="code" />
        ) : (
          <ScreenFrame fill uri={entry.uri} title={entry.name} onReport={block === undefined ? undefined : (report) => onAct(head, block, report)} />
        )}
      </View>
    )
  }
  // A text-bearing file reads in place — the dock is the reading
  // column: markdown rendered, code highlighted, raw one toggle away —
  // fed by the door's one source gesture (§12.4).
  const reading = entry.mediaType === undefined ? undefined : readingOf(entry.name, entry.mediaType)
  if (reading !== undefined && entry.read !== undefined && Platform.OS === "web") {
    return <DocView uri={entry.read} name={entry.name} reading={reading} />
  }
  return (
    <View style={styles.fileIdentity}>
      <Ionicons name={CHIP_ICON[entry.kind]} size={44} color={color.inkMuted} />
      <Text style={styles.fileName} numberOfLines={2}>
        {entry.name}
      </Text>
      <Text style={styles.fileMeta}>{entry.meta}</Text>
      {entry.open !== undefined && (
        <Pressable accessibilityLabel={`Open ${entry.name}`} style={styles.openButton} onPress={() => void Linking.openURL(entry.open as string)}>
          <Ionicons name="open-outline" size={15} color={color.onAccent} />
          <Text style={styles.openButtonText}>Open</Text>
        </Pressable>
      )}
    </View>
  )
}

export const AuxDock = ({
  serverUrl,
  panes,
  active,
  screens,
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
  screens: readonly ScreenName[]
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

      {pane === undefined ? (
        <View style={styles.empty}>
          <Text style={styles.emptyText}>Nothing beside — open a screen or a head</Text>
        </View>
      ) : pane.kind === "head" ? (
        <HeadSurface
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
      ) : pane.kind === "name" ? (
        (() => {
          const face = screens.find((screen) => screen.head === pane.head && screen.key === pane.key)
          if (face === undefined) {
            return (
              <View style={styles.empty}>
                <Text style={styles.emptyText}>{`${pane.key.slice("screen/".length)} — taken down`}</Text>
              </View>
            )
          }
          // The name's PRESENT face, live by default — its source one
          // toggle away (the door's source gesture is total: a blob's
          // text, an immediate screen's words, a manifest's own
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
                // immediate screen's words read the same way.
                <DocView uri={api.screenSourceUrl(face.block)} name={`${pane.key}.html`} reading="code" />
              ) : mode === "past" ? (
                <PastFaces
                  api={api}
                  head={pane.head}
                  name={pane.key}
                  onOpen={(block) =>
                    onOpenBeside(pane.head, {
                      kind: "screen",
                      key: block,
                      name: `${pane.key.slice("screen/".length)} · ${block.slice("sha256:".length, "sha256:".length + 8)}`,
                      meta: "past face",
                      mediaType: "text/html",
                      uri: api.screenUrl(block),
                      open: api.screenUrl(block),
                      read: api.screenSourceUrl(block),
                      block,
                    })
                  }
                />
              ) : (
                <ScreenFrame fill uri={api.screenUrl(face.block)} title={pane.key} onReport={(report) => act(pane.head, face.block, report)} />
              )}
            </View>
          )
        })()
      ) : (
        <FilePaneBody head={pane.head} entry={pane.entry} onAct={act} raw={modeOf(activeId) === "raw"} onRaw={(next) => setMode(activeId, next ? "raw" : "live")} />
      )}

      <ExportTray api={api} roots={exportRoots} onRemove={onToggleExport} onClear={onClearExport} />
    </View>
  )
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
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
  bar: { flexDirection: "row", justifyContent: "flex-end", paddingHorizontal: 10, paddingTop: 8, backgroundColor: color.surface },
  modes: { flexDirection: "row", backgroundColor: color.fill, borderRadius: 8, padding: 2, gap: 2 },
  mode: { borderRadius: 6, paddingHorizontal: 10, paddingVertical: 3 },
  modeOn: { backgroundColor: color.surface },
  modeText: { fontSize: 12, color: color.inkSecondary },
  modeTextOn: { color: color.ink, fontWeight: "600" },
  empty: { flex: 1, alignItems: "center", justifyContent: "center", padding: 20 },
  emptyText: { color: color.inkMuted, fontSize: 13, textAlign: "center" },
  fillImage: { flex: 1, alignSelf: "stretch", backgroundColor: color.fill },
  mediaBody: { flex: 1, alignItems: "center", justifyContent: "center", padding: 12 },
  fileIdentity: { flex: 1, alignItems: "center", justifyContent: "center", gap: 6, padding: 20 },
  fileName: { color: color.ink, fontSize: 15, fontWeight: "600", textAlign: "center" },
  fileMeta: { color: color.inkMuted, fontSize: 12 },
  openButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: color.accent,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 8,
    marginTop: 10,
  },
  openButtonText: { color: color.onAccent, fontSize: 13, fontWeight: "600" },
})
