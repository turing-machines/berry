import { Ionicons } from "@expo/vector-icons"
import { createElement, useEffect, useState } from "react"
import {
  ActivityIndicator,
  Image,
  Linking,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native"

import { isScreenType, type AttachmentView, type ClosureRootView } from "./feed"
import { ScreenFrame, type ScreenReport } from "./screen"

/**
 * THE ONE attachment surface (§3.6): every place attachments appear — a
 * user bubble, an assistant bubble, a pending echo, the composer strip,
 * the viewer — draws through this module. What an attachment IS lives in
 * feed.ts (`AttachmentView`); this module owns only how it draws and the
 * display model both landed and staged attachments project into.
 */

export type GalleryEntry =
  | Readonly<{ kind: "image" | "video" | "audio" | "file" | "screen"; key: string; name: string; meta: string; uri?: string; open?: string; block?: string }>
  | Readonly<{
      kind: "closure"
      key: string
      name: string
      meta: string
      blocks: number
      present?: number
      roots: readonly ClosureRootView[]
      exportUrl?: string
    }>

/** A draft attachment in the composer: glass state until the send. The
 * picked file rides along so a failed upload can retry without repicking. */
export type StagedAttachment = Readonly<{
  id: string
  name: string
  mediaType: string
  size: number
  status: "uploading" | "ready" | "failed"
  fault?: string
  blob?: string
  closure?: Readonly<{ blocks: number; roots: readonly string[] }>
  previewUrl?: string
  file?: unknown
}>

export const mediaKindOf = (mediaType: string): "image" | "video" | "audio" | "file" | "screen" =>
  isScreenType(mediaType) ? "screen" : mediaType.startsWith("image/") ? "image" : mediaType.startsWith("video/") ? "video" : mediaType.startsWith("audio/") ? "audio" : "file"

export const formatSize = (size: number): string => {
  if (size < 1024) return `${size} B`
  if (size < 1024 ** 2) return `${(size / 1024).toFixed(size < 100 * 1024 ? 1 : 0)} KB`
  if (size < 1024 ** 3) return `${(size / 1024 ** 2).toFixed(1)} MB`
  return `${(size / 1024 ** 3).toFixed(1)} GB`
}

const rootsMeta = (count: number): string => `${count} ${count === 1 ? "root" : "roots"}`

/** Landed attachments (feed) → display entries. URLs come from the API
 * seam so this module never knows the server address. */
export const entriesOfViews = (
  views: readonly AttachmentView[],
  bytesUrl: (block: string) => string,
  closureUrl: (roots: readonly string[]) => string,
  screenUrl?: (block: string) => string,
): readonly GalleryEntry[] =>
  views.map((view, at): GalleryEntry => {
    if (view.kind === "closure") {
      return {
        kind: "closure" as const,
        key: `closure-${at}`,
        name: "Bundle",
        meta: `${view.blocks} blocks · ${rootsMeta(view.roots.length)}`,
        blocks: view.blocks,
        present: view.present,
        roots: view.roots,
        exportUrl: view.roots.length === 0 ? undefined : closureUrl(view.roots.map((root) => root.id)),
      }
    }
    if (view.kind === "tree") {
      return {
        kind: "screen" as const,
        key: `${view.block}-${at}`,
        name: view.name,
        meta: `${view.files} ${view.files === 1 ? "file" : "files"} · tree`,
        // §12.2: the frame door decides any presentable block's road —
        // a manifest opens at its tree origin through the one redirect.
        ...(screenUrl === undefined ? {} : { uri: screenUrl(view.block) }),
        block: view.block,
      }
    }
    const kind = mediaKindOf(view.mediaType)
    return {
      kind,
      key: `${view.block}-${at}`,
      name: view.name ?? view.mediaType,
      meta: `${formatSize(view.size)} · ${view.mediaType}`,
      // §12: a screen's live uri is the frame door (report prelude
      // riding); its raw bytes stay one `open` away.
      uri: kind === "screen" && screenUrl !== undefined ? screenUrl(view.block) : bytesUrl(view.block),
      open: bytesUrl(view.block),
      block: view.block,
    }
  })

/** Staged and pending attachments → the same display entries, previews
 * riding as local object URLs until the record serves the bytes. */
export const entriesOfStaged = (staged: readonly StagedAttachment[]): readonly GalleryEntry[] =>
  staged.map((entry) =>
    entry.closure !== undefined
      ? {
          kind: "closure" as const,
          key: entry.id,
          name: "Bundle",
          meta: `${entry.closure.blocks} blocks · ${rootsMeta(entry.closure.roots.length)}`,
          blocks: entry.closure.blocks,
          roots: entry.closure.roots.map((id) => ({ id })),
        }
      : {
          kind: mediaKindOf(entry.mediaType),
          key: entry.id,
          name: entry.name,
          meta: `${formatSize(entry.size)} · ${entry.mediaType}`,
          uri: entry.previewUrl,
        },
  )

const TILE_ICON: Record<Exclude<GalleryEntry["kind"], "image">, keyof typeof Ionicons.glyphMap> = {
  video: "play-circle",
  audio: "musical-notes",
  file: "document-text-outline",
  closure: "cube-outline",
  screen: "globe-outline",
}

/** One tile body — the same visual in the feed gallery, the composer
 * strip and the viewer fallback. An image that fails to load degrades to
 * its file identity instead of a blank square. */
const TileBody = ({ entry, large }: { entry: GalleryEntry; large: boolean }) => {
  const [broken, setBroken] = useState(false)
  if (entry.kind === "image" && entry.uri !== undefined && !broken) {
    return <Image source={{ uri: entry.uri }} style={styles.tileImage} resizeMode="cover" onError={() => setBroken(true)} accessibilityLabel={entry.name} />
  }
  if (entry.kind === "video") {
    return (
      <View style={[styles.tileFill, styles.tileVideo]}>
        <Ionicons name="play-circle" size={large ? 44 : 30} color="#ffffff" />
        {large && (
          <Text style={styles.tileVideoName} numberOfLines={1}>
            {entry.name}
          </Text>
        )}
      </View>
    )
  }
  const icon = entry.kind === "image" ? "image-outline" : TILE_ICON[entry.kind]
  return (
    <View style={[styles.tileFill, styles.tileDoc, entry.kind === "closure" && styles.tileClosure]}>
      <Ionicons name={icon} size={large ? 30 : 24} color={entry.kind === "closure" ? "#5b4fc7" : "#5b6270"} />
      <Text style={styles.tileDocName} numberOfLines={large ? 2 : 1}>
        {entry.name}
      </Text>
      <Text style={styles.tileDocMeta} numberOfLines={1}>
        {entry.meta}
      </Text>
    </View>
  )
}

/**
 * The gallery — one attachment stands alone, several pack into a compact
 * grid. The same component serves user and assistant bubbles and the
 * pending echo; tapping opens the viewer.
 */
export const AttachmentGallery = ({ entries, onOpen }: { entries: readonly GalleryEntry[]; onOpen?: (index: number) => void }) => {
  if (entries.length === 0) return null
  const single = entries.length === 1
  return (
    <View style={single ? styles.gallerySingle : styles.galleryGrid}>
      {entries.map((entry, at) => (
        <Pressable
          key={entry.key}
          accessibilityLabel={`Open ${entry.name}`}
          disabled={onOpen === undefined}
          onPress={() => onOpen?.(at)}
          style={single ? (entry.kind === "image" || entry.kind === "video" ? styles.tileSingleMedia : styles.tileSingleDoc) : styles.tileGrid}
        >
          <TileBody entry={entry} large={single} />
        </Pressable>
      ))}
    </View>
  )
}

/**
 * The composer strip: staged attachments before the send — remove one,
 * retry a failed upload, clear all. Upload state draws on the tile
 * itself, so a failure is visible exactly where the fix is.
 */
export const ComposerStrip = ({
  staged,
  onRemove,
  onRetry,
  onClear,
}: {
  staged: readonly StagedAttachment[]
  onRemove: (id: string) => void
  onRetry: (id: string) => void
  onClear: () => void
}) => {
  if (staged.length === 0) return null
  const entries = entriesOfStaged(staged)
  return (
    <View style={styles.strip}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.stripContent}>
        {staged.map((item, at) => (
          <View key={item.id} style={styles.stripTile}>
            <TileBody entry={entries[at]!} large={false} />
            {item.status === "uploading" && (
              <View style={styles.stripOverlay}>
                <ActivityIndicator size="small" color="#ffffff" />
              </View>
            )}
            {item.status === "failed" && (
              <Pressable accessibilityLabel={`Retry uploading ${item.name}`} style={[styles.stripOverlay, styles.stripFailed]} onPress={() => onRetry(item.id)}>
                <Ionicons name="refresh" size={16} color="#ffffff" />
                <Text style={styles.stripFailedText} numberOfLines={2}>
                  {item.fault ?? "upload failed"}
                </Text>
              </Pressable>
            )}
            <Pressable accessibilityLabel={`Remove ${item.name}`} style={styles.stripRemove} onPress={() => onRemove(item.id)} hitSlop={6}>
              <Ionicons name="close" size={11} color="#ffffff" />
            </Pressable>
          </View>
        ))}
      </ScrollView>
      {staged.length > 1 && (
        <Pressable accessibilityLabel="Remove all attachments" onPress={onClear} hitSlop={6}>
          <Text style={styles.stripClear}>Clear all</Text>
        </Pressable>
      )}
    </View>
  )
}

