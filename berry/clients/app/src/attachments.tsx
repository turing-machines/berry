import { Ionicons } from "@expo/vector-icons"
import { createElement, useEffect, useState } from "react"
import { ActivityIndicator, Image, Linking, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native"
import type { WireBlock } from "../../../server/wire.ts"
import { mediaTypeOfPath } from "../../../server/wire.ts"
import { color } from "./theme.ts"

/**
 * THE ONE attachment surface: every place an attachment appears — a
 * bubble's gallery, the composer strip, the lightbox viewer, the side
 * pane — draws through this module. An entry's kind comes from the
 * descriptor's DECLARED media type, never sniffed; the payload always
 * rides GET /blob (Range serves video seeking), and a face that cannot
 * load degrades to its identity, never to a blank square. The viewer
 * wears the committed overlay family — it does not follow the sky.
 */

export type AttachmentKind = "image" | "video" | "audio" | "pdf" | "doc"

export type AttachmentEntry = Readonly<{
  key: string
  block: string
  kind: AttachmentKind
  mediaType: string
  size?: number
  name: string
  uri: string
}>

/** A staged file in the composer: uploaded the moment it is added, so a
 * staged item is already durable bytes and the send only references it. */
export type StagedAttachment = Readonly<{
  id: string
  name: string
  mediaType: string
  size: number
  status: "uploading" | "ready" | "failed"
  fault?: string
  previewUrl?: string
  file?: unknown
  descriptor?: string
}>

export const kindOf = (mediaType: string): AttachmentKind => {
  const base = mediaType.split(";")[0] ?? ""
  if (base.startsWith("image/")) return "image"
  if (base.startsWith("video/")) return "video"
  if (base.startsWith("audio/")) return "audio"
  if (base === "application/pdf") return "pdf"
  return "doc"
}

export const sizeLabel = (size: number | undefined): string => {
  if (size === undefined) return ""
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(size < 10240 ? 1 : 0)} KB`
  if (size < 1024 * 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(1)} MB`
  return `${(size / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

/** An entry's one meta line — the type and, when known, the size: the
 * viewer's header, the pane's header and the identity card read it. */
export const metaLabel = (entry: Readonly<{ mediaType: string; size?: number }>): string =>
  `${entry.mediaType}${entry.size === undefined ? "" : ` · ${sizeLabel(entry.size)}`}`

const GLYPH: Readonly<{ [kind in AttachmentKind]: string }> = {
  image: "◻",
  video: "▶",
  audio: "♪",
  pdf: "▤",
  doc: "▣",
}

/** The trace's references into display entries. A ref's block is either
 * spelling of "where the payload is": a `sha256:…` address (the
 * descriptor gives kind and size, the payload rides /blob, pinned
 * forever) or a `disk/…` path (the kind reads off the name, the file
 * rides /file as it stands now) — the uri builder resolves both. */
export const entriesOf = (
  refs: readonly Readonly<{ block: string; name?: string }>[],
  descriptors: ReadonlyMap<string, WireBlock>,
  payloadUrl: (ref: string) => string,
): readonly AttachmentEntry[] =>
  refs.map((ref) => {
    const held = descriptors.get(ref.block)
    const mediaType =
      held !== undefined && held.body.kind === "bytes" ? held.body.mediaType
      : ref.block.startsWith("disk/") ? mediaTypeOfPath(ref.block)
      : "application/octet-stream"
    const size = held !== undefined && held.body.kind === "bytes" ? held.body.size : undefined
    const kind = kindOf(mediaType)
    return {
      key: ref.block,
      block: ref.block,
      kind,
      mediaType,
      ...(size === undefined ? {} : { size }),
      name: ref.name ?? `${kind} · ${mediaType.split(";")[0]}`,
      uri: payloadUrl(ref.block),
    }
  })

const web = Platform.OS === "web"

/** Web renders real <video>/<audio> over the Range door; `autoPlay` only
 * where the open IS the user's gesture — an inline slot never autoplays. */
const DomMedia = ({ tag, uri, autoPlay }: { tag: "video" | "audio"; uri: string; autoPlay?: boolean }) =>
  createElement(tag, {
    src: uri,
    controls: true,
    autoPlay: autoPlay === true,
    playsInline: true,
    style:
      tag === "video"
        ? { maxWidth: "100%", maxHeight: "100%", borderRadius: 8, outline: "none" }
        : { width: "100%", maxWidth: 460, outline: "none" },
  })

const DomPdf = ({ uri, title }: { uri: string; title: string }) =>
  createElement("iframe", { src: uri, title, style: { flex: 1, width: "100%", height: "100%", border: "none", background: color.fill } })

/** One tile body — the same visual in the feed gallery and the composer
 * strip. A video tile previews its own first frame (metadata preload —
 * the Range door serves the slice, never the whole file). */
const TileBody = ({
  entry,
  large,
  onRatio,
}: {
  entry: Readonly<{ kind: AttachmentKind; name: string; uri?: string; size?: number; mediaType: string }>
  large: boolean
  onRatio?: (ratio: number) => void
}) => {
  const [broken, setBroken] = useState(false)
  if (entry.kind === "image" && entry.uri !== undefined && !broken) {
    return (
      <Image
        source={{ uri: entry.uri }}
        style={styles.tileImage}
        resizeMode="cover"
        onError={() => setBroken(true)}
        // the media names its own aspect — the box follows the picture,
        // never a fixed crop
        onLoad={(event) => {
          const source = (event.nativeEvent as { source?: { width?: number; height?: number } }).source
          if (source?.width !== undefined && source.height !== undefined && source.height > 0) onRatio?.(source.width / source.height)
        }}
        accessibilityLabel={entry.name}
      />
    )
  }
  if (entry.kind === "video" && entry.uri !== undefined) {
    return (
      <View style={[styles.tileFill, styles.tileVideo]}>
        {web &&
          !broken &&
          createElement("video", {
            src: `${entry.uri}#t=0.1`,
            muted: true,
            preload: "metadata",
            playsInline: true,
            onError: () => setBroken(true),
            onLoadedMetadata: (event: { currentTarget?: { videoWidth?: number; videoHeight?: number } }) => {
              const element = event.currentTarget
              if (element?.videoWidth !== undefined && element.videoHeight !== undefined && element.videoHeight > 0)
                onRatio?.(element.videoWidth / element.videoHeight)
            },
            style: { position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover" },
          })}
        <Text style={[styles.playGlyph, large && styles.playGlyphLarge]}>▶</Text>
        {large && (
          <Text style={styles.tileVideoName} numberOfLines={1}>
            {entry.name}
          </Text>
        )}
      </View>
    )
  }
  return (
    <View style={[styles.tileFill, styles.tileDoc]}>
      <Text style={styles.docGlyph}>{GLYPH[entry.kind]}</Text>
      <Text style={styles.tileDocName} numberOfLines={large ? 2 : 1}>
        {entry.name}
      </Text>
      <Text style={styles.tileDocMeta} numberOfLines={1}>
        {sizeLabel(entry.size)}
      </Text>
    </View>
  )
}

