import { SCREEN_MEDIA_TYPE } from "../../aci/written-screen.ts"
import { Ionicons } from "@expo/vector-icons"
import { useEffect, useState } from "react"
import {
  ActivityIndicator,
  Image,
  Linking,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native"

import type { AttachmentRef } from "./feed"
import { DomAudio, DomFrame, DomScreen, DomVideo, isWeb } from "./dom"

/** A user act on a rendered screen, addressed by its blob block. */
export type ScreenEventHandler = (block: string, event: unknown) => void

/**
 * Attachment rendering: a mixed tile grid in the feed plus the built-in
 * viewer. Modality decides the tile and the viewer body: images preview and
 * zoom, video shows a real first-frame preview and plays in the viewer,
 * audio plays inline, documents open scrollable; everything can download.
 */
export const blobUrl = (serverUrl: string, block: string): string =>
  `${serverUrl}/blobs/${encodeURIComponent(block)}`

/**
 * Where a screen LIVES. A single page is its blob; a package is its own
 * ORIGIN — served under the manifest, so the relative paths its source
 * already uses resolve to its own files. One rule, so no caller has to
 * remember which kind it is holding.
 */
export const screenUrl = (serverUrl: string, item: Readonly<{ block: string; package?: true }>): string =>
  item.package === true
    ? `${serverUrl}/ui/${encodeURIComponent(item.block)}/`
    : blobUrl(serverUrl, item.block)

const kindOf = (mediaType: string): "page" | "image" | "video" | "audio" | "pdf" | "text" | "binary" => {
  // A text/html blob is a SCREEN: it renders live, not as a document. The
  // mediaType is the whole type system — no payload sniffing.
  if (mediaType === SCREEN_MEDIA_TYPE) return "page"
  if (mediaType.startsWith("image/")) return "image"
  if (mediaType.startsWith("video/")) return "video"
  if (mediaType.startsWith("audio/")) return "audio"
  if (mediaType === "application/pdf") return "pdf"
  if (mediaType.startsWith("text/") || mediaType === "application/json") return "text"
  return "binary"
}

const formatSize = (size: number): string => {
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / (1024 * 1024)).toFixed(1)} MB`
}

const FILE_ICON: { [kind: string]: keyof typeof Ionicons.glyphMap } = {
  page: "globe-outline",
  pdf: "document-text",
  text: "document-text",
  binary: "document",
  audio: "musical-notes",
  video: "videocam",
  image: "image",
}

/** One tile of the grid; audio renders as a full-width inline player. */
const Tile = ({
  item,
  serverUrl,
  onOpen,
}: {
  item: AttachmentRef
  serverUrl: string
  onOpen: (item: AttachmentRef) => void
}) => {
  const kind = kindOf(item.mediaType)
  const url = screenUrl(serverUrl, item)

  if (kind === "audio" && isWeb) {
    return (
      <View style={styles.audioRow}>
        <Text style={styles.fileName} numberOfLines={1}>
          {item.label}
        </Text>
        <DomAudio src={url} controls style={{ width: "100%", height: 36 }} />
      </View>
    )
  }
  if (kind === "image") {
    return (
      <Pressable style={styles.tile} onPress={() => onOpen(item)} accessibilityLabel={`Open ${item.label}`}>
        <Image source={{ uri: url }} style={styles.tileMedia} resizeMode="cover" />
        <Text style={styles.tileCaption} numberOfLines={1}>
          {item.label}
        </Text>
      </Pressable>
    )
  }
  if (kind === "video" && isWeb) {
    return (
      <Pressable style={styles.tile} onPress={() => onOpen(item)} accessibilityLabel={`Open ${item.label}`}>
        {/* preload="metadata" paints the first frame — the preview, not a bare player. */}
        <View style={styles.tileMedia} pointerEvents="none">
          <DomVideo src={url} preload="metadata" muted style={{ width: "100%", height: "100%", objectFit: "cover" }} />
          <View style={styles.playOverlay}>
            <Ionicons name="play" size={26} color="#ffffff" />
          </View>
        </View>
        <Text style={styles.tileCaption} numberOfLines={1}>
          {item.label}
        </Text>
      </Pressable>
    )
  }
  return (
    <Pressable style={styles.fileCard} onPress={() => onOpen(item)} accessibilityLabel={`Open ${item.label}`}>
      <Ionicons name={FILE_ICON[kind] ?? "document"} size={22} color="#5b6270" />
      <View style={styles.fileMeta}>
        <Text style={styles.fileName} numberOfLines={1}>
          {item.label}
        </Text>
        <Text style={styles.fileInfo}>{`${item.mediaType} · ${formatSize(item.size)}`}</Text>
      </View>
    </Pressable>
  )
}

export const AttachmentGrid = ({
  items,
  serverUrl,
  onOpen,
}: {
  items: readonly AttachmentRef[]
  serverUrl: string
  onOpen: (item: AttachmentRef) => void
}) => (
  <View style={styles.grid}>
    {items.map((item) => (
      <Tile key={item.block} item={item} serverUrl={serverUrl} onOpen={onOpen} />
    ))}
  </View>
)

/** Scrollable text body for document viewing: the whole file, not a clip. */
const TextBody = ({ url }: { url: string }) => {
  const [text, setText] = useState<string>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let alive = true
    fetch(url)
      .then((response) => response.text())
      .then((body) => {
        if (alive) setText(body)
      })
      .catch(() => {
        if (alive) setFailed(true)
      })
    return () => {
      alive = false
    }
  }, [url])
  if (failed) return <Text style={styles.viewerHint}>Could not load the document.</Text>
  if (text === undefined) return <ActivityIndicator color="#1d6ef2" style={{ marginTop: 40 }} />
  return (
    <ScrollView style={styles.docScroll} contentContainerStyle={styles.docContent}>
      <Text selectable style={styles.docText}>
        {text}
      </Text>
    </ScrollView>
  )
}

export const AttachmentViewer = ({
  item,
  serverUrl,
  onClose,
  onScreenEvent,
  onScreenFault,
}: {
  item: AttachmentRef | undefined
  serverUrl: string
  onClose: () => void
  onScreenEvent?: ScreenEventHandler
  onScreenFault?: ScreenEventHandler
}) => {
  if (item === undefined) return null
  const kind = kindOf(item.mediaType)
  const url = screenUrl(serverUrl, item)
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.viewerBackdrop}>
        <View style={styles.viewerHeader}>
          <Text style={styles.viewerTitle} numberOfLines={1}>
            {`${item.label} · ${item.mediaType} · ${formatSize(item.size)}`}
          </Text>
          <Pressable
            accessibilityLabel="Download"
            style={styles.viewerButton}
            onPress={() => void Linking.openURL(url)}
          >
            <Ionicons name="download" size={20} color="#ffffff" />
          </Pressable>
          <Pressable accessibilityLabel="Close" style={styles.viewerButton} onPress={onClose}>
            <Ionicons name="close" size={22} color="#ffffff" />
          </Pressable>
        </View>
        <View style={styles.viewerBody}>
          {kind === "image" && <Image source={{ uri: url }} style={styles.viewerImage} resizeMode="contain" />}
          {kind === "video" &&
            (isWeb ? (
              <DomVideo src={url} controls autoPlay style={{ maxWidth: "100%", maxHeight: "100%" }} />
            ) : (
              <Text style={styles.viewerHint}>Video playback is available on web.</Text>
            ))}
          {kind === "audio" &&
            (isWeb ? (
              <DomAudio src={url} controls style={{ width: "80%" }} />
            ) : (
              <Text style={styles.viewerHint}>Audio playback is available on web.</Text>
            ))}
          {kind === "page" &&
            (isWeb ? (
              <DomScreen
                src={url}
                title={item.label}
                {...(onScreenEvent !== undefined ? { onEvent: (event: unknown) => onScreenEvent(item.block, event) } : {})}
                {...(onScreenFault !== undefined ? { onFault: (fault: unknown) => onScreenFault(item.block, fault) } : {})}
                style={{ width: "100%", height: "100%", border: "none", display: "block", backgroundColor: "#ffffff" }}
              />
            ) : (
              <Text style={styles.viewerHint}>Live screens render on web.</Text>
            ))}
          {kind === "pdf" &&
            (isWeb ? (
              <DomFrame src={url} title={item.label} style={{ width: "100%", height: "100%", border: "none", backgroundColor: "#ffffff" }} />
            ) : (
              <Text style={styles.viewerHint}>Open on web to read this document.</Text>
            ))}
          {kind === "text" && <TextBody url={url} />}
          {kind === "binary" && (
            <Text style={styles.viewerHint}>{`No inline view for ${item.mediaType} — use download.`}</Text>
          )}
        </View>
      </View>
    </Modal>
  )
}

const styles = StyleSheet.create({
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  tile: { width: 168, gap: 4 },
  tileMedia: {
    width: 168,
    height: 118,
    borderRadius: 10,
    overflow: "hidden",
    backgroundColor: "#e3e7ee",
  },
  playOverlay: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(16, 24, 40, 0.25)",
  },
  tileCaption: { fontSize: 12, color: "#5b6270" },
  audioRow: { width: "100%", minWidth: 260, gap: 4 },
  fileCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    backgroundColor: "#eef1f5",
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    minWidth: 180,
    maxWidth: 260,
  },
  fileMeta: { flex: 1, gap: 1 },
  fileName: { fontSize: 13, color: "#1c1f26", fontWeight: "600" },
  fileInfo: { fontSize: 11, color: "#8a8f99" },
  viewerBackdrop: { flex: 1, backgroundColor: "rgba(12, 16, 24, 0.92)" },
  viewerHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  viewerTitle: { flex: 1, color: "#ffffff", fontSize: 14 },
  viewerButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(255,255,255,0.12)",
  },
  viewerBody: { flex: 1, alignItems: "center", justifyContent: "center", padding: 16 },
  viewerImage: { width: "100%", height: "100%" },
  viewerHint: { color: "#c8ccd4", fontSize: 14 },
  docScroll: { alignSelf: "stretch", backgroundColor: "#ffffff", borderRadius: 10 },
  docContent: { padding: 16 },
  docText: {
    fontFamily: "ui-monospace, Menlo, monospace",
    fontSize: 13,
    lineHeight: 19,
    color: "#1c1f26",
  },
})
