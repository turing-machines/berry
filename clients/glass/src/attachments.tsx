import { Ionicons } from "@expo/vector-icons"
import { createElement, useEffect, useState } from "react"
import {
  ActivityIndicator,
  Image,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native"

import { CHIP_ICON, ObjectChip } from "./chip"
import { DocView } from "./doc-view"
import { entriesOfStaged, type ClosureEntry, type FileEntry, type GalleryEntry, type StagedAttachment } from "./entry"
import { readingOf } from "./reading"
import { PageFrame, type PageReport } from "./page"
import { color, font } from "../../packages/ui/theme"

/**
 * THE ONE attachment surface (§3.6): every place attachments appear — a
 * user bubble, an assistant bubble, a pending echo, the composer strip,
 * the viewer, the dock's file pane — draws through this module. What an
 * attachment IS lives in entry.ts (the pure display model); this module
 * owns only how it draws — including THE ONE fallback chain from an
 * entry to its renderer (§12: the typed-registry canon).
 */

/** A face's readings: its live page, its SOURCE (the reader's Doc|Raw
 * gesture), and — for a NAME — its History: the record's past namings.
 * One segmented bar above the face. */
export type FaceMode = "live" | "raw" | "past"

export const FaceBar = ({ mode, onMode, withPast = false }: { mode: FaceMode; onMode: (mode: FaceMode) => void; withPast?: boolean }) => {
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
 * video) stand as tiles; a lone faceless one (a file, a page, a
 * bundle, audio) is an object chip of the one family; several pack
 * into a compact grid. The same component serves user and assistant
 * bubbles and the pending echo; tapping opens the viewer.
 */
/** §12.1 media grammar — ONE law for every media tile, single or
 * grid, user's or model's, whatever tool minted it: the box follows
 * the media's OWN aspect inside fixed bounds, never a fixed crop.
 * The default box stands until the media names its ratio (image
 * load, video metadata). A grid once squared every tile while the
 * lone tile followed its picture — two mechanisms for one fact. */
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

/** A grid tile at the shared row height, wide as its media within
 * sane rails — a panorama stays legible, a portrait stays narrow. */
const gridBox = (ratio: number | undefined): { width: number; height: number } => {
  if (ratio === undefined || !(ratio > 0)) return { width: TILE, height: TILE }
  return { width: Math.round(Math.min(Math.max(TILE * ratio, 66), 240)), height: TILE }
}

export const AttachmentGallery = ({ entries, onOpen }: { entries: readonly GalleryEntry[]; onOpen?: (index: number) => void }) => {
  const [fitted, setFitted] = useState<Readonly<{ [key: string]: number }>>({})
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
          tint={entry.kind === "closure" ? "bundle" : entry.kind === "page" ? "accent" : "plain"}
          onPress={onOpen === undefined ? undefined : () => onOpen(0)}
          accessibilityLabel={`Open ${entry.name}`}
        />
      )
    }
  }
  return (
    <View style={single ? styles.gallerySingle : styles.galleryGrid}>
      {entries.map((entry, at) => {
        const media = entry.kind === "image" || entry.kind === "video"
        const box = single ? [styles.tileSingleMedia, singleBox(fitted[entry.key])] : media ? [styles.tileGrid, gridBox(fitted[entry.key])] : styles.tileGrid
        return (
          <Pressable
            key={entry.key}
            accessibilityLabel={`Open ${entry.name}`}
            disabled={onOpen === undefined}
            onPress={() => onOpen?.(at)}
            style={box}
          >
            <TileBody entry={entry} large={single} onRatio={media ? (ratio) => setFitted((held) => ({ ...held, [entry.key]: ratio })) : undefined} />
          </Pressable>
        )
      })}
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

/** The chain's terminal — one identity card for every seat: icon,
 * name, meta, the byte road one tap away. Two terminals once diverged
 * (the viewer's and the dock's grew different capabilities); the tone
 * only picks the dress for the seat's ground. */
const IdentityCard = ({ entry, tone }: { entry: FileEntry; tone: "overlay" | "panel" }) => {
  const overlay = tone === "overlay"
  return (
    <View style={overlay ? styles.identityOverlay : styles.identityPanel}>
      <Ionicons name={CHIP_ICON[entry.kind]} size={overlay ? 52 : 44} color={overlay ? color.overlayMuted : color.inkMuted} />
      <Text style={overlay ? styles.identityOverlayName : styles.identityPanelName} numberOfLines={2}>
        {entry.name}
      </Text>
      <Text style={overlay ? styles.identityOverlayMeta : styles.identityPanelMeta}>{entry.meta}</Text>
      {entry.open !== undefined && (
        <Pressable accessibilityLabel={`Open ${entry.name}`} style={styles.openButton} onPress={() => openExternally(entry.open!)}>
          <Ionicons name="open-outline" size={16} color={color.onAccent} />
          <Text style={styles.openButtonText}>Open</Text>
        </Pressable>
      )}
    </View>
  )
}

/**
 * THE ONE fallback chain (§12: the typed-registry canon — declared
 * type → renderer, ending at the identity card): image → pdf →
 * playable media → live page → textual reading → identity. Every seat
 * (the viewer, the dock's file pane) walks THIS chain; seats differ
 * only in dress and in the page seat's own instruments (the dock's
 * Live|Raw toggle). Two chains once diverged — the dock read a
 * fallen-through file as text while the viewer showed a bare icon for
 * the same block — and the reading rule was gated on `kind === "file"`
 * in one of them; the un-gated rule wins (it keeps information: a page
 * entry restored without its live uri still READS as source).
 */
export const EntryPreview = ({
  entry,
  seat,
  onReport,
  raw,
  onRaw,
}: {
  entry: FileEntry
  seat: "viewer" | "pane"
  /** §12.2: a page's report returns as an act on the entry's block. */
  onReport?: (block: string, report: PageReport) => void
  /** The dock's Live|Raw instrument — provided by the pane seat only;
   * the viewer's read gesture is opening the entry beside. */
  raw?: boolean
  onRaw?: (raw: boolean) => void
}) => {
  const [broken, setBroken] = useState(false)
  const viewer = seat === "viewer"
  if (entry.kind === "image" && entry.uri !== undefined && !broken) {
    return (
      <Image
        source={{ uri: entry.uri }}
        style={viewer ? styles.viewerImage : styles.paneImage}
        resizeMode="contain"
        onError={() => setBroken(true)}
        accessibilityLabel={entry.name}
      />
    )
  }
  if (entry.kind === "pdf" && entry.uri !== undefined && Platform.OS === "web") {
    return (
      <View style={viewer ? styles.viewerPdf : styles.fill}>
        <DomPdf uri={entry.uri} title={entry.name} />
      </View>
    )
  }
  if ((entry.kind === "video" || entry.kind === "audio") && entry.uri !== undefined && Platform.OS === "web") {
    return (
      // box-none in the viewer: taps beside the element fall through to
      // the backdrop's close catcher; the element keeps its controls.
      <View style={viewer ? styles.viewerMedia : styles.paneMedia} pointerEvents={viewer ? "box-none" : "auto"}>
        <DomMedia tag={entry.kind} uri={entry.uri} autoPlay />
      </View>
    )
  }
  if (entry.kind === "page" && entry.uri !== undefined) {
    const block = entry.block
    const report = block === undefined || onReport === undefined ? undefined : (held: PageReport) => onReport(block, held)
    // The page shows its live face; the SOURCE stands one toggle away
    // where the seat carries the instrument — the door's one source
    // gesture (§12.4): an html blob's text, a tree's own manifest.
    const source = entry.read
    if (onRaw !== undefined && Platform.OS === "web") {
      return (
        <View style={styles.fill}>
          {source !== undefined && <FaceBar mode={raw === true ? "raw" : "live"} onMode={(mode) => onRaw(mode === "raw")} />}
          {raw === true && source !== undefined ? (
            <DocView uri={source} name={entry.name} reading="code" />
          ) : (
            <PageFrame fill uri={entry.uri} title={entry.name} onReport={report} />
          )}
        </View>
      )
    }
    if (Platform.OS === "web") {
      return (
        <View style={styles.viewerPage}>
          <PageFrame uri={entry.uri} title={entry.name} onReport={report} />
        </View>
      )
    }
  }
  // A text-bearing entry reads in place — markdown rendered, code
  // highlighted — fed by the door's one source gesture (§12.4), never
  // the byte address; whatever kind fell through to here.
  const reading = entry.mediaType === undefined ? undefined : readingOf(entry.name, entry.mediaType)
  if (reading !== undefined && entry.read !== undefined && Platform.OS === "web") {
    if (viewer) {
      return (
        <View style={styles.viewerDoc}>
          <DocView uri={entry.read} name={entry.name} reading={reading} />
        </View>
      )
    }
    return <DocView uri={entry.read} name={entry.name} reading={reading} />
  }
  return <IdentityCard entry={entry} tone={viewer ? "overlay" : "panel"} />
}

const ClosureDetail = ({ entry }: { entry: ClosureEntry }) => (
  <ScrollView style={styles.closureScroll} contentContainerStyle={styles.closureContent}>
    <View style={styles.closureHead}>
      <Ionicons name="cube-outline" size={40} color={color.bundleBright} />
      <Text style={styles.closureTitle}>Closure bundle</Text>
      <Text style={styles.closureMeta}>
        {entry.blocks} blocks{entry.present !== undefined ? ` · ${entry.present} already present` : ""} · landed inert on this trajectory
      </Text>
    </View>
    <Text style={styles.closureSection}>{`${entry.roots.length} ${entry.roots.length === 1 ? "ROOT" : "ROOTS"}`}</Text>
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
      <Pressable accessibilityLabel="Export bundle" style={styles.openButton} onPress={() => openExternally(entry.exportUrl!)}>
        <Ionicons name="share-outline" size={16} color={color.onAccent} />
        <Text style={styles.openButtonText}>Export bundle</Text>
      </Pressable>
    )}
  </ScrollView>
)

