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

import { CHIP_ICON, ObjectChip } from "./chip"
import { DocView } from "./doc-view"
import { type AttachmentView, type ClosureRootView } from "./feed"
import { mediaKindOf, readingOf, type MediaKind } from "./reading"
import { ScreenFrame, type ScreenReport } from "./screen"
import { color, font } from "./theme"

/**
 * THE ONE attachment surface (§3.6): every place attachments appear — a
 * user bubble, an assistant bubble, a pending echo, the composer strip,
 * the viewer — draws through this module. What an attachment IS lives in
 * feed.ts (`AttachmentView`); this module owns only how it draws and the
 * display model both landed and staged attachments project into.
 */

export type GalleryEntry =
  | Readonly<{
      kind: MediaKind | "screen"
      key: string
      name: string
      meta: string
      mediaType?: string
      uri?: string
      /** The byte road — what a new tab or a download shows. */
      open?: string
      /** §12.4: THE READER's road — the door's one source gesture
       * (`face=source`), total over blocks; never a hardwired byte
       * address (a Raw face once asked /bytes for a message and read
       * a bare 400). */
      read?: string
      block?: string
    }>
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
  screenSourceUrl?: (block: string) => string,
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
        // a manifest opens at its tree origin through the one redirect,
        // and its source is its own manifest at the door's source face.
        ...(screenUrl === undefined ? {} : { uri: screenUrl(view.block) }),
        ...(screenSourceUrl === undefined ? {} : { read: screenSourceUrl(view.block) }),
        block: view.block,
      }
    }
    const kind = mediaKindOf(view.mediaType)
    return {
      kind,
      key: `${view.block}-${at}`,
      name: view.name ?? view.mediaType,
      meta: `${formatSize(view.size)} · ${view.mediaType}`,
      mediaType: view.mediaType,
      // §12.4: a media file's uri is the byte road the substrate draws
      // from; the READER rides the door's source gesture, never the
      // byte address — and an html file is evidence, no live uri here.
      uri: bytesUrl(view.block),
      open: bytesUrl(view.block),
      ...(screenSourceUrl === undefined ? {} : { read: screenSourceUrl(view.block) }),
      block: view.block,
    }
  })

/** §12.4: a presentation row's entry — the named block opens live
 * through the frame door, which decides its road; its source rides the
 * door's own source face (§12.2 — a blob's bytes and an immediate
 * screen's words alike, never a hardwired byte address). Built here
 * beside the other entry builders, so no surface assembles the shape
 * by hand. */
export const entryOfPresentation = (
  name: string,
  block: string,
  screenUrl: (block: string) => string,
  screenSourceUrl: (block: string) => string,
): GalleryEntry => ({
  kind: "screen",
  key: block,
  name,
  meta: "live",
  uri: screenUrl(block),
  // A presentation may be message-backed (§12.1 immediate) — it has no
  // byte road; a new tab shows the page itself, the READER its source.
  open: screenUrl(block),
  read: screenSourceUrl(block),
  block,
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
          mediaType: entry.mediaType,
          uri: entry.previewUrl,
        },
  )

/** One tile body — the same visual in the feed gallery, the composer
 * strip and the viewer fallback. An image that fails to load degrades to
 * its file identity instead of a blank square. */
