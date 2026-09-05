import { Ionicons } from "@expo/vector-icons"
import { createElement, useCallback } from "react"
import { Image, Linking, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native"
import type { WirePart } from "../../../server/wire.ts"
import { useKeydown } from "./dom.ts"
import { color, font } from "./theme.ts"

export type DraftAttachment = Readonly<{ name: string; mediaType: string; data: string }>

export type MediaEntry = Readonly<{
  address: string
  mediaType: string
  uri: string
}>

const family = (mediaType: string): string => mediaType.split("/")[0] ?? ""
const glyph = (mediaType: string): keyof typeof Ionicons.glyphMap => {
  if (family(mediaType) === "audio") return "musical-note-outline"
  if (family(mediaType) === "video") return "videocam-outline"
  if (mediaType === "application/pdf") return "document-text-outline"
  return "document-outline"
}

export const dataEntries = (parts: readonly WirePart[], source: (address: string) => string): readonly MediaEntry[] =>
  parts.flatMap((part) => part.kind === "data" ? [{ address: part.address, mediaType: part.mediaType, uri: source(part.address) }] : [])

const Tile = ({ entry, large = false, tone = "panel" }: Readonly<{ entry: MediaEntry; large?: boolean; tone?: "panel" | "overlay" }>) => {
  if (entry.mediaType.startsWith("image/")) return <Image source={{ uri: entry.uri }} resizeMode="contain" style={styles.image} accessibilityLabel={entry.mediaType} />
  const overlay = tone === "overlay"
  return (
    <View style={[styles.identity, large && styles.identityLarge]}>
      <Ionicons name={glyph(entry.mediaType)} size={large ? 42 : 22} color={overlay ? color.overlayMuted : color.inkMuted} />
      <Text style={overlay ? styles.viewerType : styles.type} numberOfLines={1}>{entry.mediaType}</Text>
    </View>
  )
}

export const Gallery = ({ entries, onOpen }: Readonly<{ entries: readonly MediaEntry[]; onOpen(index: number): void }>) => {
  if (entries.length === 0) return null
  return (
    <View style={entries.length === 1 ? styles.single : styles.grid}>
      {entries.map((entry, index) => (
        <Pressable key={`${entry.address}:${index}`} accessibilityLabel={`Open ${entry.mediaType}`} onPress={() => onOpen(index)} style={entries.length === 1 ? styles.singleTile : styles.gridTile}>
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

export const MediaPane = ({ entry, tone = "panel" }: Readonly<{ entry: MediaEntry; tone?: "panel" | "overlay" }>) => {
  const mediaFamily = family(entry.mediaType)
  if (entry.mediaType.startsWith("image/")) return <Image source={{ uri: entry.uri }} resizeMode="contain" style={styles.viewerImage} />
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
          <Pressable accessibilityLabel="Open data" onPress={() => void Linking.openURL(entry.uri)} hitSlop={8}>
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

const styles = StyleSheet.create({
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
  pager: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 18, padding: 14 },
  pagerText: { color: color.overlayMuted, fontSize: 12 },
  strip: { gap: 8, paddingHorizontal: 2 },
  draft: { width: 210, height: 54, flexDirection: "row", alignItems: "center", gap: 9, borderRadius: 11, borderWidth: 1, borderColor: color.border, backgroundColor: color.fill, paddingHorizontal: 10 },
  draftText: { flex: 1, minWidth: 0 },
  draftName: { color: color.ink, fontSize: 11, fontWeight: "600" },
  draftType: { color: color.inkMuted, fontSize: 9 },
})