/** ONE media-box law for every tile, single or grid: the box follows the
 * media's OWN aspect inside fixed bounds — the default stands until the
 * media names its ratio. */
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

const TILE = 112

const gridBox = (ratio: number | undefined): { width: number; height: number } => {
  if (ratio === undefined || !(ratio > 0)) return { width: TILE, height: TILE }
  return { width: Math.round(Math.min(Math.max(TILE * ratio, 64), 224)), height: TILE }
}

/**
 * The gallery: a lone media follows its own aspect, a lone audio IS an
 * inline player (the voice-message grammar), a lone document is a chip,
 * several pack into a grid. Tapping opens the viewer or the side pane.
 */
export const Gallery = ({ entries, onOpen }: { entries: readonly AttachmentEntry[]; onOpen: (index: number) => void }) => {
  const [fitted, setFitted] = useState<Readonly<{ [key: string]: number }>>({})
  if (entries.length === 0) return null
  const single = entries.length === 1
  const lone = entries[0]
  if (single && lone !== undefined && lone.kind === "audio" && web) {
    return (
      <View style={styles.audioInline}>
        <DomMedia tag="audio" uri={lone.uri} />
      </View>
    )
  }
  if (single && lone !== undefined && lone.kind !== "image" && lone.kind !== "video") {
    return (
      <Pressable accessibilityLabel={`Open ${lone.name}`} style={styles.chip} onPress={() => onOpen(0)}>
        <Text style={styles.chipGlyph}>{GLYPH[lone.kind]}</Text>
        <View style={styles.chipText}>
          <Text style={styles.tileDocName} numberOfLines={1}>
            {lone.name}
          </Text>
          <Text style={styles.tileDocMeta}>{sizeLabel(lone.size)}</Text>
        </View>
      </Pressable>
    )
  }
  return (
    <View style={single ? styles.gallerySingle : styles.galleryGrid}>
      {entries.map((entry, at) => {
        const media = entry.kind === "image" || entry.kind === "video"
        const box = single ? [styles.tileSingleMedia, singleBox(fitted[entry.key])] : media ? [styles.tileGrid, gridBox(fitted[entry.key])] : styles.tileGrid
        return (
          <Pressable key={entry.key} accessibilityLabel={`Open ${entry.name}`} onPress={() => onOpen(at)} style={box}>
            <TileBody entry={entry} large={single} onRatio={media ? (ratio) => setFitted((held) => ({ ...held, [entry.key]: ratio })) : undefined} />
          </Pressable>
        )
      })}
    </View>
  )
}

