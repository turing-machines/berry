import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native"
import type { WireBlock } from "../../../server/wire.ts"
import type { MediaRef } from "./api.ts"
import type { AttachmentEntry } from "./attachments.tsx"
import { Gallery, entriesOf } from "./attachments.tsx"
import type { FeedItem } from "./feed.ts"
import { shortName } from "./feed.ts"
import { color, font } from "./theme.ts"

/** One row of the feed: a bubble (its media IN the flow, the markdown
 * law), a folded tool card, or a chip. The user bubble wears the
 * accent GROUND with its own ink — a deep blue under the light color scheme, a
 * quiet raised neutral under the dark one (the palette's law, not this
 * file's). */
export const FeedRow = ({
  item,
  blob,
  descriptors,
  onOpen,
  onContext,
  onCite,
}: {
  item: FeedItem
  blob: (descriptor: string) => string
  descriptors: ReadonlyMap<string, WireBlock>
  onOpen: (entries: readonly AttachmentEntry[], index: number) => void
  /** open a context's pane — hands the handle chip its tap; without it a
   * handle draws as any chip */
  onContext?: (key: string, label: string) => void
  /** follow a citation — an inline [id] in the document opens the record */
  onCite?: (id: string) => void
}) => {
  if (item.kind === "chip") {
    const enter = item.enter
    const open = enter !== undefined && onContext !== undefined ? () => onContext(enter.key, enter.target) : undefined
    return (
      <View style={styles.chipRow}>
        <Pressable
          style={styles.chip}
          disabled={open === undefined}
          onPress={open}
          {...(enter === undefined ? {} : { accessibilityLabel: `open the ${enter.target} context` })}
        >
          {item.busy === true ? <ActivityIndicator size={10} color={color.inkMuted} style={styles.chipSpinner} /> : null}
          <Text style={styles.chipText}>{item.label}</Text>
        </Pressable>
      </View>
    )
  }
  if (item.kind === "divider") {
    return (
      <View style={styles.dividerRow}>
        <Text style={styles.divider}>· · ·</Text>
      </View>
    )
  }
  if (item.kind === "card") {
    const tone = item.tone === "ok" ? color.okDot : item.tone === "bad" ? color.danger : color.inkMuted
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
      </View>
    )
  }
  // THE DOCUMENT GRAMMAR, the legacy's: the assistant's words ARE the
  // document — flat on the feed's ground, the full column's width, no
  // bubble chrome (a bubble once framed every answer and the feed's
  // weight fell on the wrong side); the user's words are a quiet
  // compact reply on the trailing margin, the gallery riding ABOVE the
  // words and an attachments-only message standing as its gallery
  // alone. The assistant's media keeps its PLACE in the flow — the
  // markdown law: a picture stands where its reference stood.
  if (item.side === "user") {
    const media = item.segments.filter((held): held is Extract<(typeof item.segments)[number], { kind: "media" }> => held.kind === "media")
    const words = item.segments.filter((held): held is Extract<(typeof item.segments)[number], { kind: "text" }> => held.kind === "text")
    const entries = entriesOf(media, descriptors, blob)
    // the captions, the messenger's grammar: who spoke (a machine's name)
    // ABOVE the bubble, when it was spoken BELOW it — the message's own timestamp,
    // the sender's wall clock as HH:MM of its RFC 3339
    const when = item.at?.slice(11, 16)
    return (
      <View style={[styles.stackUser, item.pending === true && styles.pending]}>
        {item.from !== undefined && (
          <Text style={styles.fromCaption} numberOfLines={1}>
            {shortName(item.from)}
          </Text>
        )}
        {entries.length > 0 && <Gallery entries={entries} onOpen={(index) => onOpen(entries, index)} />}
        {words.map((part, at) => (
          <View key={at} style={styles.bubbleUser}>
            <Text style={styles.bubbleUserText}>{part.text}</Text>
          </View>
        ))}
        {entries.length === 0 && words.length === 0 && (
          <View style={styles.bubbleUser}>
            <Text style={styles.bubbleUserText}>·</Text>
          </View>
        )}
        {when !== undefined && (
          <Text style={styles.timeCaption} accessibilityLabel={item.at}>
            {when}
          </Text>
        )}
      </View>
    )
  }
  // the FLOW group joins words and citations into one Text, so an inline
  // [id] stays exactly where the sentence put it — the markdown law's
  // sibling: a citation stands where its reference stood
  const groups: (Readonly<{ kind: "flow"; parts: (Readonly<{ kind: "text"; text: string }> | Readonly<{ kind: "cite"; id: string }>)[] }> | Readonly<{ kind: "media"; refs: MediaRef[] }>)[] = []
  for (const segment of item.segments) {
    const last = groups[groups.length - 1]
    if (segment.kind === "media") {
      if (last !== undefined && last.kind === "media") last.refs.push(segment)
      else groups.push({ kind: "media", refs: [segment] })
    } else if (last !== undefined && last.kind === "flow") last.parts.push(segment)
    else groups.push({ kind: "flow", parts: [segment] })
  }
  return (
    <View style={[styles.stackAssistant, item.pending === true && styles.pending]}>
      {item.warn === undefined ? null : <Text style={styles.warn}>{item.warn}</Text>}
      {groups.map((group, at) => {
        if (group.kind === "flow") {
          return (
            <Text key={at} style={styles.assistantText}>
              {group.parts.map((part, inner) =>
                part.kind === "text" ? (
                  part.text
                ) : (
                  <Text
                    key={inner}
                    style={styles.cite}
                    {...(onCite === undefined ? {} : { onPress: () => onCite(part.id), accessibilityRole: "link" as const })}
                  >
                    [{part.id.slice(0, 12)}]
                  </Text>
                ),
              )}
            </Text>
          )
        }
        const entries = entriesOf(group.refs, descriptors, blob)
        return <Gallery key={at} entries={entries} onOpen={(index) => onOpen(entries, index)} />
      })}
    </View>
  )
}