/** Web renders real <video>/<audio>; other platforms open externally. */
const DomMedia = ({ tag, uri }: { tag: "video" | "audio"; uri: string }) =>
  createElement(tag, {
    src: uri,
    controls: true,
    style:
      tag === "video"
        ? { maxWidth: "100%", maxHeight: "100%", borderRadius: 8, outline: "none" }
        : { width: "100%", maxWidth: 480, outline: "none" },
  })

const openExternally = (url: string): void => {
  void Linking.openURL(url)
}

const ClosureDetail = ({ entry }: { entry: Extract<GalleryEntry, { kind: "closure" }> }) => (
  <ScrollView style={styles.closureScroll} contentContainerStyle={styles.closureContent}>
    <View style={styles.closureHead}>
      <Ionicons name="cube-outline" size={40} color="#8f86e8" />
      <Text style={styles.closureTitle}>Closure bundle</Text>
      <Text style={styles.closureMeta}>
        {entry.blocks} blocks{entry.present !== undefined ? ` · ${entry.present} already present` : ""} · landed inert on this trajectory
      </Text>
    </View>
    <Text style={styles.closureSection}>{rootsMeta(entry.roots.length).toUpperCase()}</Text>
    {entry.roots.map((root) => (
      <View key={root.id} style={styles.rootCard}>
        <View style={styles.rootHead}>
          <Text style={styles.rootBadge}>{root.type ?? "block"}</Text>
          {root.role !== undefined && <Text style={styles.rootRole}>{root.role}</Text>}
        </View>
        {root.text !== undefined && (
          <Text style={styles.rootText} numberOfLines={3}>
            {root.text}
          </Text>
        )}
        <Text style={styles.rootId} numberOfLines={1}>
          {root.id}
        </Text>
      </View>
    ))}
    {entry.exportUrl !== undefined && (
      <Pressable accessibilityLabel="Export bundle" style={styles.viewerButton} onPress={() => openExternally(entry.exportUrl!)}>
        <Ionicons name="share-outline" size={16} color="#ffffff" />
        <Text style={styles.viewerButtonText}>Export bundle</Text>
      </Pressable>
    )}
  </ScrollView>
)

