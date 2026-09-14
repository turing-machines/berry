import { Ionicons } from "@expo/vector-icons"
import { useCallback, useEffect, useMemo, useState } from "react"
import { Alert, Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native"
import { ImageView as Image } from "./image-view"
import { clientEnvironment } from "./client-environment"
import type { WirePart } from "../../../server/wire.ts"
import { useKeydown } from "./dom.ts"
import { color, font, themedStyles } from "./theme"
import { fileBytes, fileText } from "./file-preview.ts"
import { renderMarkdown } from "./prose.ts"
import { ProseView } from "./prose-view"
import { DocumentFrame } from "./document-frame"
import { pdfDocument } from "./pdf-document.ts"
import { extension } from "../../../utils/media.ts"
import { MediaPlayer } from "./media-player"

export type DraftAttachment = Readonly<{ name: string; mediaType: string; data: string }>

export type MediaEntry = Readonly<{
  address: string
  mediaType: string
  uri: string
  name?: string
  path?: string
  bytes?: number
}>

export const downloadUri = (entry: MediaEntry): string => {
  const url = new URL(entry.uri)
  url.searchParams.set("filename", (entry.name ?? `${entry.address}.${extension(entry.mediaType)}`).replace(/[\x00-\x1f\x7f/\\]/g, "_").slice(0, 200) || entry.address)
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
  parts.flatMap((part) => part.kind === "data" ? [{ address: part.address, mediaType: part.mediaType, uri: source(part.address), ...(part.name === undefined ? {} : { name: part.name }), ...(part.path === undefined ? {} : { path: part.path }), ...(part.bytes === undefined ? {} : { bytes: part.bytes }) }] : [])

const Tile = ({ entry, large = false, tone = "panel" }: Readonly<{ entry: MediaEntry; large?: boolean; tone?: "panel" | "overlay" }>) => {
  if (entry.mediaType.startsWith("image/")) return <Image source={{ uri: entry.uri }} resizeMode="contain" style={styles.image} accessibilityLabel={entry.mediaType} />
  const overlay = tone === "overlay"
  return (
    <View style={[styles.identity, large && styles.identityLarge]}>
      <Ionicons name={glyph(entry.mediaType)} size={large ? 42 : 22} color={overlay ? color.overlayMuted : color.inkMuted} />
      {entry.name !== undefined && <Text style={overlay ? styles.viewerType : styles.type} numberOfLines={2}>{entry.name}</Text>}
      <Text style={overlay ? styles.viewerType : styles.type} numberOfLines={1}>{entry.mediaType}</Text>
      {entry.bytes !== undefined && <Text style={overlay ? styles.viewerType : styles.type}>{entry.bytes < 1024 ? `${entry.bytes} B` : `${(entry.bytes / 1024).toFixed(1)} KB`}</Text>}
    </View>
  )
}

export const Gallery = ({ entries, onOpen }: Readonly<{ entries: readonly MediaEntry[]; onOpen(index: number): void }>) => {
  if (entries.length === 0) return null
  return (
    <View style={entries.length === 1 ? styles.single : styles.grid}>
      {entries.map((entry, index) => /^(audio|video)\//.test(entry.mediaType) ? (
        <View key={`${entry.address}:${index}`} style={styles.playerCard}>
          <MediaPlayer uri={entry.uri} mediaType={entry.mediaType} name={entry.name} />
          <Pressable accessibilityRole="button" accessibilityLabel={`Open ${entry.name ?? entry.mediaType}`} onPress={() => onOpen(index)} style={styles.playerCaption}>
            <Text numberOfLines={1} style={styles.playerName}>{entry.name ?? entry.mediaType}</Text>
            <Ionicons name="expand-outline" size={15} color={color.inkMuted} />
          </Pressable>
        </View>
      ) : (
        <Pressable key={`${entry.address}:${index}`} accessibilityRole="button" accessibilityLabel={`Open ${entry.name ?? entry.mediaType}`} onPress={() => onOpen(index)} style={entries.length === 1 ? styles.singleTile : styles.gridTile}>
          <Tile entry={entry} />
        </Pressable>
      ))}
    </View>
  )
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
    })().catch(error => { if (!controller.signal.aborted) setDocument({ text: String(error), prose: false }) }).finally(() => clearTimeout(timer))
    return () => { clearTimeout(timer); controller.abort() }
  }, [entry.uri, entry.mediaType, binary])
  const html = useMemo(() => document.prose ? renderMarkdown(document.text, { resolve: () => undefined, inline: new Set(), linked: new Set(), screens: false }) : undefined, [document])
  return <ScrollView style={styles.textReader}>{html === undefined ? <Text selectable style={styles.fileText}>{document.text}</Text>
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
      .catch(error => { if (!controller.signal.aborted) setError(error instanceof Error ? error.message : "Could not load PDF") })
    return () => controller.abort()
  }, [entry.uri])
  const html = useMemo(() => bytes ? pdfDocument(bytes) : undefined, [bytes])
  return html ? <DocumentFrame html={html} title={entry.name ?? "PDF document"} /> : <Text style={styles.fileText}>{error || "Loading PDF…"}</Text>
}

