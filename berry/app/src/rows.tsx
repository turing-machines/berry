import { Ionicons } from "@expo/vector-icons"
import { useEffect, useState } from "react"
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native"

import type { Activity } from "./api"
import type { FeedItem } from "./feed"
import { AttachmentGallery, type GalleryEntry } from "./attachments"
import { CHIP_ICON, ObjectChip } from "./chip"
import { color, font } from "./theme"

/** How a row draws, and nothing else — what a row IS lives in feed.ts. */

/** One bubble for every role and the pending echo: the gallery rides
 * above the text, and an attachments-only message stands as its gallery
 * alone — no empty bubble chrome around it. */
export const BubbleView = ({
  item,
  isPending,
  attachments,
  onOpenAttachment,
}: {
  item: Extract<FeedItem, { kind: "bubble" }>
  isPending?: boolean
  attachments?: readonly GalleryEntry[]
  onOpenAttachment?: (index: number) => void
}) => {
  const gallery = attachments !== undefined && attachments.length > 0
  return (
    <View style={[styles.stack, item.side === "user" ? styles.stackUser : styles.stackAssistant, isPending === true && styles.pending]}>
      {gallery && <AttachmentGallery entries={attachments} onOpen={onOpenAttachment} />}
      {item.text !== "" && (
        <View style={[styles.bubble, item.side === "user" ? styles.bubbleUser : styles.bubbleAssistant]}>
          <Text style={item.side === "user" ? styles.bubbleUserText : styles.bubbleText}>{item.text}</Text>
        </View>
      )}
    </View>
  )
}

/** THE STEP GROUP: consecutive work steps stand as ONE bounded object
 * — a grouped inset list (the Settings grammar), hairline-divided,
 * whose frame gives every row the same right edge, so nothing floats
 * across the column. Each row is one quiet line — status glyph, name,
 * the step's one human line (built by value in feed.ts) — with the
 * disclosure chevron at the group's edge and the full record one tap
 * away in an inset. A failure shows its code right under its line
 * (§14.10: a problem is never one tap away); the rare export action
 * lives inside the expansion, not on every collapsed row. */
type CardItem = Extract<FeedItem, { kind: "card" }>

const StepGlyph = ({ tone }: { tone: CardItem["tone"] }) => {
  if (tone === "pending") return <ActivityIndicator size={12} color={color.accent} />
  if (tone === "ok") return <Ionicons name="checkmark-circle" size={14} color={color.okDot} />
  if (tone === "bad") return <Ionicons name="alert-circle" size={14} color={color.danger} />
  return <Ionicons name="ellipse-outline" size={11} color={color.grip} />
}

const StepRow = ({ item, last, onExport }: { item: CardItem; last: boolean; onExport?: (id: string) => void }) => {
  const [expanded, setExpanded] = useState(false)
  const expandable = item.body !== "" && item.body !== item.preview
  const toggle = expandable ? () => setExpanded((now) => !now) : undefined
  const [line, ...tail] = item.preview.split("\n")
  return (
    <View style={[styles.stepCell, !last && styles.stepDivided]}>
      <Pressable style={styles.stepHead} onPress={toggle} accessibilityLabel={expandable ? (expanded ? "collapse" : "expand") : undefined}>
        <StepGlyph tone={item.tone} />
        <Text style={styles.stepTitle} numberOfLines={1}>
          {item.title}
        </Text>
        <Text style={styles.stepLine} numberOfLines={1}>
          {line}
        </Text>
        {expandable && <Ionicons name={expanded ? "chevron-down" : "chevron-forward"} size={12} color={color.grip} />}
      </Pressable>
      {tail.length > 0 && !expanded && (
        <Pressable onPress={toggle} disabled={!expandable}>
          <Text style={[styles.stepNote, item.tone === "bad" && styles.stepNoteBad]} numberOfLines={3}>
            {tail.join("\n")}
          </Text>
        </Pressable>
      )}
      {expanded && (
        <View style={styles.stepBody}>
          <Pressable onPress={toggle}>
            <Text style={styles.mono}>{item.body}</Text>
          </Pressable>
          {onExport !== undefined && (
            <Pressable accessibilityLabel={`Export ${item.title}`} style={styles.stepExport} onPress={() => onExport(item.id)} hitSlop={6}>
              <Ionicons name="share-outline" size={13} color={color.accent} />
              <Text style={styles.stepExportText}>Export</Text>
            </Pressable>
          )}
        </View>
      )}
    </View>
  )
}

export const StepGroup = ({ cards, onExport }: { cards: readonly CardItem[]; onExport?: (id: string) => void }) => (
  <View style={styles.steps}>
    {cards.map((item, at) => (
      <StepRow key={item.id} item={item} last={at === cards.length - 1} onExport={onExport} />
    ))}
  </View>
)