const FileDetail = ({ entry }: { entry: Extract<GalleryEntry, { kind: "image" | "video" | "audio" | "file" | "screen" }> }) => (
  <View style={styles.fileDetail}>
    <Ionicons name={entry.kind === "image" ? "image-outline" : TILE_ICON[entry.kind]} size={52} color="#98a0ac" />
    <Text style={styles.fileDetailName} numberOfLines={2}>
      {entry.name}
    </Text>
    <Text style={styles.fileDetailMeta}>{entry.meta}</Text>
    {entry.open !== undefined && (
      <Pressable accessibilityLabel={`Open ${entry.name}`} style={styles.viewerButton} onPress={() => openExternally(entry.open!)}>
        <Ionicons name="open-outline" size={16} color="#ffffff" />
        <Text style={styles.viewerButtonText}>Open</Text>
      </Pressable>
    )}
  </View>
)

const ViewerBody = ({ entry, onScreenAct }: { entry: GalleryEntry; onScreenAct?: (block: string, report: ScreenReport) => void }) => {
  const [broken, setBroken] = useState(false)
  if (entry.kind === "closure") return <ClosureDetail entry={entry} />
  if (entry.kind === "image" && entry.uri !== undefined && !broken) {
    return <Image source={{ uri: entry.uri }} style={styles.viewerImage} resizeMode="contain" onError={() => setBroken(true)} accessibilityLabel={entry.name} />
  }
  if ((entry.kind === "video" || entry.kind === "audio") && entry.uri !== undefined && Platform.OS === "web") {
    return (
      <View style={styles.domMedia}>
        <DomMedia tag={entry.kind} uri={entry.uri} />
      </View>
    )
  }
  // §12.4: an attached screen is live in the viewer too — the same one
  // frame, its acts returning through the same seam (§12.2).
  if (entry.kind === "screen" && entry.uri !== undefined && Platform.OS === "web") {
    const block = entry.block
    return (
      <View style={styles.viewerScreen}>
        <ScreenFrame uri={entry.uri} title={entry.name} onReport={block === undefined || onScreenAct === undefined ? undefined : (report) => onScreenAct(block, report)} />
      </View>
    )
  }
  return <FileDetail entry={entry} />
}

