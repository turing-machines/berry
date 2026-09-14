import { Ionicons } from "@expo/vector-icons"
import { useEffect, useMemo, useState } from "react"
import { Linking, Pressable, Text, View } from "react-native"
import type { WireLinkPreview } from "../../../server/wire.ts"
import { ImageView } from "./image-view"
import { previewLinks } from "./markdown.ts"
import { color, themedStyles } from "./theme"
import type { PreviewLoader } from "./preview-cache.ts"

function LinkCard({ url, load }: { url: string; load: PreviewLoader }) {
  const [preview, setPreview] = useState<WireLinkPreview | null>(() => load.peek(url))
  const [imageFailed, setImageFailed] = useState(false)
  useEffect(() => {
    let alive = true
    void load.ready.then(async () => {
      if (!alive) return
      const cached = load.peek(url)
      if (cached) setPreview(cached)
      const value = await load.read(url)
      if (alive) setPreview(value)
    }).catch(() => {})
    return () => { alive = false }
  }, [url, load])
  useEffect(() => { setImageFailed(false) }, [preview?.image])
  const site = new URL(url).hostname
  return <Pressable accessibilityRole="link" accessibilityLabel={`Open ${preview?.title ?? site}`} onPress={() => { void Linking.openURL(url).catch(() => {}) }} style={styles.card}>
    {preview?.image && !imageFailed && <ImageView source={{ uri: preview.image }} resizeMode="cover" onError={() => setImageFailed(true)} accessibilityLabel="Link preview image" style={styles.image} />}
    <View style={styles.body}>
      <View style={styles.siteRow}><Ionicons name="link-outline" size={13} color={color.inkMuted} /><Text numberOfLines={1} style={styles.site}>{site}</Text></View>
      <Text numberOfLines={2} style={styles.title}>{preview?.title ?? url}</Text>
      {!!preview?.description && <Text numberOfLines={3} style={styles.description}>{preview.description}</Text>}
    </View>
  </Pressable>
}

export function LinkPreviews({ text, load }: { text: string; load: PreviewLoader }) {
  const links = useMemo(() => previewLinks(text), [text])
  return links.length ? <View style={styles.cards}>{links.map(url => <LinkCard key={url} url={url} load={load} />)}</View> : null
}

const styles = themedStyles(() => ({
  cards: { gap: 8, alignSelf: "stretch", marginTop: 8 },
  card: { width: 360, maxWidth: "100%", borderRadius: 12, borderWidth: 1, borderColor: color.border, backgroundColor: color.fill, overflow: "hidden" },
  image: { width: "100%", height: 160 },
  body: { padding: 12, gap: 5 },
  siteRow: { flexDirection: "row", alignItems: "center", gap: 5 },
  site: { color: color.inkMuted, fontSize: 11 },
  title: { color: color.ink, fontSize: 14, fontWeight: "600" },
  description: { color: color.inkSecondary, fontSize: 12, lineHeight: 17 },
}))