const ViewerBody = ({ entry, onPageAct }: { entry: GalleryEntry; onPageAct?: (block: string, report: PageReport) => void }) => {
  if (entry.kind === "closure") return <ClosureDetail entry={entry} />
  return <EntryPreview entry={entry} seat="viewer" onReport={onPageAct} />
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
  onPageAct,
  onOpenBeside,
}: {
  entries: readonly GalleryEntry[]
  index: number
  onClose: () => void
  onIndex: (index: number) => void
  onPageAct?: (block: string, report: PageReport) => void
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
  // THE VIEWER LIVES IN THE WORK AREA, never over the window: a Modal
  // once painted across the whole window and its controls sat under
  // the shell header and the native caption buttons — unreachable. An
  // absolute overlay inside the pane stays below the header by
  // construction, and clips its content (a portrait video once drew
  // itself out of the pane and over the header).
  //
  // THE FREE AREA IS THE CLOSE GESTURE: the catcher is a SIBLING under
  // the content column, so it hears exactly the taps that hit no real
  // element — no shields, no propagation games (stopPropagation under
  // the web renderer once swallowed every backdrop tap). An image
  // additionally closes on its own tap, the lightbox convention;
  // interactive content (video controls, pages) keeps its taps.
  const imageEntry = entry.kind === "image"
  return (
    <View style={styles.viewerBackdrop}>
      <Pressable style={StyleSheet.absoluteFillObject} onPress={onClose} accessibilityLabel="Close viewer backdrop" />
      <View style={styles.viewerColumn} pointerEvents="box-none">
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
        <View style={styles.viewerBody} pointerEvents="box-none">
          {imageEntry ? (
            <Pressable style={styles.viewerFill} onPress={onClose} accessibilityLabel="Close viewer">
              <ViewerBody entry={entry} onPageAct={onPageAct} />
            </Pressable>
          ) : (
            <ViewerBody entry={entry} onPageAct={onPageAct} />
          )}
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
    </View>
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

  bar: { flexDirection: "row", justifyContent: "flex-end", paddingHorizontal: 10, paddingTop: 8, backgroundColor: color.surface },
  modes: { flexDirection: "row", backgroundColor: color.fill, borderRadius: 8, padding: 2, gap: 2 },
  mode: { borderRadius: 6, paddingHorizontal: 10, paddingVertical: 3 },
  modeOn: { backgroundColor: color.surface },
  modeText: { fontSize: 12, color: color.inkSecondary },
  modeTextOn: { color: color.ink, fontWeight: "600" },

  fill: { flex: 1 },
  // The overlay fills the PANE (the work area), never the window: the
  // shell header and the native caption buttons stay above and live,
  // and overflow CLIPS — a portrait video once drew past the pane and
  // over the header.
  viewerBackdrop: { ...StyleSheet.absoluteFillObject, backgroundColor: color.overlayBackdrop, zIndex: 40, overflow: "hidden" },
  viewerColumn: { flex: 1 },
  viewerFill: { flex: 1, alignSelf: "stretch", alignItems: "center", justifyContent: "center" },
  viewerHeader: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16, paddingVertical: 12 },
  viewerTitleBlock: { flex: 1, gap: 1 },
  viewerTitle: { color: color.overlayInk, fontSize: 15, fontWeight: "600" },
  viewerMeta: { color: color.overlayMuted, fontSize: 12 },
  viewerAction: { padding: 8, borderRadius: 8 },
  viewerActionDisabled: { opacity: 0.3 },
  viewerBody: { flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 16 },
  viewerImage: { width: "100%", height: "100%" },
  paneImage: { flex: 1, alignSelf: "stretch", backgroundColor: color.fill },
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
  viewerPage: { width: "100%", maxWidth: 900, alignSelf: "center" },
  viewerPdf: { flex: 1, width: "100%", maxWidth: 960, alignSelf: "center", borderRadius: 12, overflow: "hidden", marginVertical: 10 },
  audioInline: { alignSelf: "stretch", width: 300 },
  // The media seat is BOUNDED by the body's own height (flex + minHeight
  // 0), so the DOM element's maxHeight:100% has a real ceiling — an
  // unbounded seat once let a portrait video render at natural height,
  // past the pane, with its controls off-screen.
  viewerMedia: { flex: 1, minHeight: 0, width: "100%", maxWidth: 860, alignItems: "center", justifyContent: "center" },
  paneMedia: { flex: 1, alignItems: "center", justifyContent: "center", padding: 12 },
  viewerFooter: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 18, paddingVertical: 12 },
  viewerCount: { color: color.overlayMuted, fontSize: 13, fontVariant: ["tabular-nums"] },
  openButton: {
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
  openButtonText: { color: color.onAccent, fontSize: 14, fontWeight: "600" },

  identityOverlay: { alignItems: "center", gap: 6, maxWidth: 420 },
  identityOverlayName: { color: color.overlayInk, fontSize: 16, fontWeight: "600", textAlign: "center" },
  identityOverlayMeta: { color: color.overlayMuted, fontSize: 13 },
  identityPanel: { flex: 1, alignItems: "center", justifyContent: "center", gap: 6, padding: 20 },
  identityPanelName: { color: color.ink, fontSize: 15, fontWeight: "600", textAlign: "center" },
  identityPanelMeta: { color: color.inkMuted, fontSize: 12 },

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