/**
 * The viewer: one modal over the feed for any attachment — an image at
 * full size, playable video and audio on web, file identity with an open
 * action, and a bundle as its metadata: counts, roots with their
 * natures, and export. Arrow keys and Escape drive it on web.
 */
export const AttachmentViewer = ({
  entries,
  index,
  onClose,
  onIndex,
  onScreenAct,
}: {
  entries: readonly GalleryEntry[]
  index: number
  onClose: () => void
  onIndex: (index: number) => void
  onScreenAct?: (block: string, report: ScreenReport) => void
}) => {
  useEffect(() => {
    const doc = (globalThis as { document?: Document }).document
    if (doc === undefined) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") onClose()
      if (event.key === "ArrowRight" && index < entries.length - 1) onIndex(index + 1)
      if (event.key === "ArrowLeft" && index > 0) onIndex(index - 1)
    }
    doc.addEventListener("keydown", onKey)
    return () => doc.removeEventListener("keydown", onKey)
  }, [index, entries.length, onClose, onIndex])

  const entry = entries[index]
  if (entry === undefined) return null
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.viewerBackdrop}>
        <View style={styles.viewerHeader}>
          <View style={styles.viewerTitleBlock}>
            <Text style={styles.viewerTitle} numberOfLines={1}>
              {entry.name}
            </Text>
            <Text style={styles.viewerMeta} numberOfLines={1}>
              {entry.meta}
            </Text>
          </View>
          {entry.kind !== "closure" && entry.open !== undefined && (
            <Pressable accessibilityLabel="Download" style={styles.viewerAction} onPress={() => openExternally(entry.open!)} hitSlop={6}>
              <Ionicons name="download-outline" size={20} color="#ffffff" />
            </Pressable>
          )}
          <Pressable accessibilityLabel="Close viewer" style={styles.viewerAction} onPress={onClose} hitSlop={6}>
            <Ionicons name="close" size={22} color="#ffffff" />
          </Pressable>
        </View>
        <View style={styles.viewerBody}>
          <ViewerBody entry={entry} onScreenAct={onScreenAct} />
        </View>
        {entries.length > 1 && (
          <View style={styles.viewerFooter}>
            <Pressable accessibilityLabel="Previous attachment" style={[styles.viewerAction, index === 0 && styles.viewerActionDisabled]} disabled={index === 0} onPress={() => onIndex(index - 1)} hitSlop={6}>
              <Ionicons name="chevron-back" size={22} color="#ffffff" />
            </Pressable>
            <Text style={styles.viewerCount}>
              {index + 1} / {entries.length}
            </Text>
            <Pressable
              accessibilityLabel="Next attachment"
              style={[styles.viewerAction, index === entries.length - 1 && styles.viewerActionDisabled]}
              disabled={index === entries.length - 1}
              onPress={() => onIndex(index + 1)}
              hitSlop={6}
            >
              <Ionicons name="chevron-forward" size={22} color="#ffffff" />
            </Pressable>
          </View>
        )}
      </View>
    </Modal>
  )
}

const TILE = 118

