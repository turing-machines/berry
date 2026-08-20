import { StyleSheet, Text, View } from "react-native"
import type { WireBlock } from "../../../server/wire.ts"
import type { AttachmentEntry } from "./attachments.tsx"
import { Gallery, entriesOf } from "./attachments.tsx"
import type { FeedItem } from "./feed.ts"
import type { Palette } from "./theme.ts"

/** One row of the feed: a bubble (with its attachment gallery), a folded
 * tool card, or a chip. */
export const FeedRow = ({
  item,
  palette,
  blob,
  descriptors,
  onOpen,
}: {
  item: FeedItem
  palette: Palette
  blob: (descriptor: string) => string
  descriptors: ReadonlyMap<string, WireBlock>
  onOpen: (entries: readonly AttachmentEntry[], index: number) => void
}) => {
  if (item.kind === "chip") {
    return (
      <View style={styles.chipRow}>
        <Text style={[styles.chip, { color: palette.dim, borderColor: palette.border }]}>{item.label}</Text>
      </View>
    )
  }
  if (item.kind === "card") {
    const tone = item.tone === "ok" ? palette.ok : item.tone === "bad" ? palette.bad : palette.dim
    const held = item.attachments === undefined ? [] : entriesOf(item.attachments, descriptors, blob)
    return (
      <View style={[styles.card, { backgroundColor: palette.panel, borderColor: palette.border }]}>
        <View style={styles.cardTitleRow}>
          <View style={[styles.dot, { backgroundColor: tone }]} />
          <Text style={[styles.cardTitle, { color: palette.text }]}>{item.title}</Text>
          {item.tone === "pending" ? <Text style={{ color: palette.dim, fontSize: 12 }}>…</Text> : null}
        </View>
        {item.body === "" ? null : (
          <Text style={[styles.cardBody, { color: palette.dim }]} numberOfLines={12}>
            {item.body}
          </Text>
        )}
        {held.length > 0 && (
          <View style={styles.cardGallery}>
            <Gallery entries={held} palette={palette} onOpen={(index) => onOpen(held, index)} />
          </View>
        )}
      </View>
    )
  }
  const user = item.side === "user"
  // ONE bubble carries the whole message, segment by segment IN ORDER —
  // the markdown law: a picture stands exactly where its reference stood
  // in the words; adjacent pictures pack into one grid
  const groups: (Readonly<{ kind: "text"; text: string }> | Readonly<{ kind: "media"; refs: Readonly<{ block: string; name?: string }>[] }>)[] = []
  for (const segment of item.segments) {
    const last = groups[groups.length - 1]
    if (segment.kind === "media" && last !== undefined && last.kind === "media") last.refs.push(segment)
    else if (segment.kind === "media") groups.push({ kind: "media", refs: [segment] })
    else groups.push(segment)
  }
  return (
    <View style={[styles.bubbleRow, user ? styles.right : styles.left]}>
      <View style={[styles.stack, user ? styles.stackRight : styles.stackLeft, item.pending === true && styles.pending]}>
        <View
          style={[
            styles.bubble,
            user
              ? { backgroundColor: palette.accent }
              : { backgroundColor: palette.panel, borderWidth: 1, borderColor: palette.border },
          ]}
        >
          {item.warn === undefined ? null : <Text style={{ color: palette.warn, fontSize: 11 }}>{item.warn}</Text>}
          {groups.length === 0 ? (
            <Text style={{ color: user ? palette.accentText : palette.text, fontSize: 15, lineHeight: 21 }}>·</Text>
          ) : (
            groups.map((group, at) => {
              if (group.kind === "text") {
                return (
                  <Text key={at} style={{ color: user ? palette.accentText : palette.text, fontSize: 15, lineHeight: 21 }}>
                    {group.text}
                  </Text>
                )
              }
              const entries = entriesOf(group.refs, descriptors, blob)
              return <Gallery key={at} entries={entries} palette={palette} onOpen={(index) => onOpen(entries, index)} />
            })
          )}
        </View>
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  bubbleRow: { flexDirection: "row", paddingHorizontal: 14, marginVertical: 3 },
  left: { justifyContent: "flex-start" },
  right: { justifyContent: "flex-end" },
  stack: { gap: 5, maxWidth: 640 },
  stackRight: { alignItems: "flex-end" },
  stackLeft: { alignItems: "flex-start" },
  pending: { opacity: 0.55 },
  bubble: { maxWidth: 640, borderRadius: 14, paddingHorizontal: 13, paddingVertical: 9, gap: 7 },
  card: {
    marginHorizontal: 14,
    marginVertical: 3,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    maxWidth: 640,
  },
  cardTitleRow: { flexDirection: "row", alignItems: "center", gap: 7 },
  cardGallery: { marginTop: 6 },
  cardTitle: { fontWeight: "600", fontSize: 13 },
  cardBody: { fontFamily: "monospace" as never, fontSize: 12, marginTop: 5, lineHeight: 17 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  chipRow: { alignItems: "center", marginVertical: 6 },
  chip: { fontSize: 11, borderWidth: 1, borderRadius: 9, paddingHorizontal: 9, paddingVertical: 2, overflow: "hidden" },
})
