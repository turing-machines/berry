import { Ionicons } from "@expo/vector-icons"
import { useMemo, useState } from "react"
import { Image, Linking, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native"

import { BerryApi } from "./api"
import { DomMedia, type GalleryEntry } from "./attachments"
import { CHIP_ICON } from "./chip"
import { DocView } from "./doc-view"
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
  pane.kind === "head" ? CHIP_ICON.head : pane.kind === "name" ? CHIP_ICON.screen : CHIP_ICON[pane.entry.kind]

/** A live page's second face is its SOURCE: the same segmented gesture
 * as the reader's Doc|Raw, standing above the frame. */
const LiveRawBar = ({ raw, onMode }: { raw: boolean; onMode: (raw: boolean) => void }) => (
  <View style={styles.bar}>
    <View style={styles.modes}>
      <Pressable accessibilityLabel="live page" style={[styles.mode, !raw && styles.modeOn]} onPress={() => onMode(false)}>
        <Text style={[styles.modeText, !raw && styles.modeTextOn]}>Live</Text>
      </Pressable>
      <Pressable accessibilityLabel="page source" style={[styles.mode, raw && styles.modeOn]} onPress={() => onMode(true)}>
        <Text style={[styles.modeText, raw && styles.modeTextOn]}>Raw</Text>
      </Pressable>
    </View>
  </View>
)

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
  if ((entry.kind === "video" || entry.kind === "audio") && entry.uri !== undefined && Platform.OS === "web") {
    return (
      <View style={styles.mediaBody}>
        <DomMedia tag={entry.kind} uri={entry.uri} />
      </View>
    )
  }
  if (entry.kind === "screen" && entry.uri !== undefined) {
    const block = entry.block
    // An html blob shows its live face by default and its SOURCE one
    // toggle away; a tree chip has no single source, so no toggle.
    const source = entry.open
    return (
      <View style={styles.fill}>
        {source !== undefined && Platform.OS === "web" && <LiveRawBar raw={raw} onMode={onRaw} />}
        {raw && source !== undefined && Platform.OS === "web" ? (
          <DocView uri={source} name={entry.name} reading="code" />
        ) : (
          <ScreenFrame fill uri={entry.uri} title={entry.name} onReport={block === undefined ? undefined : (report) => onAct(head, block, report)} />
        )}
      </View>
    )
  }
  // A text-bearing file reads in place — the dock is the reading
  // column: markdown rendered, code highlighted, raw one toggle away.
  const reading = entry.mediaType === undefined ? undefined : readingOf(entry.name, entry.mediaType)
  if (reading !== undefined && entry.open !== undefined && Platform.OS === "web") {
    return <DocView uri={entry.open} name={entry.name} reading={reading} />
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
  work,
  onToggleWork,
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
  work: boolean
  onToggleWork: () => void
}) => {
  const api = useMemo(() => new BerryApi(serverUrl), [serverUrl])
  // §14.10: a refused act is stated, never swallowed.
  const [actNote, setActNote] = useState<string>()
  // Which panes show their SOURCE instead of their live face.
  const [rawPanes, setRawPanes] = useState<ReadonlySet<string>>(new Set())
  const setRaw = (id: string, raw: boolean): void => {
    setRawPanes((prior) => {
      const next = new Set(prior)
      if (raw) next.add(id)
      else next.delete(id)
      return next
    })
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
          work={work}
          onToggleWork={onToggleWork}
        />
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
          // toggle away (a manifest-named face has no single source;
          // the reader then states what it could not fetch).
          const raw = rawPanes.has(activeId)
          return (
            <View style={styles.fill}>
              {Platform.OS === "web" && <LiveRawBar raw={raw} onMode={(next) => setRaw(activeId, next)} />}
              {raw ? (
                <DocView uri={api.bytesUrl(face.block)} name={`${pane.key}.html`} reading="code" />
              ) : (
                <ScreenFrame fill uri={api.screenUrl(face.block)} title={pane.key} onReport={(report) => act(pane.head, face.block, report)} />
              )}
            </View>
          )
        })()
      ) : (
        <FilePaneBody head={pane.head} entry={pane.entry} onAct={act} raw={rawPanes.has(activeId)} onRaw={(next) => setRaw(activeId, next)} />
      )}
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