const styles = StyleSheet.create({
  gallerySingle: { alignSelf: "stretch" },
  galleryGrid: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  tileSingleMedia: { width: 264, height: 190, borderRadius: 14, overflow: "hidden", backgroundColor: "#e3e7ee" },
  tileSingleDoc: { width: 264, borderRadius: 14, overflow: "hidden" },
  tileGrid: { width: TILE, height: TILE, borderRadius: 12, overflow: "hidden", backgroundColor: "#e3e7ee" },
  tileImage: { width: "100%", height: "100%" },
  tileFill: { width: "100%", height: "100%", alignItems: "center", justifyContent: "center", gap: 4, padding: 10 },
  tileVideo: { backgroundColor: "#1c1f26" },
  tileVideoName: { color: "#c8cdd6", fontSize: 11, maxWidth: "90%" },
  tileDoc: { backgroundColor: "#eef1f5", minHeight: 92 },
  tileClosure: { backgroundColor: "#eceafc" },
  tileDocName: { color: "#1c1f26", fontSize: 12, fontWeight: "600", textAlign: "center", maxWidth: "94%" },
  tileDocMeta: { color: "#8a8f99", fontSize: 10, maxWidth: "94%" },

  strip: { gap: 6, paddingBottom: 2 },
  stripContent: { gap: 8, paddingHorizontal: 2 },
  stripTile: { width: 84, height: 84, borderRadius: 12, overflow: "hidden", backgroundColor: "#e3e7ee" },
  stripOverlay: { ...StyleSheet.absoluteFillObject, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(28,31,38,0.45)" },
  stripFailed: { backgroundColor: "rgba(179,56,46,0.82)", gap: 2, padding: 4 },
  stripFailedText: { color: "#ffffff", fontSize: 8, textAlign: "center" },
  stripRemove: {
    position: "absolute",
    top: 4,
    right: 4,
    width: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: "rgba(28,31,38,0.72)",
    alignItems: "center",
    justifyContent: "center",
  },
  stripClear: { color: "#5b6270", fontSize: 12, paddingHorizontal: 2, paddingTop: 2 },

  viewerBackdrop: { flex: 1, backgroundColor: "rgba(12,14,18,0.94)" },
  viewerHeader: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16, paddingVertical: 12 },
  viewerTitleBlock: { flex: 1, gap: 1 },
  viewerTitle: { color: "#ffffff", fontSize: 15, fontWeight: "600" },
  viewerMeta: { color: "#98a0ac", fontSize: 12 },
  viewerAction: { padding: 8, borderRadius: 8 },
  viewerActionDisabled: { opacity: 0.3 },
  viewerBody: { flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 16 },
  viewerImage: { width: "100%", height: "100%" },
  viewerScreen: { width: "100%", maxWidth: 900, alignSelf: "center" },
  domMedia: { width: "100%", maxWidth: 860, alignItems: "center", justifyContent: "center" },
  viewerFooter: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 18, paddingVertical: 12 },
  viewerCount: { color: "#98a0ac", fontSize: 13, fontVariant: ["tabular-nums"] },
  viewerButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: "#1d6ef2",
    borderRadius: 10,
    paddingHorizontal: 16,
    paddingVertical: 9,
    marginTop: 12,
    alignSelf: "center",
  },
  viewerButtonText: { color: "#ffffff", fontSize: 14, fontWeight: "600" },

  fileDetail: { alignItems: "center", gap: 6, maxWidth: 420 },
  fileDetailName: { color: "#ffffff", fontSize: 16, fontWeight: "600", textAlign: "center" },
  fileDetailMeta: { color: "#98a0ac", fontSize: 13 },

  closureScroll: { alignSelf: "stretch" },
  closureContent: { maxWidth: 560, width: "100%", alignSelf: "center", gap: 8, paddingVertical: 8 },
  closureHead: { alignItems: "center", gap: 6, paddingBottom: 8 },
  closureTitle: { color: "#ffffff", fontSize: 17, fontWeight: "700" },
  closureMeta: { color: "#98a0ac", fontSize: 13, textAlign: "center" },
  closureSection: { color: "#7d8595", fontSize: 11, letterSpacing: 1, paddingTop: 6 },
  rootCard: { backgroundColor: "rgba(255,255,255,0.07)", borderRadius: 12, padding: 12, gap: 5 },
  rootHead: { flexDirection: "row", alignItems: "center", gap: 8 },
  rootBadge: {
    color: "#c9c3f5",
    backgroundColor: "rgba(143,134,232,0.18)",
    borderRadius: 6,
    paddingHorizontal: 7,
    paddingVertical: 2,
    fontSize: 11,
    fontWeight: "600",
    overflow: "hidden",
  },
  rootRole: { color: "#98a0ac", fontSize: 12 },
  rootText: { color: "#e2e5ea", fontSize: 13, lineHeight: 18 },
  rootId: { color: "#6b7280", fontSize: 11, fontFamily: Platform.select({ ios: "Menlo", android: "monospace", default: "ui-monospace, Menlo, monospace" }) },
})