/** §13.3: the spawned head's chip — the one object chip, head-tinted:
 * tap opens the head's own surface beside, tap again closes. The chip
 * only names the head; everything it shows lives in the surface the
 * tap mounts. */
export const HeadChipView = ({ item, open, onToggle }: { item: Extract<FeedItem, { kind: "head" }>; open: boolean; onToggle: () => void }) => (
  <ObjectChip
    icon={CHIP_ICON.head}
    name={item.head}
    meta="head"
    tint={open ? "accent" : "plain"}
    disclosure={open ? "open" : "closed"}
    onPress={onToggle}
    accessibilityLabel={`head ${item.head}`}
  />
)

export const TransientBubble = ({ text }: { text: string }) => (
  <View style={[styles.stack, styles.stackAssistant]}>
    <View style={[styles.bubble, styles.bubbleAssistant]}>
      <Text style={styles.bubbleText}>{text}</Text>
    </View>
  </View>
)

/** §10.10: progress speaks tokens — the live tick is the stream-side
 * estimate and wears the `~`; the in/out pair is the provider's word. */
const tok = (n: number): string => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : `${n}`)

/** §10.7: the label names the machine's actual state — a resting head,
 * a working one and a climbing ladder must never look alike. The
 * register's phases speak first; a head not yet busy still states why
 * work is coming: a send in flight, input waiting in the queue. */
export const activityLabel = (activity: Activity, sending: boolean, queued = 0): string => {
  if (activity.busy) {
    if (activity.phase === "retrying")
      return `retrying · ${activity.fault?.code ?? "wire fault"} · next try in ${Math.max(1, Math.round((activity.retryDelayMs ?? 0) / 1000))}s`
    if (activity.phase === "reasoning") return `reasoning · ~${tok(activity.reasoningTokens)} tok`
    if (activity.phase === "tool")
      return activity.usage === null ? "running tools" : `running tools · ${tok(activity.usage.input)} in · ${tok(activity.usage.output)} out`
    if (activity.phase === "generating") return activity.callTokens > 0 ? `writing a call · ~${tok(activity.callTokens)} tok` : "generating"
    return "working"
  }
  if (sending) return "sending"
  if (queued > 0) return `queued · ${queued}`
  return "working"
}

/** The line counts its own visible age: a quick pass shows no clock, a
 * long silent one states how long the user has been waiting. */
export const ProgressLine = ({ label }: { label: string }) => {
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    const started = Date.now()
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 1000)
    return () => clearInterval(timer)
  }, [])
  return (
    <View style={styles.progress}>
      <ActivityIndicator size="small" color={color.accent} />
      <Text style={styles.progressText}>{seconds >= 5 ? `${label} · ${seconds}s` : label}</Text>
    </View>
  )
}

const styles = StyleSheet.create({
  stack: { maxWidth: "86%", gap: 6 },
  stackUser: { alignSelf: "flex-end", alignItems: "flex-end" },
  stackAssistant: { alignSelf: "flex-start", alignItems: "flex-start" },
  bubble: {
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  bubbleUser: { alignSelf: "flex-end", backgroundColor: color.accentGround, borderBottomRightRadius: 4 },
  bubbleAssistant: {
    alignSelf: "flex-start",
    backgroundColor: color.surface,
    borderBottomLeftRadius: 4,
    borderWidth: 1,
    borderColor: color.border,
  },
  bubbleText: { color: color.ink, fontSize: 15, lineHeight: 21 },
  bubbleUserText: { color: color.surface, fontSize: 15, lineHeight: 21 },
  pending: { opacity: 0.6 },
  steps: {
    alignSelf: "stretch",
    backgroundColor: color.surface,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: color.border,
    overflow: "hidden",
  },
  stepCell: { paddingHorizontal: 12, paddingVertical: 7, gap: 4 },
  stepDivided: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: color.border },
  stepHead: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 22 },
  stepTitle: { fontFamily: font.mono, fontSize: 12, color: color.inkSecondary, fontWeight: "600" },
  stepLine: { flex: 1, fontFamily: font.mono, fontSize: 12, color: color.inkMuted },
  stepNote: { fontFamily: font.mono, fontSize: 11, lineHeight: 15, color: color.inkMuted, paddingLeft: 22 },
  stepNoteBad: { color: color.dangerDeep },
  stepBody: {
    alignSelf: "stretch",
    backgroundColor: color.fill,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    marginLeft: 22,
    gap: 6,
  },
  stepExport: { flexDirection: "row", alignItems: "center", gap: 5, alignSelf: "flex-start", paddingVertical: 2 },
  stepExportText: { color: color.accent, fontSize: 12, fontWeight: "600" },
  mono: { fontFamily: font.mono, fontSize: 12, lineHeight: 17, color: color.inkSecondary },
  progress: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 4 },
  progressText: { color: color.inkMuted, fontSize: 12, fontFamily: font.mono },
})