const styles = StyleSheet.create({
  // the legacy's stacks, measure for measure
  stackUser: { maxWidth: "86%", gap: 6, alignSelf: "flex-end", alignItems: "flex-end" },
  fromCaption: { fontFamily: font.mono, fontSize: 11, color: color.inkMuted, marginRight: 4 },
  timeCaption: { fontSize: 10, color: color.inkMuted, marginRight: 6, marginTop: -2 },
  dividerRow: { alignItems: "center", marginVertical: 4 },
  divider: { fontSize: 14, letterSpacing: 2, color: color.inkMuted },
  stackAssistant: { alignSelf: "stretch", gap: 6 },
  pending: { opacity: 0.6 },
  bubbleUser: {
    borderRadius: 16,
    borderBottomRightRadius: 4,
    paddingHorizontal: 14,
    paddingVertical: 10,
    backgroundColor: color.accentGround,
  },
  bubbleUserText: { color: color.accentGroundInk, fontSize: 15, lineHeight: 21 },
  assistantText: { color: color.ink, fontSize: 15, lineHeight: 21 },
  cite: { color: color.accent, fontFamily: font.mono, fontSize: 13 },
  warn: { color: color.warn, fontSize: 11 },
  card: {
    borderWidth: 1,
    borderColor: color.border,
    backgroundColor: color.panel,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    maxWidth: 640,
    alignSelf: "flex-start",
  },
  cardTitleRow: { flexDirection: "row", alignItems: "center", gap: 7 },
  cardTitle: { fontWeight: "600", fontSize: 13, color: color.ink },
  cardPending: { color: color.inkMuted, fontSize: 12 },
  cardBody: { fontFamily: font.mono, fontSize: 12, marginTop: 5, lineHeight: 17, color: color.inkSecondary },
  dot: { width: 7, height: 7, borderRadius: 4 },
  chipRow: { alignItems: "center", marginVertical: 2 },
  chipSpinner: { marginRight: 6 },
  chipText: { fontSize: 11, color: color.inkMuted },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    borderWidth: 1,
    borderColor: color.border,
    borderRadius: 9,
    paddingHorizontal: 9,
    paddingVertical: 2,
    overflow: "hidden",
  },
})
