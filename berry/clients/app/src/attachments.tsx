import { Ionicons } from "@expo/vector-icons"
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { ActivityIndicator, Modal, Linking, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native"
import { ContentViewer } from "./content-viewer"
import { ImageView as Image, imageSize } from "./image-view"
import { clientEnvironment } from "./client-environment"
import type { WirePart } from "../../../server/wire.ts"
import { useKeydown } from "./dom.ts"
import { color, font, themedStyles } from "./theme"
import { fileBytes, fileText, PreviewError } from "./file-preview.ts"
import { renderMarkdown } from "./prose.ts"
import { ProseView } from "./prose-view"
import { DocumentFrame } from "./document-frame"
import { pdfDocument } from "./pdf-document.ts"
import { extension } from "../../../utils/media.ts"
import { attachmentName } from "../../../utils/file-name.ts"
import { MediaPlayer } from "./media-player"
import { VideoTile } from "./video-tile"
import { ScreenContent } from "./screen-content"
import { Api } from "./api.ts"
import { transferWords, type TransferResult } from "./transfer-result.ts"
import type { DraftAttachment, MediaEntry } from "./presentation-types.ts"
import { draftUri } from "./pick-attachments.ts"

export const downloadUri = (entry: MediaEntry): string => {
  const directory = entry.screen !== undefined && entry.mediaType === "application/vnd.berry.directory"
  const url = new URL(directory ? new Api(new URL(entry.uri).origin).screenData(entry.screen!) : entry.uri)
  const name = attachmentName(entry).replace(/[\x00-\x1f\x7f/\\]/g, "_").slice(0, 180)
  url.searchParams.set("filename", directory ? `${name}.tar` : /\.[a-z0-9]{1,10}$/i.test(name) ? name : `${name}.${extension(entry.mediaType)}`)
  return url.toString()
}

const family = (mediaType: string): string => mediaType.split("/")[0] ?? ""
const glyph = (mediaType: string): keyof typeof Ionicons.glyphMap => {
  if (family(mediaType) === "audio") return "musical-note-outline"
  if (family(mediaType) === "video") return "videocam-outline"
  if (mediaType === "application/pdf") return "document-text-outline"
  return "document-outline"
}

export const dataEntries = (parts: readonly WirePart[], source: (address: string) => string): readonly MediaEntry[] =>
  parts.flatMap((part) => part.kind === "data" ? [{ address: part.address, mediaType: part.mediaType, uri: source(part.address), ...(part.name === undefined ? {} : { name: part.name }), ...(part.path === undefined ? {} : { path: part.path }), ...(part.bytes === undefined ? {} : { bytes: part.bytes }), ...(part.screen === undefined ? {} : { screen: part.screen }) }] : [])

const VISUAL = /^(image|video)\//
const galleryIndices = (entries: readonly MediaEntry[], index: number): readonly number[] =>
  VISUAL.test(entries[index]?.mediaType ?? "") ? entries.flatMap((entry, at) => VISUAL.test(entry.mediaType) ? [at] : []) : []
const MOSAIC_WIDTH = 360
const GAP = 3
const size = (bytes: number): string => bytes < 1024 ? `${bytes} B` : bytes < 1048576 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1048576).toFixed(1)} MB`

/** A picture fills its tile at its own aspect ratio; in a mosaic the tile crops it like a messenger does. */
const PhotoTile = ({ uri, name, onAspect, onReady }: Readonly<{ uri: string; name: string; onAspect?(aspect: number): void; onReady(): void }>) => (
  <Image source={{ uri }} resizeMode="cover" style={styles.fill} accessibilityLabel={name}
    onLoad={event => {
      const source = (event.nativeEvent as { source?: { width?: number; height?: number } }).source
      if (source?.width && source.height) onAspect?.(source.width / source.height)
      onReady()
    }} />
)

/** A tile whose source moves keeps the frame it shows until the next source has loaded. A sent picture is drawn from
 * the local bytes at once; the acknowledged message names the served copy instead, which comes over the network, and
 * the tile stood empty while it came. */
const HeldTile = ({ uri, render }: Readonly<{ uri: string; render(uri: string, onReady: () => void): ReactNode }>) => {
  const [shown, setShown] = useState(uri)
  return <>{[...new Set([shown, uri])].map(layer => (
    <View key={layer} pointerEvents="none" style={[styles.layer, layer !== shown && styles.waiting]}>{render(layer, () => setShown(layer))}</View>
  ))}</>
}

/** Pictures and clips stand as tiles without frames: one at its natural shape, several as a mosaic. */
const Mosaic = ({ items, onOpen }: Readonly<{ items: readonly Readonly<{ entry: MediaEntry; index: number }>[]; onOpen(index: number): void }>) => {
  const [available, setAvailable] = useState(0)
  const [aspect, setAspect] = useState<number>()
  const count = items.length
  const width = Math.min(available || MOSAIC_WIDTH, MOSAIC_WIDTH)
  const columns = count === 1 ? 1 : count <= 4 ? 2 : 3
  const cell = Math.floor((width - GAP * (columns - 1)) / columns)
  const single = count === 1 ? (() => {
    const ratio = aspect ?? 4 / 3
    const height = Math.max(120, Math.min(Math.round(width / ratio), 420))
    return { width: Math.round(Math.min(width, height * ratio)), height }
  })() : undefined
  return (
    <View style={styles.mosaicHost} onLayout={event => setAvailable(event.nativeEvent.layout.width)}>
      <View style={[styles.mosaic, { width: single?.width ?? width }]}>
        {items.map(({ entry, index }, at) => {
          const wide = count === 3 && at === 0
          const box = single ?? { width: wide ? width : cell, height: wide ? Math.round(width * 9 / 16) : cell }
          const video = entry.mediaType.startsWith("video/")
          const name = attachmentName(entry)
          const aspect = single ? { onAspect: setAspect } : {}
          // Keyed by place: the address moves from the local copy to the served one when the message is acknowledged.
          return (
            <Pressable key={index} accessibilityRole="button" accessibilityLabel={`Open ${name}`} onPress={() => onOpen(index)} style={[styles.tile, box]}>
              <HeldTile uri={entry.uri} render={(uri, onReady) => video ? <VideoTile uri={uri} name={name} onReady={onReady} {...aspect} />
                : <PhotoTile uri={uri} name={name} onReady={onReady} {...aspect} />} />
              {video && <View pointerEvents="none" style={styles.play}><Ionicons name="play" size={22} color="#fff" style={styles.playGlyph} /></View>}
            </Pressable>
          )
        })}
      </View>
    </View>
  )
}

const FileChip = ({ entry, onPress }: Readonly<{ entry: MediaEntry; onPress(): void }>) => (
  <Pressable accessibilityRole="button" accessibilityLabel={`Open ${attachmentName(entry)}`} onPress={onPress} style={styles.chip}>
    <View style={styles.chipGlyph}><Ionicons name={entry.screen === undefined ? glyph(entry.mediaType) : "globe-outline"} size={20} color={color.accent} /></View>
    <View style={styles.chipText}>
      <Text numberOfLines={1} style={styles.chipName}>{attachmentName(entry)}</Text>
      <Text numberOfLines={1} style={styles.chipMeta}>{entry.screen === undefined ? [entry.bytes === undefined ? undefined : size(entry.bytes), entry.name === undefined ? undefined : entry.mediaType].filter(Boolean).join(" · ") : "Open web page"}</Text>
    </View>
  </Pressable>
)

export const Gallery = ({ entries, onOpen }: Readonly<{ entries: readonly MediaEntry[]; onOpen(index: number): void }>) => {
  if (entries.length === 0) return null
  const indexed = entries.map((entry, index) => ({ entry, index }))
  const visual = indexed.filter(({ entry }) => VISUAL.test(entry.mediaType))
  const audio = indexed.filter(({ entry }) => entry.mediaType.startsWith("audio/"))
  const files = indexed.filter(({ entry }) => !VISUAL.test(entry.mediaType) && !entry.mediaType.startsWith("audio/"))
  return (
    <View style={styles.gallery}>
      {visual.length > 0 && <Mosaic items={visual} onOpen={onOpen} />}
      {audio.map(({ entry, index }) => (
        <View key={`${entry.address}:${index}`} style={styles.audio}>
          <MediaPlayer uri={entry.uri} mediaType={entry.mediaType} name={attachmentName(entry)} />
        </View>
      ))}
      {files.map(({ entry, index }) => <FileChip key={`${entry.address}:${index}`} entry={entry} onPress={() => onOpen(index)} />)}
    </View>
  )
}

/** A preview that failed says so twice: the fault whole to the log, which on a phone is kept in logs/phone.log, and a
 * sentence to the person. Only a sentence written for them reaches the screen; an error of ours never does, where the
 * viewer printed String(error) as the document and logged nothing (2026-09-20, Pixel 9). */
const previewFailure = (entry: MediaEntry, error: unknown): string => {
  console.warn(`attachment preview failed: ${entry.mediaType} ${entry.address}: ${error instanceof Error ? `${error.name}: ${error.message}\n${error.stack ?? ""}` : String(error)}`)
  return error instanceof PreviewError ? error.message : "This file could not be shown here. Download it to open it."
}

const TextMedia = ({ entry, binary = false }: Readonly<{ entry: MediaEntry; binary?: boolean }>) => {
  const [document, setDocument] = useState({ text: "Loading…", prose: false })
  useEffect(() => {
    const controller = new AbortController()
    const timer = setTimeout(() => { setDocument({ text: "Preview timed out; download the file to read it", prose: false }); controller.abort() }, 15_000)
    setDocument({ text: "Loading…", prose: false })
    void (async () => {
      const { bytes, truncated } = await fileBytes(clientEnvironment.request, entry.uri, controller.signal, binary ? 4096 : 256 * 1024, true)
      const result = binary
        ? { text: `No formatted preview is available for ${entry.mediaType}. Download the file to open it in a compatible app.\n\nFile bytes (hex):\n${Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join(" ")}`, prose: false }
        : fileText(bytes, entry.mediaType, truncated)
      if (!controller.signal.aborted) setDocument({ ...result, text: result.text + (truncated ? "\n\nPreview limited. Download the complete file." : "") })
    })().catch(error => { if (!controller.signal.aborted) setDocument({ text: previewFailure(entry, error), prose: false }) }).finally(() => clearTimeout(timer))
    return () => { clearTimeout(timer); controller.abort() }
  }, [entry.uri, entry.mediaType, binary])
  const html = useMemo(() => document.prose ? renderMarkdown(document.text, { resolve: () => undefined, inline: new Set(), linked: new Set(), screens: false }) : undefined, [document])
  return <ScrollView style={styles.textReader} contentContainerStyle={styles.textContent}>{html === undefined ? <Text selectable style={styles.fileText}>{document.text}</Text>
    : <ProseView html={html} />}</ScrollView>
}

const PdfMedia = ({ entry }: Readonly<{ entry: MediaEntry }>) => {
  const [bytes, setBytes] = useState<Uint8Array>()
  const [error, setError] = useState("")
  useEffect(() => {
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)])
    void fileBytes(clientEnvironment.request, entry.uri, signal, 32 * 1024 * 1024)
      .then(result => { if (!controller.signal.aborted) setBytes(result.bytes) })
      .catch(error => { if (!controller.signal.aborted) setError(previewFailure(entry, error)) })
    return () => controller.abort()
  }, [entry.uri])
  const html = useMemo(() => bytes ? pdfDocument(bytes) : undefined, [bytes])
  return html ? <DocumentFrame html={html} title={attachmentName(entry)} /> : <Text style={styles.fileText}>{error || "Loading PDF…"}</Text>
}

/** A picture drawn at its own fitted size, so what stands around it is the backdrop, and a tap there closes the viewer
 * (an image stretched over the whole pane took every tap for itself). */
const FittedImage = ({ uri }: Readonly<{ uri: string }>) => {
  const [box, setBox] = useState<Readonly<{ width: number; height: number }>>()
  const [natural, setNatural] = useState<Readonly<{ width: number; height: number }>>()
  useEffect(() => {
    let live = true
    setNatural(undefined)
    imageSize(uri).then(({ width, height }) => { if (live) setNatural({ width: Math.max(1, width), height: Math.max(1, height) }) }, () => { if (live) setNatural({ width: 4, height: 3 }) })
    return () => { live = false }
  }, [uri])
  const scale = box && natural ? Math.min(box.width / natural.width, box.height / natural.height) : 0
  return <View style={styles.fitBox} pointerEvents="box-none" onLayout={event => setBox({ width: event.nativeEvent.layout.width, height: event.nativeEvent.layout.height })}>
    {scale > 0 && natural && <Image source={{ uri }} resizeMode="contain" style={{ width: Math.floor(natural.width * scale), height: Math.floor(natural.height * scale) }} />}
  </View>
}

export const MediaPane = ({ entry, autoplay = false }: Readonly<{ entry: MediaEntry; tone?: "panel" | "overlay"; autoplay?: boolean }>) => {
  const mediaFamily = family(entry.mediaType)
  if (entry.screen !== undefined) return <ScreenContent server={new URL(entry.uri).origin} address={entry.screen} />
  if (entry.mediaType.startsWith("image/")) return <FittedImage uri={entry.uri} />
  // A document stands in a bounded sheet, so the backdrop beside it takes the tap that closes the viewer.
  if (entry.mediaType === "application/pdf") return <View style={styles.document}><PdfMedia key={entry.uri} entry={entry} /></View>
  if (mediaFamily === "text" || entry.mediaType === "application/json") return <View style={styles.document}><TextMedia key={entry.uri} entry={entry} /></View>
  // A clip someone opened starts playing: opening it was the gesture.
  if (mediaFamily === "audio" || mediaFamily === "video") return <View style={styles.viewerPlayer}><MediaPlayer uri={entry.uri} mediaType={entry.mediaType} name={attachmentName(entry)} autoplay={autoplay && mediaFamily === "video"} /></View>
  return <View style={styles.document}><TextMedia key={entry.uri} entry={entry} binary /></View>
}

/** Only pictures and videos enter the gallery and its paging and dismissal gestures. */
const SwipePages = ({ entries, index, onIndex, onClose, label }: Readonly<{ entries: readonly MediaEntry[]; index: number; onIndex(index: number): void; onClose(): void; label: string }>) => {
  const [box, setBox] = useState<Readonly<{ width: number; height: number }>>()
  const pages = useRef<ScrollView>(null)
  useEffect(() => { if (box) pages.current?.scrollTo({ x: index * box.width, animated: true }) }, [index, box?.width])
  const paging = box && <ScrollView ref={pages} horizontal pagingEnabled nestedScrollEnabled showsHorizontalScrollIndicator={false} overScrollMode="never" bounces={false}
    contentOffset={{ x: index * box.width, y: 0 }} style={{ height: box.height }}
    onMomentumScrollEnd={event => { const page = Math.round(event.nativeEvent.contentOffset.x / box.width); if (page !== index && entries[page] !== undefined) onIndex(page) }}>
    {entries.map((entry, at) => <View key={`${entry.address}:${at}`} style={{ width: box.width, height: box.height }}>
      <Pressable accessibilityLabel={label} onPress={onClose} style={StyleSheet.absoluteFill} />
      <View style={styles.viewerBody} pointerEvents="box-none">{Math.abs(at - index) <= 1 && <MediaPane entry={entry} tone="overlay" autoplay={at === index} />}</View>
    </View>)}
  </ScrollView>
  return <View style={styles.surface} onLayout={event => setBox({ width: event.nativeEvent.layout.width, height: event.nativeEvent.layout.height })}>
    {box && <ScrollView pagingEnabled showsVerticalScrollIndicator={false} overScrollMode="never" bounces={false} contentOffset={{ x: 0, y: box.height }}
      onMomentumScrollEnd={event => { if (Math.round(event.nativeEvent.contentOffset.y / box.height) !== 1) onClose() }}>
      <View style={{ height: box.height }} />
      {paging}
      <View style={{ height: box.height }} />
    </ScrollView>}
  </View>
}

/** The one surface a picture, clip or document stands on, over the chat or in the dock: the media at its own
 * size, with paging only between pictures and videos; documents own their scrolling area. */
export const MediaSurface = ({ entries, index, onIndex, onClose, tone = "overlay", label = "Close viewer" }: Readonly<{
  entries: readonly MediaEntry[]
  index: number
  onIndex(index: number): void
  onClose(): void
  tone?: "panel" | "overlay"
  label?: string
}>) => {
  const entry = entries[index]
  if (entry === undefined) return null
  const gallery = galleryIndices(entries, index)
  const at = gallery.indexOf(index)
  const ink = tone === "overlay" && Platform.OS === "web" ? color.overlayInk : color.inkSecondary
  return (
    <View style={styles.surface}>
      {tone === "overlay" && Platform.OS !== "web" && at >= 0 ? <SwipePages entries={gallery.map(i => entries[i]!)} index={at} onIndex={i => onIndex(gallery[i]!)} onClose={onClose} label={label} /> : <>
        <Pressable accessibilityLabel={label} onPress={onClose} style={StyleSheet.absoluteFill} />
        <View style={styles.viewerBody} pointerEvents="box-none">
          <MediaPane entry={entry} tone={tone} autoplay />
        </View>
      </>}
      {gallery.length > 1 && (
        <View style={styles.pager} pointerEvents="box-none">
          <Pressable accessibilityLabel="Previous attachment" disabled={at === 0} onPress={() => onIndex(gallery[at - 1]!)}><Ionicons name="chevron-back" size={20} color={ink} /></Pressable>
          <Text style={[styles.pagerText, tone === "panel" && { color: color.inkMuted }]}>{`${at + 1} / ${gallery.length}`}</Text>
          <Pressable accessibilityLabel="Next attachment" disabled={at === gallery.length - 1} onPress={() => onIndex(gallery[at + 1]!)}><Ionicons name="chevron-forward" size={20} color={ink} /></Pressable>
        </View>
      )}
    </View>
  )
}

export const AttachmentActions = ({ entry, downloadable = true, ink = color.inkSecondary, size = 20 }: Readonly<{ entry: MediaEntry; downloadable?: boolean; ink?: string; size?: number }>) => {
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<string>()
  const pending = useRef(false), alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const perform = async (operation: () => Promise<TransferResult | undefined>) => {
    if (pending.current) return
    pending.current = true; setBusy(true); setFeedback(undefined)
    try {
      const result = await operation()
      if (alive.current && result !== undefined) setFeedback(transferWords(result))
    } catch {
      if (alive.current) setFeedback("This file could not be saved or shared. Check your connection and available storage, then try again. Your file is still available in Berry.")
    } finally { pending.current = false; if (alive.current) setBusy(false) }
  }
  const actionStyle = { minWidth: 44, minHeight: 44, alignItems: "center" as const, justifyContent: "center" as const, opacity: busy ? 0.5 : 1 }
  return <>
  {busy && <ActivityIndicator accessibilityLabel="Preparing file" size="small" color={ink} />}
  {downloadable && <Pressable accessibilityRole="button" accessibilityLabel="Download file" disabled={busy} accessibilityState={{ disabled: busy, busy }} style={actionStyle} onPress={() => void perform(() => clientEnvironment.download(downloadUri(entry)))}>
    <Ionicons name="download-outline" size={size} color={ink} />
  </Pressable>}
  {(entry.screen !== undefined || clientEnvironment.share) && <Pressable accessibilityRole="button" accessibilityLabel={entry.screen === undefined ? "Share file" : "Share page"} disabled={busy} accessibilityState={{ disabled: busy }} style={actionStyle} onPress={() => void perform(() => entry.screen === undefined ? clientEnvironment.share!(downloadUri(entry)) : new Api(new URL(entry.uri).origin).screenLink(entry.screen).then(uri => clientEnvironment.shareLink(uri)))}>
    <Ionicons name={Platform.OS === "android" ? "share-social-outline" : "share-outline"} size={size} color={ink} />
  </Pressable>}
  {entry.screen !== undefined && <Pressable accessibilityRole="button" accessibilityLabel="Open in browser" disabled={busy} style={actionStyle} onPress={() => void perform(async () => { await Linking.openURL(await new Api(new URL(entry.uri).origin).screenLink(entry.screen!)); return undefined })}>
    <Ionicons name="open-outline" size={size} color={ink} />
  </Pressable>}
  <Modal transparent visible={feedback !== undefined} animationType="fade" onRequestClose={() => setFeedback(undefined)}>
    <View style={{ flex: 1, justifyContent: "center", alignItems: "center", padding: 24, backgroundColor: color.shadowSoft }}>
      <View accessibilityViewIsModal style={{ maxWidth: 380, width: "100%", padding: 24, gap: 16, borderRadius: 16, backgroundColor: color.surface }}>
        <Text accessibilityRole="alert" style={{ color: color.ink, fontSize: 15, lineHeight: 22 }}>{feedback}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Close file message" onPress={() => setFeedback(undefined)} style={{ minHeight: 44, justifyContent: "center", alignItems: "center" }}><Text style={{ color: color.accent, fontWeight: "600" }}>OK</Text></Pressable>
      </View>
    </View>
  </Modal>
  </>
}

export const Viewer = ({ entries, index, onIndex, onClose, onDock }: Readonly<{
  entries: readonly MediaEntry[]
  index: number
  onIndex(index: number): void
  onClose(): void
  /** Moves this attachment into the side dock instead of the overlay. */
  onDock?(): void
}>) => {
  useKeydown(useCallback((event: KeyboardEvent) => {
    const gallery = galleryIndices(entries, index), at = gallery.indexOf(index)
    if (event.key === "ArrowLeft" && at > 0) onIndex(gallery[at - 1]!)
    if (event.key === "ArrowRight" && at >= 0 && at < gallery.length - 1) onIndex(gallery[at + 1]!)
  }, [entries, index, onIndex]))
  const entry = entries[index]
  if (entry === undefined) return null
  const ink = Platform.OS === "web" ? color.overlayInk : color.ink
  return <ContentViewer title={attachmentName(entry)} detail={[entry.bytes === undefined ? undefined : size(entry.bytes), entry.mediaType].filter(Boolean).join(" · ")} onClose={onClose}
    actions={<><AttachmentActions entry={entry} ink={ink} />{onDock && <Pressable accessibilityLabel="Open in side dock" onPress={onDock} hitSlop={8}><Ionicons name="albums-outline" size={19} color={ink} /></Pressable>}</>}>
    <MediaSurface entries={entries} index={index} onIndex={onIndex} onClose={onClose} label="Dismiss viewer" />
  </ContentViewer>
}

/** Pictures and clips wait in the composer as thumbnails drawn from the draft's own bytes, the way a messenger shows
 * what is about to be sent; other files as named chips. It draws again only when the attachments change: a keystroke
 * must not hand every picture's bytes to the platform anew. */
export const ComposerStrip = memo(({ attachments, onRemove }: Readonly<{
  attachments: readonly DraftAttachment[]
  onRemove(index: number): void
}>) => attachments.length === 0 ? null : (
  <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.strip}>
    {attachments.map((attachment, index) => {
      const visual = VISUAL.test(attachment.mediaType)
      const remove = <Pressable accessibilityRole="button" accessibilityLabel={`Remove ${attachment.name}`} onPress={() => onRemove(index)} hitSlop={7} style={visual ? styles.thumbRemove : undefined}>
        <Ionicons name="close" size={14} color={visual ? "#fff" : color.inkMuted} />
      </Pressable>
      if (visual) return (
        <View key={`${attachment.name}:${index}`} style={styles.thumb}>
          {attachment.mediaType.startsWith("video/")
            ? <><VideoTile uri={draftUri(attachment)} name={attachment.name} /><View pointerEvents="none" style={styles.play}><Ionicons name="play" size={14} color="#fff" style={styles.thumbPlay} /></View></>
            : <Image source={{ uri: draftUri(attachment) }} resizeMode="cover" style={styles.fill} accessibilityLabel={attachment.name} />}
          {remove}
        </View>
      )
      return (
        <View key={`${attachment.name}:${index}`} style={styles.draft}>
          <Ionicons name={glyph(attachment.mediaType)} size={16} color={color.inkMuted} />
          <View style={styles.draftText}>
            <Text numberOfLines={1} style={styles.draftName}>{attachment.name}</Text>
            <Text numberOfLines={1} style={styles.draftType}>{attachment.mediaType}</Text>
          </View>
          {remove}
        </View>
      )
    })}
  </ScrollView>
))

const styles = themedStyles(() => ({
  gallery: { alignSelf: "stretch", gap: 6 },
  mosaicHost: { alignSelf: "stretch" },
  mosaic: { flexDirection: "row", flexWrap: "wrap", gap: GAP, borderRadius: 14, overflow: "hidden" },
  tile: { overflow: "hidden", backgroundColor: color.fill },
  fill: { width: "100%", height: "100%" },
  layer: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0 },
  waiting: { opacity: 0 },
  play: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, alignItems: "center", justifyContent: "center" },
  playGlyph: { width: 46, height: 46, borderRadius: 23, backgroundColor: "rgba(0,0,0,0.45)", textAlign: "center", lineHeight: 46, paddingLeft: 3, overflow: "hidden" },
  audio: { alignSelf: "stretch", maxWidth: MOSAIC_WIDTH, borderRadius: 14, backgroundColor: color.fill, paddingHorizontal: 10, paddingVertical: 6 },
  chip: { flexDirection: "row", alignItems: "center", gap: 10, maxWidth: MOSAIC_WIDTH, borderRadius: 14, backgroundColor: color.fill, paddingHorizontal: 10, paddingVertical: 8 },
  chipGlyph: { flexShrink: 0, width: 38, height: 38, borderRadius: 19, alignItems: "center", justifyContent: "center", backgroundColor: color.surface },
  chipText: { flexShrink: 1, minWidth: 0, gap: 1 },
  chipName: { color: color.ink, fontSize: 13, fontWeight: "600" },
  chipMeta: { color: color.inkMuted, fontSize: 11 },
  viewerPlayer: { width: "100%", maxWidth: 960, padding: 12, borderRadius: 12, backgroundColor: color.surface },
  viewerType: { color: color.overlayInk, fontSize: 14 },
  surface: { flex: 1, minHeight: 0, alignSelf: "stretch" },
  viewerBody: { flex: 1, minHeight: 0, alignItems: "center", justifyContent: "center", padding: Platform.OS === "web" ? 20 : 0 },
  fitBox: { flex: 1, alignSelf: "stretch", alignItems: "center", justifyContent: "center" },
  document: { flex: 1, alignSelf: "center", width: "100%", ...(Platform.OS === "web" ? { maxWidth: 1100 } : {}) },
  textReader: { alignSelf: "stretch", flex: 1, backgroundColor: color.surface, borderRadius: Platform.OS === "web" ? 8 : 0 },
  textContent: { padding: 16 },
  fileText: { color: color.ink, fontFamily: font.mono, fontSize: 12, lineHeight: 18 },
  pager: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 18, padding: 14 },
  pagerText: { color: Platform.OS === "web" ? color.overlayMuted : color.inkMuted, fontSize: 12 },
  strip: { gap: 8, paddingHorizontal: 2 },
  draft: { width: 210, height: 54, flexDirection: "row", alignItems: "center", gap: 9, borderRadius: 11, borderWidth: 1, borderColor: color.border, backgroundColor: color.fill, paddingHorizontal: 10 },
  draftText: { flex: 1, minWidth: 0 },
  draftName: { color: color.ink, fontSize: 11, fontWeight: "600" },
  draftType: { color: color.inkMuted, fontSize: 9 },
  thumb: { width: 54, height: 54, borderRadius: 11, overflow: "hidden", backgroundColor: color.fill },
  thumbPlay: { width: 24, height: 24, borderRadius: 12, backgroundColor: "rgba(0,0,0,0.45)", textAlign: "center", lineHeight: 24, paddingLeft: 2, overflow: "hidden" },
  thumbRemove: { position: "absolute", top: 3, right: 3, width: 20, height: 20, borderRadius: 10, backgroundColor: "rgba(0,0,0,0.55)", alignItems: "center", justifyContent: "center" },
}))
