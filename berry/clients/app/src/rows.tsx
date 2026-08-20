import { StyleSheet, Text, View } from "react-native"
import type { WireBlock } from "../../../server/wire.ts"
import type { AttachmentEntry } from "./attachments.tsx"
import { Gallery, entriesOf } from "./attachments.tsx"
import type { FeedItem } from "./feed.ts"
import { color, font } from "./theme.ts"

/** One row of the feed: a bubble (its media IN the flow, the markdown
 * law), a folded tool card, or a chip. The user bubble wears the
 * accent GROUND with its own ink — a deep blue under the light sky, a
 * quiet raised neutral under the dark one (the palette's law, not this
 * file's). */
export const FeedRow = ({
  item,
  blob,
  descriptors,
  onOpen,
}: {
  item: FeedItem
  blob: (descriptor: string) => string
  descriptors: ReadonlyMap<string, WireBlock>
  onOpen: (entries: readonly AttachmentEntry[], index: number) => void
}) => {
  if (item.kind === "chip") {
    return (
      <View style={styles.chipRow}>
        <Text style={styles.chip}>{item.label}</Text>
      </View>
    )
  }
  if (item.kind === "card") {
    const tone = item.tone === "ok" ? color.okDot : item.tone === "bad" ? color.danger : color.inkMuted
    const held = item.attachments === undefined ? [] : entriesOf(item.attachments, descriptors, blob)
    return (
      <View style={styles.card}>
        <View style={styles.cardTitleRow}>
          <View style={[styles.dot, { backgroundColor: tone }]} />
          <Text style={styles.cardTitle}>{item.title}</Text>
          {item.tone === "pending" ? <Text style={styles.cardPending}>…</Text> : null}
        </View>
        {item.body === "" ? null : (
          <Text style={styles.cardBody} numberOfLines={12}>
            {item.body}
          </Text>
        )}
        {held.length > 0 && (
          <View style={styles.cardGallery}>
            <Gallery entries={held} onOpen={(index) => onOpen(held, index)} />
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
  const ink = user ? color.accentGroundInk : color.ink
  return (
    <View style={[styles.bubbleRow, user ? styles.right : styles.left]}>
      <View style={[styles.stack, user ? styles.stackRight : styles.stackLeft, item.pending === true && styles.pending]}>
        <View style={[styles.bubble, user ? styles.bubbleUser : styles.bubbleAssistant]}>
          {item.warn === undefined ? null : <Text style={styles.warn}>{item.warn}</Text>}
          {groups.length === 0 ? (
            <Text style={[styles.words, { color: ink }]}>·</Text>
          ) : (
            groups.map((group, at) => {
              if (group.kind === "text") {
                return (
                  <Text key={at} style={[styles.words, { color: ink }]}>
                    {group.text}
                  </Text>
                )
              }
              const entries = entriesOf(group.refs, descriptors, blob)
              return <Gallery key={at} entries={entries} onOpen={(index) => onOpen(entries, index)} />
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
  bubbleUser: { backgroundColor: color.accentGround },
  bubbleAssistant: { backgroundColor: color.surface, borderWidth: 1, borderColor: color.border },
  words: { fontSize: 15, lineHeight: 21 },
  warn: { color: color.warn, fontSize: 11 },
  card: {
    marginHorizontal: 14,
    marginVertical: 3,
    borderWidth: 1,
    borderColor: color.border,
    backgroundColor: color.panel,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    maxWidth: 640,
  },
  cardTitleRow: { flexDirection: "row", alignItems: "center", gap: 7 },
  cardGallery: { marginTop: 6 },
  cardTitle: { fontWeight: "600", fontSize: 13, color: color.ink },
  cardPending: { color: color.inkMuted, fontSize: 12 },
  cardBody: { fontFamily: font.mono, fontSize: 12, marginTop: 5, lineHeight: 17, color: color.inkSecondary },
  dot: { width: 7, height: 7, borderRadius: 4 },
  chipRow: { alignItems: "center", marginVertical: 6 },
  chip: {
    fontSize: 11,
    color: color.inkMuted,
    borderWidth: 1,
    borderColor: color.border,
    borderRadius: 9,
    paddingHorizontal: 9,
    paddingVertical: 2,
    overflow: "hidden",
  },
})