/**
 * The composer strip, the legacy's: staged attachments before the
 * send — remove one, retry a failed upload, clear all. Upload state
 * draws on the tile itself, so a failure is visible exactly where the
 * fix is.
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
  return (
    <View style={styles.strip}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.stripContent}>
        {staged.map((item) => (
          <View key={item.id} style={styles.stripTile}>
            <TileBody
              entry={{ kind: kindOf(item.mediaType), name: item.name, size: item.size, mediaType: item.mediaType, ...(item.previewUrl === undefined ? {} : { uri: item.previewUrl }) }}
              large={false}
            />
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

/**
 * THE ONE media surface: an entry's drawn body — the lightbox viewer and
 * the side pane render through here, so the two frames can never
 * disagree on how a file draws. `tone` picks the ink for the identity
 * fallback: "backdrop" draws on the lightbox's committed overlay,
 * "panel" on the sky. An image with `onPressImage` closes on its own
 * tap (the viewer's law); without it the image is inert content.
 */
export const MediaSurface = ({
  entry,
  tone,
  onPressImage,
}: {
  entry: AttachmentEntry
  tone: "backdrop" | "panel"
  onPressImage?: () => void
}) => {
  const ink =
    tone === "backdrop"
      ? { glyph: color.overlayMuted, name: color.overlayInk, meta: color.overlayMuted }
      : { glyph: color.inkMuted, name: color.ink, meta: color.inkMuted }
  if (entry.kind === "image") {
    const image = <Image source={{ uri: entry.uri }} style={styles.viewerImage} resizeMode="contain" accessibilityLabel={entry.name} />
    return onPressImage === undefined ? (
      <View style={styles.viewerFill}>{image}</View>
    ) : (
      <Pressable style={styles.viewerFill} onPress={onPressImage} accessibilityLabel="Close viewer">
        {image}
      </Pressable>
    )
  }
  if ((entry.kind === "video" || entry.kind === "audio") && web) {
    return (
      <View style={styles.viewerMedia} pointerEvents="box-none">
        <DomMedia tag={entry.kind} uri={entry.uri} autoPlay />
      </View>
    )
  }
  if (entry.kind === "pdf" && web) {
    return (
      <View style={styles.viewerPdf}>
        <DomPdf uri={entry.uri} title={entry.name} />
      </View>
    )
  }
  return (
    <View style={styles.identity}>
      <Text style={[styles.identityGlyph, { color: ink.glyph }]}>{GLYPH[entry.kind]}</Text>
      <Text style={[styles.identityName, { color: ink.name }]} numberOfLines={2}>
        {entry.name}
      </Text>
      <Text style={[styles.identityMeta, { color: ink.meta }]}>{metaLabel(entry)}</Text>
      <Pressable accessibilityLabel={`Open ${entry.name}`} style={styles.openButton} onPress={() => void Linking.openURL(entry.uri)}>
        <Text style={styles.openButtonText}>Open</Text>
      </Pressable>
    </View>
  )
}