export const MediaPane = ({ entry }: Readonly<{ entry: MediaEntry; tone?: "panel" | "overlay" }>) => {
  const mediaFamily = family(entry.mediaType)
  if (entry.mediaType.startsWith("image/")) return <Image source={{ uri: entry.uri }} resizeMode="contain" style={styles.viewerImage} />
  if (entry.mediaType === "application/pdf") return <PdfMedia key={entry.uri} entry={entry} />
  if (mediaFamily === "text" || entry.mediaType === "application/json") return <TextMedia key={entry.uri} entry={entry} />
  if (mediaFamily === "audio" || mediaFamily === "video") return <View style={styles.viewerPlayer}><MediaPlayer uri={entry.uri} mediaType={entry.mediaType} name={entry.name} /></View>
  return <TextMedia key={entry.uri} entry={entry} binary />
}

export const Viewer = ({ entries, index, onIndex, onClose }: Readonly<{
  entries: readonly MediaEntry[]
  index: number
  onIndex(index: number): void
  onClose(): void
}>) => {
  useKeydown(useCallback((event: KeyboardEvent) => {
    if (event.key === "Escape") onClose()
    if (event.key === "ArrowLeft" && index > 0) onIndex(index - 1)
    if (event.key === "ArrowRight" && index < entries.length - 1) onIndex(index + 1)
  }, [entries.length, index, onClose, onIndex]))
  const entry = entries[index]
  if (entry === undefined) return null
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.viewer}>
        <Pressable accessibilityLabel="Close viewer" onPress={onClose} style={StyleSheet.absoluteFill} />
        <View style={styles.viewerHeader}>
          <View style={styles.viewerTitle}>
            <Text style={styles.viewerName} numberOfLines={1}>{entry.name ?? entry.mediaType}</Text>
            <Text selectable style={styles.viewerAddress} numberOfLines={1}>{entry.address}</Text>
          </View>
          <Pressable accessibilityLabel="Download file" onPress={() => void clientEnvironment.download(downloadUri(entry)).catch(error => Alert.alert("Download failed", error instanceof Error ? error.message : "Please try again."))} hitSlop={8}>
            <Ionicons name="open-outline" size={18} color={color.overlayInk} />
          </Pressable>
          <Pressable accessibilityLabel="Close viewer" onPress={onClose} hitSlop={8}>
            <Ionicons name="close" size={20} color={color.overlayInk} />
          </Pressable>
        </View>
        <View style={styles.viewerBody} pointerEvents="box-none">
          <MediaPane entry={entry} tone="overlay" />
        </View>
        {entries.length > 1 && (
          <View style={styles.pager}>
            <Pressable disabled={index === 0} onPress={() => onIndex(index - 1)}><Ionicons name="chevron-back" size={20} color={color.overlayInk} /></Pressable>
            <Text style={styles.pagerText}>{`${index + 1} / ${entries.length}`}</Text>
            <Pressable disabled={index === entries.length - 1} onPress={() => onIndex(index + 1)}><Ionicons name="chevron-forward" size={20} color={color.overlayInk} /></Pressable>
          </View>
        )}
      </View>
    </Modal>
  )
}

