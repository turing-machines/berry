import { Ionicons } from "@expo/vector-icons"
import { createElement, useCallback, useEffect, useState } from "react"
import { Alert, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native"
import { ImageView as Image } from "./image-view"
import { clientEnvironment } from "./client-environment"
import type { WirePart } from "../../../server/wire.ts"
import { useKeydown } from "./dom.ts"
import { color, font, themedStyles } from "./theme"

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
  url.searchParams.set("filename", (entry.name ?? entry.address).replace(/[\x00-\x1f\x7f/\\]/g, "_").slice(0, 200) || entry.address)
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
      {entries.map((entry, index) => (
        <Pressable key={`${entry.address}:${index}`} accessibilityLabel={`Open ${entry.name ?? entry.mediaType}`} onPress={() => onOpen(index)} style={entries.length === 1 ? styles.singleTile : styles.gridTile}>
          <Tile entry={entry} />
        </Pressable>
      ))}
    </View>
  )
}

const WebMedia = ({ entry }: Readonly<{ entry: MediaEntry }>) => {
  const kind = family(entry.mediaType)
  if (kind !== "audio" && kind !== "video") return null
  return createElement(kind, {
    src: entry.uri,
    controls: true,
    autoPlay: true,
    style: { maxWidth: "100%", maxHeight: "100%" },
  })
}

const TextMedia = ({ entry }: Readonly<{ entry: MediaEntry }>) => {
  const [text, setText] = useState("Loading…")
  useEffect(() => {
    const controller = new AbortController()
    const timer = setTimeout(() => { setText("Preview timed out; download the file to read it"); controller.abort() }, 15_000)
    setText("Loading…")
    void (async () => {
      const response = await clientEnvironment.request(entry.uri, { signal: controller.signal })
      if (!response.ok) throw new Error(`File request failed (${response.status})`)
      const reader = response.body?.getReader()
      if (reader === undefined) throw new Error("Preview is unavailable; download the file to read it")
      const limit = 256 * 1024
      const decoder = new TextDecoder()
      let size = 0, result = ""
      try {
        while (size < limit) {
          const chunk = await reader.read()
          if (chunk.done) { result += decoder.decode(); if (!controller.signal.aborted) setText(result); return }
          const shown = chunk.value.subarray(0, limit - size)
          size += shown.length
          result += decoder.decode(shown, { stream: true })
        }
        if (!controller.signal.aborted) setText(`${result}\n\nPreview limited to 256 KB. Download the complete file.`)
      } finally { await reader.cancel() }
    })().catch(error => { if (!controller.signal.aborted) setText(String(error)) }).finally(() => clearTimeout(timer))
    return () => { clearTimeout(timer); controller.abort() }
  }, [entry.uri])
  return <ScrollView style={styles.textReader}><Text selectable style={styles.fileText}>{text}</Text></ScrollView>
}

export const MediaPane = ({ entry, tone = "panel" }: Readonly<{ entry: MediaEntry; tone?: "panel" | "overlay" }>) => {
  const mediaFamily = family(entry.mediaType)
  if (entry.mediaType.startsWith("image/")) return <Image source={{ uri: entry.uri }} resizeMode="contain" style={styles.viewerImage} />
  if (mediaFamily === "text" || entry.mediaType === "application/json") return <TextMedia key={entry.uri} entry={entry} />
  if (Platform.OS === "web" && (mediaFamily === "audio" || mediaFamily === "video")) return <WebMedia entry={entry} />
  return <Tile entry={entry} large tone={tone} />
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
            <Text style={styles.viewerName} numberOfLines={1}>{entry.mediaType}</Text>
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
        <Pressable accessibilityLabel={`Remove ${attachment.name}`} onPress={() => onRemove(index)} hitSlop={7}>
          <Ionicons name="close" size={14} color={color.inkMuted} />
        </Pressable>
      </View>
    ))}
  </ScrollView>
)

const styles = themedStyles(() => ({
  single: { alignSelf: "stretch" },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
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
  textReader: { alignSelf: "stretch", flex: 1 },
  fileText: { color: color.ink, fontFamily: font.mono, fontSize: 12, lineHeight: 18 },
  pager: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 18, padding: 14 },
  pagerText: { color: color.overlayMuted, fontSize: 12 },
  strip: { gap: 8, paddingHorizontal: 2 },
  draft: { width: 210, height: 54, flexDirection: "row", alignItems: "center", gap: 9, borderRadius: 11, borderWidth: 1, borderColor: color.border, backgroundColor: color.fill, paddingHorizontal: 10 },
  draftText: { flex: 1, minWidth: 0 },
  draftName: { color: color.ink, fontSize: 11, fontWeight: "600" },
  draftType: { color: color.inkMuted, fontSize: 9 },
}))