/** The one pager under a multi-entry surface — the viewer's footer and
 * the side pane's: previous, the count, next; nothing when one entry
 * stands. `tone` picks the ink, as MediaSurface does. */
export const Pager = ({ index, count, onIndex, tone }: { index: number; count: number; onIndex: (index: number) => void; tone: "backdrop" | "panel" }) => {
  if (count <= 1) return null
  const ink = tone === "backdrop" ? color.overlayInk : color.inkSecondary
  const size = tone === "backdrop" ? 18 : 16
  return (
    <View style={tone === "backdrop" ? styles.viewerFooter : styles.paneFooter}>
      <Pressable
        accessibilityLabel="Previous attachment"
        style={[styles.pagerAction, index === 0 && styles.pagerActionDisabled]}
        disabled={index === 0}
        onPress={() => onIndex(index - 1)}
        hitSlop={6}
      >
        <Ionicons name="chevron-back" size={size} color={ink} />
      </Pressable>
      <Text style={[styles.pagerCount, { color: tone === "backdrop" ? color.overlayMuted : color.inkMuted }]}>{`${index + 1} / ${count}`}</Text>
      <Pressable
        accessibilityLabel="Next attachment"
        style={[styles.pagerAction, index === count - 1 && styles.pagerActionDisabled]}
        disabled={index === count - 1}
        onPress={() => onIndex(index + 1)}
        hitSlop={6}
      >
        <Ionicons name="chevron-forward" size={size} color={ink} />
      </Pressable>
    </View>
  )
}

/**
 * The viewer: one lightbox INSIDE the pane (the work area — never over
 * the shell header: the caption buttons stay live), Escape and arrows
 * drive it on web, the free area closes it, an image additionally
 * closes on its own tap; interactive content keeps its taps.
 */