export const ComposerStrip = ({ attachments, onRemove }: Readonly<{
  attachments: readonly DraftAttachment[]
  onRemove(index: number): void
}>) => attachments.length === 0 ? null : (
  <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.strip}>
    {attachments.map((attachment, index) => (
      <View key={`${attachment.name}:${index}`} style={styles.draft}>
        <Ionicons name={glyph(attachment.mediaType)} size={16} color={color.inkMuted} />
        <View style={styles.draftText}>
          <Text numberOfLines={1} style={styles.draftName}>{attachment.name}</Text>
          <Text numberOfLines={1} style={styles.draftType}>{attachment.mediaType}</Text>
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel={`Remove ${attachment.name}`} onPress={() => onRemove(index)} hitSlop={7}>
          <Ionicons name="close" size={14} color={color.inkMuted} />
        </Pressable>
      </View>
    ))}
  </ScrollView>
)

const styles = themedStyles(() => ({
  single: { alignSelf: "stretch" },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  playerCard: { width: 360, maxWidth: "100%", borderRadius: 12, backgroundColor: color.fill, padding: 10, gap: 6 },
  playerCaption: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 30 },
  playerName: { flex: 1, color: color.inkMuted, fontSize: 11 },
  viewerPlayer: { width: "100%", maxWidth: 960, padding: 12, borderRadius: 12, backgroundColor: color.surface },
  singleTile: { width: 300, maxWidth: "100%", height: 190, borderRadius: 14, overflow: "hidden", backgroundColor: color.fill },
  gridTile: { width: 112, height: 112, borderRadius: 12, overflow: "hidden", backgroundColor: color.fill },
  image: { width: "100%", height: "100%" },
  identity: { flex: 1, alignItems: "center", justifyContent: "center", gap: 6, padding: 10 },
  identityLarge: { flex: 0 },
  type: { color: color.inkMuted, fontSize: 10, maxWidth: "100%" },
  viewerType: { color: color.overlayInk, fontSize: 14 },
  viewer: { flex: 1, backgroundColor: color.overlayBackdrop },
  viewerHeader: { flexDirection: "row", alignItems: "center", gap: 16, paddingHorizontal: 18, paddingVertical: 14 },
  viewerTitle: { flex: 1, minWidth: 0, gap: 2 },
  viewerName: { color: color.overlayInk, fontSize: 14, fontWeight: "600" },
  viewerAddress: { color: color.overlayMuted, fontFamily: font.mono, fontSize: 10 },
  viewerBody: { flex: 1, minHeight: 0, alignItems: "center", justifyContent: "center", padding: 20 },
  viewerImage: { width: "100%", height: "100%" },
  textReader: { alignSelf: "stretch", flex: 1, backgroundColor: color.surface, padding: 16, borderRadius: 8 },
  fileText: { color: color.ink, fontFamily: font.mono, fontSize: 12, lineHeight: 18 },
  pager: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 18, padding: 14 },
  pagerText: { color: color.overlayMuted, fontSize: 12 },
  strip: { gap: 8, paddingHorizontal: 2 },
  draft: { width: 210, height: 54, flexDirection: "row", alignItems: "center", gap: 9, borderRadius: 11, borderWidth: 1, borderColor: color.border, backgroundColor: color.fill, paddingHorizontal: 10 },
  draftText: { flex: 1, minWidth: 0 },
  draftName: { color: color.ink, fontSize: 11, fontWeight: "600" },
  draftType: { color: color.inkMuted, fontSize: 9 },
}))