const TileBody = ({ entry, large, onRatio }: { entry: GalleryEntry; large: boolean; onRatio?: (ratio: number) => void }) => {
  const [broken, setBroken] = useState(false)
  if (entry.kind === "image" && entry.uri !== undefined && !broken) {
    return (
      <Image
        source={{ uri: entry.uri }}
        style={styles.tileImage}
        resizeMode="cover"
        onError={() => setBroken(true)}
        // The media names its own aspect — a lone tile follows it (§12.1
        // grammar: the box fits the picture, never a fixed crop).
        onLoad={(event) => {
          const size = (event.nativeEvent as { source?: { width?: number; height?: number } }).source
          if (size?.width !== undefined && size.height !== undefined && size.height > 0) onRatio?.(size.width / size.height)
        }}
        accessibilityLabel={entry.name}
      />
    )
  }
  if (entry.kind === "video") {
    // The tile previews the video's own first frame (metadata preload —
    // the §10.6 Range door serves the slice, never the whole file); the
    // play glyph rides on top, and a frame that cannot load falls back
    // to the plain badge tile.
    const preview = entry.uri !== undefined && !broken && Platform.OS === "web"
    return (
      <View style={[styles.tileFill, styles.tileVideo]}>
        {preview &&
          createElement("video", {
            src: `${entry.uri}#t=0.1`,
            muted: true,
            preload: "metadata",
            playsInline: true,
            onError: () => setBroken(true),
            onLoadedMetadata: (event: { currentTarget?: { videoWidth?: number; videoHeight?: number } }) => {
              const el = event.currentTarget
              if (el?.videoWidth !== undefined && el.videoHeight !== undefined && el.videoHeight > 0) onRatio?.(el.videoWidth / el.videoHeight)
            },
            style: { position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover" },
          })}
        <Ionicons name="play-circle" size={large ? 44 : 30} color={color.overlayInk} />
        {large && (
          <Text style={styles.tileVideoName} numberOfLines={1}>
            {entry.name}
          </Text>
        )}
      </View>
    )
  }
  return (
    <View style={[styles.tileFill, styles.tileDoc, entry.kind === "closure" && styles.tileClosure]}>
      <Ionicons name={CHIP_ICON[entry.kind]} size={large ? 30 : 24} color={entry.kind === "closure" ? color.bundle : color.inkSecondary} />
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
 * The gallery — attachments with a face of their own (an image, a
 * video) stand as tiles; a lone faceless one (a file, a screen, a
 * bundle, audio) is an object chip of the one family; several pack
 * into a compact grid. The same component serves user and assistant
 * bubbles and the pending echo; tapping opens the viewer.
 */
/** §12.1 media grammar: a lone tile follows the media's OWN aspect
 * inside fixed bounds — never a fixed crop. The default box stands
 * until the media names its ratio (image load, video metadata). */
const singleBox = (ratio: number | undefined): { width: number; height: number } => {
  if (ratio === undefined || !(ratio > 0)) return { width: 264, height: 190 }
  let width = 300
  let height = width / ratio
  if (height > 380) {
    height = 380
    width = Math.max(120, height * ratio)
  }
  return { width: Math.round(width), height: Math.round(height) }
}

export const AttachmentGallery = ({ entries, onOpen }: { entries: readonly GalleryEntry[]; onOpen?: (index: number) => void }) => {
  const [fitted, setFitted] = useState<{ key: string; ratio: number } | undefined>(undefined)
  if (entries.length === 0) return null
  const single = entries.length === 1
  if (single) {
    const entry = entries[0]!
    // Audio listens best right where it stands: the lone audio chip IS
    // an inline player (the voice-message grammar).
    if (entry.kind === "audio" && entry.uri !== undefined && Platform.OS === "web") {
      return (
        <View style={styles.audioInline}>
          <DomMedia tag="audio" uri={entry.uri} />
        </View>
      )
    }
    if (entry.kind !== "image" && entry.kind !== "video") {
      return (
        <ObjectChip
          icon={CHIP_ICON[entry.kind]}
          name={entry.name}
          meta={entry.meta}
          tint={entry.kind === "closure" ? "bundle" : entry.kind === "screen" ? "accent" : "plain"}
          onPress={onOpen === undefined ? undefined : () => onOpen(0)}
          accessibilityLabel={`Open ${entry.name}`}
        />
      )
    }
  }
  return (
    <View style={single ? styles.gallerySingle : styles.galleryGrid}>
      {entries.map((entry, at) => (
        <Pressable
          key={entry.key}
          accessibilityLabel={`Open ${entry.name}`}
          disabled={onOpen === undefined}
          onPress={() => onOpen?.(at)}
          style={single ? [styles.tileSingleMedia, singleBox(fitted?.key === entry.key ? fitted.ratio : undefined)] : styles.tileGrid}
        >
          <TileBody entry={entry} large={single} onRatio={single ? (ratio) => setFitted({ key: entry.key, ratio }) : undefined} />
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
                <ActivityIndicator size="small" color={color.overlayInk} />
              </View>
            )}
            {item.status === "failed" && (
              <Pressable accessibilityLabel={`Retry uploading ${item.name}`} style={[styles.stripOverlay, styles.stripFailed]} onPress={() => onRetry(item.id)}>
                <Ionicons name="refresh" size={16} color={color.overlayInk} />
                <Text style={styles.stripFailedText} numberOfLines={2}>
                  {item.fault ?? "upload failed"}
                </Text>
              </Pressable>
            )}
            <Pressable accessibilityLabel={`Remove ${item.name}`} style={styles.stripRemove} onPress={() => onRemove(item.id)} hitSlop={6}>
              <Ionicons name="close" size={11} color={color.overlayInk} />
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

/** §12.2 at the glass: a pdf is on the substrate-drawn list — the
 * frame door redirects its face to byte egress, and this seat hands
 * the same byte road to the browser's own pdf raster in a frame,
 * re-deciding nothing. Web only; elsewhere the identity card's Open
 * serves. */
export const DomPdf = ({ uri, title }: { uri: string; title: string }) =>
  createElement("iframe", {
    src: uri,
    title,
    style: { flex: 1, width: "100%", height: "100%", border: "none", background: color.fill },
  })

/** Web renders real <video>/<audio>; other platforms open externally. */
/** `autoPlay` is for click-opened seats (viewer, pane) — the open IS
 * the user's gesture, so playback starts at once; an inline seat in
 * the feed never autoplays. Seeking rides the §10.6 Range door. */
export const DomMedia = ({ tag, uri, autoPlay }: { tag: "video" | "audio"; uri: string; autoPlay?: boolean }) =>
  createElement(tag, {
    src: uri,
    controls: true,
    autoPlay: autoPlay === true,
    playsInline: true,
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
      <Ionicons name="cube-outline" size={40} color={color.bundleBright} />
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
        <Ionicons name="share-outline" size={16} color={color.onAccent} />
        <Text style={styles.viewerButtonText}>Export bundle</Text>
      </Pressable>
    )}
  </ScrollView>
)

const FileDetail = ({ entry }: { entry: Extract<GalleryEntry, { kind: MediaKind | "screen" }> }) => (
  <View style={styles.fileDetail}>
    <Ionicons name={CHIP_ICON[entry.kind]} size={52} color={color.overlayMuted} />
    <Text style={styles.fileDetailName} numberOfLines={2}>
      {entry.name}
    </Text>
    <Text style={styles.fileDetailMeta}>{entry.meta}</Text>
    {entry.open !== undefined && (
      <Pressable accessibilityLabel={`Open ${entry.name}`} style={styles.viewerButton} onPress={() => openExternally(entry.open!)}>
        <Ionicons name="open-outline" size={16} color={color.onAccent} />
        <Text style={styles.viewerButtonText}>Open</Text>
      </Pressable>
    )}
  </View>
)

const ViewerBody = ({ entry, onScreenAct }: { entry: GalleryEntry; onScreenAct?: (block: string, report: ScreenReport) => void }) => {
  const [broken, setBroken] = useState(false)
  if (entry.kind === "closure") return <ClosureDetail entry={entry} />
  // Quick Look shows the CONTENT: a text-bearing file reads on a light
  // page card right in the viewer, never as a bare icon — fed by the
  // door's one source gesture (§12.4), never the byte address.
  if (entry.kind === "file" && entry.mediaType !== undefined && entry.read !== undefined && Platform.OS === "web") {
    const reading = readingOf(entry.name, entry.mediaType)
    if (reading !== undefined) {
      return (
        <View style={styles.viewerDoc}>
          <DocView uri={entry.read} name={entry.name} reading={reading} />
        </View>
      )
    }
  }
  if (entry.kind === "image" && entry.uri !== undefined && !broken) {
    return <Image source={{ uri: entry.uri }} style={styles.viewerImage} resizeMode="contain" onError={() => setBroken(true)} accessibilityLabel={entry.name} />
  }
  if (entry.kind === "pdf" && entry.uri !== undefined && Platform.OS === "web") {
    return (
      <View style={styles.viewerPdf}>
        <DomPdf uri={entry.uri} title={entry.name} />
      </View>
    )
  }
  if ((entry.kind === "video" || entry.kind === "audio") && entry.uri !== undefined && Platform.OS === "web") {
    return (
      <View style={styles.domMedia}>
        <DomMedia tag={entry.kind} uri={entry.uri} autoPlay />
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
  onOpenBeside,
}: {
  entries: readonly GalleryEntry[]
  index: number
  onClose: () => void
  onIndex: (index: number) => void
  onScreenAct?: (block: string, report: ScreenReport) => void
  /** Quick Look's second gesture: pin this entry as a standing pane. */
  onOpenBeside?: (entry: GalleryEntry) => void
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
          {entry.kind !== "closure" && onOpenBeside !== undefined && (
            <Pressable accessibilityLabel="Open beside" style={styles.viewerAction} onPress={() => onOpenBeside(entry)} hitSlop={6}>
              <Ionicons name="albums-outline" size={20} color={color.overlayInk} />
            </Pressable>
          )}
          {entry.kind !== "closure" && entry.open !== undefined && (
            <Pressable accessibilityLabel="Download" style={styles.viewerAction} onPress={() => openExternally(entry.open!)} hitSlop={6}>
              <Ionicons name="download-outline" size={20} color={color.overlayInk} />
            </Pressable>
          )}
          <Pressable accessibilityLabel="Close viewer" style={styles.viewerAction} onPress={onClose} hitSlop={6}>
            <Ionicons name="close" size={22} color={color.overlayInk} />
          </Pressable>
        </View>
        <View style={styles.viewerBody}>
          <ViewerBody entry={entry} onScreenAct={onScreenAct} />
        </View>
        {entries.length > 1 && (
          <View style={styles.viewerFooter}>
            <Pressable accessibilityLabel="Previous attachment" style={[styles.viewerAction, index === 0 && styles.viewerActionDisabled]} disabled={index === 0} onPress={() => onIndex(index - 1)} hitSlop={6}>
              <Ionicons name="chevron-back" size={22} color={color.overlayInk} />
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
              <Ionicons name="chevron-forward" size={22} color={color.overlayInk} />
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
  tileSingleMedia: { borderRadius: 14, overflow: "hidden", backgroundColor: color.border },
  tileGrid: { width: TILE, height: TILE, borderRadius: 12, overflow: "hidden", backgroundColor: color.border },
  tileImage: { width: "100%", height: "100%" },
  tileFill: { width: "100%", height: "100%", alignItems: "center", justifyContent: "center", gap: 4, padding: 10 },
  tileVideo: { backgroundColor: color.mediaGround },
  tileVideoName: { color: color.mediaInk, fontSize: 11, maxWidth: "90%" },
  tileDoc: { backgroundColor: color.fill, minHeight: 92 },
  tileClosure: { backgroundColor: color.bundleFill },
  tileDocName: { color: color.ink, fontSize: 12, fontWeight: "600", textAlign: "center", maxWidth: "94%" },
  tileDocMeta: { color: color.inkMuted, fontSize: 10, maxWidth: "94%" },

  strip: { gap: 6, paddingBottom: 2 },
  stripContent: { gap: 8, paddingHorizontal: 2 },
  stripTile: { width: 84, height: 84, borderRadius: 12, overflow: "hidden", backgroundColor: color.border },
  stripOverlay: { ...StyleSheet.absoluteFillObject, alignItems: "center", justifyContent: "center", backgroundColor: color.scrim },
  stripFailed: { backgroundColor: color.scrimDanger, gap: 2, padding: 4 },
  stripFailedText: { color: color.overlayInk, fontSize: 8, textAlign: "center" },
  stripRemove: {
    position: "absolute",
    top: 4,
    right: 4,
    width: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: color.scrimStrong,
    alignItems: "center",
    justifyContent: "center",
  },
  stripClear: { color: color.inkSecondary, fontSize: 12, paddingHorizontal: 2, paddingTop: 2 },

  viewerBackdrop: { flex: 1, backgroundColor: color.overlayBackdrop },
  viewerHeader: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16, paddingVertical: 12 },
  viewerTitleBlock: { flex: 1, gap: 1 },
  viewerTitle: { color: color.overlayInk, fontSize: 15, fontWeight: "600" },
  viewerMeta: { color: color.overlayMuted, fontSize: 12 },
  viewerAction: { padding: 8, borderRadius: 8 },
  viewerActionDisabled: { opacity: 0.3 },
  viewerBody: { flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 16 },
  viewerImage: { width: "100%", height: "100%" },
  viewerDoc: {
    flex: 1,
    width: "100%",
    maxWidth: 860,
    alignSelf: "center",
    borderRadius: 12,
    overflow: "hidden",
    marginVertical: 10,
    backgroundColor: color.surface,
  },
  viewerScreen: { width: "100%", maxWidth: 900, alignSelf: "center" },
  viewerPdf: { flex: 1, width: "100%", maxWidth: 960, alignSelf: "center", borderRadius: 12, overflow: "hidden", marginVertical: 10 },
  audioInline: { alignSelf: "stretch", width: 300 },
  domMedia: { width: "100%", maxWidth: 860, alignItems: "center", justifyContent: "center" },
  viewerFooter: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 18, paddingVertical: 12 },
  viewerCount: { color: color.overlayMuted, fontSize: 13, fontVariant: ["tabular-nums"] },
  viewerButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: color.accent,
    borderRadius: 10,
    paddingHorizontal: 16,
    paddingVertical: 9,
    marginTop: 12,
    alignSelf: "center",
  },
  viewerButtonText: { color: color.onAccent, fontSize: 14, fontWeight: "600" },

  fileDetail: { alignItems: "center", gap: 6, maxWidth: 420 },
  fileDetailName: { color: color.overlayInk, fontSize: 16, fontWeight: "600", textAlign: "center" },
  fileDetailMeta: { color: color.overlayMuted, fontSize: 13 },

  closureScroll: { alignSelf: "stretch" },
  closureContent: { maxWidth: 560, width: "100%", alignSelf: "center", gap: 8, paddingVertical: 8 },
  closureHead: { alignItems: "center", gap: 6, paddingBottom: 8 },
  closureTitle: { color: color.overlayInk, fontSize: 17, fontWeight: "700" },
  closureMeta: { color: color.overlayMuted, fontSize: 13, textAlign: "center" },
  closureSection: { color: color.overlaySection, fontSize: 11, letterSpacing: 1, paddingTop: 6 },
  rootCard: { backgroundColor: color.overlayCard, borderRadius: 12, padding: 12, gap: 5 },
  rootHead: { flexDirection: "row", alignItems: "center", gap: 8 },
  rootBadge: {
    color: color.bundleSoft,
    backgroundColor: color.bundleGlow,
    borderRadius: 6,
    paddingHorizontal: 7,
    paddingVertical: 2,
    fontSize: 11,
    fontWeight: "600",
    overflow: "hidden",
  },
  rootRole: { color: color.overlayMuted, fontSize: 12 },
  rootText: { color: color.overlayText, fontSize: 13, lineHeight: 18 },
  rootId: { color: color.overlayFaint, fontSize: 11, fontFamily: font.mono },
})