export const Viewer = ({
  entries,
  index,
  onClose,
  onIndex,
}: {
  entries: readonly AttachmentEntry[]
  index: number
  onClose: () => void
  onIndex: (index: number) => void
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
  const body = <MediaSurface entry={entry} tone="backdrop" onPressImage={onClose} />

  return (
    <View style={styles.viewerBackdrop}>
      <Pressable style={StyleSheet.absoluteFill as object} onPress={onClose} accessibilityLabel="Close viewer backdrop" />
      <View style={styles.viewerColumn} pointerEvents="box-none">
        <View style={styles.viewerHeader}>
          <View style={styles.viewerTitleBlock}>
            <Text style={styles.viewerTitle} numberOfLines={1}>
              {entry.name}
            </Text>
            <Text style={styles.viewerMeta} numberOfLines={1}>
              {metaLabel(entry)}
            </Text>
          </View>
          <Pressable accessibilityLabel="Download" style={styles.viewerAction} onPress={() => void Linking.openURL(entry.uri)} hitSlop={6}>
            <Ionicons name="download-outline" size={18} color={color.overlayInk} />
          </Pressable>
          <Pressable accessibilityLabel="Close viewer" style={styles.viewerAction} onPress={onClose} hitSlop={6}>
            <Ionicons name="close" size={18} color={color.overlayInk} />
          </Pressable>
        </View>
        <View style={styles.viewerBody} pointerEvents="box-none">
          {body}
        </View>
        <Pager index={index} count={entries.length} onIndex={onIndex} tone="backdrop" />
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  gallerySingle: { alignSelf: "stretch" },
  galleryGrid: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  tileSingleMedia: { borderRadius: 14, overflow: "hidden", backgroundColor: color.border },
  tileGrid: { width: TILE, height: TILE, borderRadius: 12, overflow: "hidden", backgroundColor: color.border },
  tileImage: { width: "100%", height: "100%" },
  tileFill: { width: "100%", height: "100%", alignItems: "center", justifyContent: "center", gap: 4, padding: 10 },
  tileVideo: { backgroundColor: color.mediaGround },
  tileVideoName: { position: "absolute", bottom: 6, color: color.mediaInk, fontSize: 11, maxWidth: "90%" },
  tileDoc: { backgroundColor: color.fill, minHeight: 92 },
  tileDocName: { color: color.ink, fontSize: 12, fontWeight: "600", textAlign: "center", maxWidth: "94%" },
  tileDocMeta: { color: color.inkMuted, fontSize: 10, maxWidth: "94%" },
  docGlyph: { fontSize: 22, color: color.inkMuted },
  playGlyph: { position: "absolute", color: color.mediaInk, fontSize: 26, textShadowColor: color.mediaGround, textShadowRadius: 8 },
  playGlyphLarge: { fontSize: 40 },
  audioInline: { alignSelf: "stretch", width: 300 },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    backgroundColor: color.fill,
    borderWidth: 1,
    borderColor: color.border,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 8,
    maxWidth: 320,
  },
  chipGlyph: { fontSize: 20, color: color.inkMuted },
  chipText: { gap: 1, flexShrink: 1 },

  strip: { gap: 6, paddingBottom: 2 },
  stripContent: { gap: 8, paddingHorizontal: 2 },
  stripTile: { width: 84, height: 84, borderRadius: 12, overflow: "hidden", backgroundColor: color.border },
  stripOverlay: { ...(StyleSheet.absoluteFill as object), alignItems: "center", justifyContent: "center", backgroundColor: color.scrim },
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

  // The overlay fills the PANE (the work area), never the window: the
  // shell header and the native caption buttons stay above and live,
  // and overflow CLIPS — a portrait video once drew past the pane.
  viewerBackdrop: { ...(StyleSheet.absoluteFill as object), backgroundColor: color.overlayBackdrop, zIndex: 40, overflow: "hidden" },
  viewerColumn: { flex: 1 },
  viewerFill: { flex: 1, alignSelf: "stretch", alignItems: "center", justifyContent: "center" },
  viewerHeader: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16, paddingVertical: 12 },
  viewerTitleBlock: { flex: 1, gap: 1 },
  viewerTitle: { color: color.overlayInk, fontSize: 15, fontWeight: "600" },
  viewerMeta: { color: color.overlayMuted, fontSize: 12 },
  viewerAction: { padding: 8, borderRadius: 8 },
  pagerAction: { padding: 8, borderRadius: 8 },
  pagerActionDisabled: { opacity: 0.3 },
  pagerCount: { fontSize: 13, fontVariant: ["tabular-nums"] },
  paneFooter: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 16, paddingVertical: 8 },
  // the media slot is BOUNDED by the body's own height, so the DOM
  // element's maxHeight has a real ceiling
  viewerBody: { flex: 1, minHeight: 0, alignItems: "center", justifyContent: "center", paddingHorizontal: 16 },
  viewerImage: { width: "100%", height: "100%" },
  viewerMedia: { flex: 1, minHeight: 0, width: "100%", maxWidth: 860, alignItems: "center", justifyContent: "center" },
  viewerPdf: { flex: 1, width: "100%", maxWidth: 960, alignSelf: "center", borderRadius: 12, overflow: "hidden", marginVertical: 10 },
  viewerFooter: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 18, paddingVertical: 12 },
  identity: { alignItems: "center", gap: 6, maxWidth: 420 },
  identityGlyph: { fontSize: 44 },
  identityName: { fontSize: 16, fontWeight: "600", textAlign: "center" },
  identityMeta: { fontSize: 13 },
  openButton: { borderRadius: 10, paddingHorizontal: 18, paddingVertical: 9, marginTop: 10, backgroundColor: color.accent },
  openButtonText: { fontSize: 14, fontWeight: "600", color: color.onAccent },
})
