import { Pressable, StyleSheet, Text, View } from "react-native"
import type { AttachmentEntry } from "./attachments.tsx"
import { MediaSurface, sizeLabel } from "./attachments.tsx"
import type { Palette } from "./theme.ts"

/**
 * THE AUX DOCK: one general pane beside the chat, host to whatever the
 * session pins there — media today; future tenants add a kind, never a
 * second pane. On wide glass an attachment opens HERE instead of the
 * lightbox, and the dock then belongs to the user: content replaces on
 * the next open, the ✕ gives the room back to the chat. The dock draws
 * on the theme (the lightbox keeps its dark glass); both render every
 * file through the one media surface.
 */
export type DockContent = Readonly<{ kind: "media"; entries: readonly AttachmentEntry[]; index: number }>

export const Dock = ({
  content,
  palette,
  onClose,
  onIndex,
}: {
  content: DockContent
  palette: Palette
  onClose: () => void
  onIndex: (index: number) => void
}) => {
  const entry = content.entries[content.index]
  if (entry === undefined) return null
  return (
    <View style={[styles.pane, { backgroundColor: palette.bg, borderColor: palette.border }]}>
      <View style={[styles.header, { borderColor: palette.border }]}>
        <View style={styles.titleBlock}>
          <Text style={[styles.title, { color: palette.text }]} numberOfLines={1}>
            {entry.name}
          </Text>
          <Text style={[styles.meta, { color: palette.dim }]} numberOfLines={1}>
            {`${entry.mediaType}${entry.size === undefined ? "" : ` · ${sizeLabel(entry.size)}`}`}
          </Text>
        </View>
        <Pressable accessibilityLabel="Close dock" style={styles.action} onPress={onClose} hitSlop={6}>
          <Text style={[styles.actionGlyph, { color: palette.dim }]}>✕</Text>
        </Pressable>
      </View>
      <View style={styles.body} pointerEvents="box-none">
        <MediaSurface entry={entry} palette={palette} tone="panel" />
      </View>
      {content.entries.length > 1 && (
        <View style={styles.footer}>
          <Pressable
            accessibilityLabel="Previous attachment"
            style={[styles.action, content.index === 0 && styles.disabled]}
            disabled={content.index === 0}
            onPress={() => onIndex(content.index - 1)}
            hitSlop={6}
          >
            <Text style={[styles.actionGlyph, { color: palette.dim }]}>‹</Text>
          </Pressable>
          <Text style={[styles.count, { color: palette.dim }]}>{`${content.index + 1} / ${content.entries.length}`}</Text>
          <Pressable
            accessibilityLabel="Next attachment"
            style={[styles.action, content.index === content.entries.length - 1 && styles.disabled]}
            disabled={content.index === content.entries.length - 1}
            onPress={() => onIndex(content.index + 1)}
            hitSlop={6}
          >
            <Text style={[styles.actionGlyph, { color: palette.dim }]}>›</Text>
          </Pressable>
        </View>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  pane: { flex: 1, borderLeftWidth: 1 },
  header: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 14, paddingVertical: 10, borderBottomWidth: 1 },
  titleBlock: { flex: 1, gap: 1 },
  title: { fontSize: 14, fontWeight: "600" },
  meta: { fontSize: 11 },
  action: { padding: 6, borderRadius: 8 },
  actionGlyph: { fontSize: 16, lineHeight: 18 },
  // bounded like the viewer's body: the media's maxHeight needs a real
  // ceiling or a portrait video renders past the pane
  body: { flex: 1, minHeight: 0, alignItems: "center", justifyContent: "center", paddingHorizontal: 10 },
  footer: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 16, paddingVertical: 8 },
  count: { fontSize: 12, fontVariant: ["tabular-nums"] },
  disabled: { opacity: 0.3 },
})
