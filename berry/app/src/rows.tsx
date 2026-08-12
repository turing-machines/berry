import { Ionicons } from "@expo/vector-icons"
import { createElement, useEffect, useState } from "react"
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, View } from "react-native"

import type { Activity, JsonValue } from "./api"
import type { FeedItem } from "./feed"
import { AttachmentGallery, type GalleryEntry } from "./attachments"
import { readCardsLive } from "./card-spec"
import { CardFaceView } from "./cards"
import { CHIP_ICON, ObjectChip } from "./chip"
import { renderMarkdown } from "./prose"
import { color, font } from "./theme"

/** How a row draws, and nothing else — what a row IS lives in feed.ts. */

/** An assistant's words read as MARKDOWN on the web glass — the same
 * one pipeline the document reader draws through (markdown.ts: raw
 * HTML escapes, links open beside, fences highlight; the shell injects
 * the one stylesheet). A user's words stay the words they typed, and a
 * platform without a DOM keeps plain text. */
const MarkdownBody = ({ text }: { text: string }) =>
  createElement("div", { className: "doc chat", dangerouslySetInnerHTML: { __html: renderMarkdown(text) } })

/** THE DOCUMENT GRAMMAR: the assistant's words ARE the document —
 * flat markdown on the feed's ground, the full column's width, no
 * bubble chrome (a bubble once framed every answer and the feed's
 * weight fell on the wrong side); the user's words are a quiet
 * compact reply on the trailing margin. The gallery rides above the
 * words, an attachments-only message stands as its gallery alone,
 * and the message draws as its ordered parts (§12.1) — a lifted card
 * face stands at its fence's own place IN the prose, never gathered
 * after the words (cards once pooled under the answer whole). */
export const BubbleView = ({
  item,
  isPending,
  attachments,
  onOpenAttachment,
  onCardAct,
}: {
  item: Extract<FeedItem, { kind: "bubble" }>
  isPending?: boolean
  attachments?: readonly GalleryEntry[]
  onOpenAttachment?: (index: number) => void
  onCardAct?: (block: string, event: JsonValue) => void
}) => {
  const gallery = attachments !== undefined && attachments.length > 0
  return (
    <View style={[item.side === "user" ? styles.stackUser : styles.stackAssistant, isPending === true && styles.pending]}>
      {gallery && <AttachmentGallery entries={attachments} onOpen={onOpenAttachment} />}
      {item.parts.map((part, at) =>
        part.kind === "card" ? (
          <CardFaceView key={`${part.face.block}·${at}`} face={part.face} onAct={onCardAct} />
        ) : item.side === "user" ? (
          <View key={`words·${at}`} style={styles.bubbleUser}>
            <Text style={styles.bubbleUserText}>{part.text}</Text>
          </View>
        ) : Platform.OS === "web" ? (
          <MarkdownBody key={`words·${at}`} text={part.text} />
        ) : (
          <Text key={`words·${at}`} style={styles.assistantText}>
            {part.text}
          </Text>
        ),
      )}
    </View>
  )
}

/** THE STEP GROUP: consecutive work steps stand as quiet lines
 * DIRECTLY on the feed's ground — no card, no frame, no dividers (a
 * bounded Settings-style inset once framed every run and the chrome
 * outweighed the words). Each row is one quiet line — status glyph,
 * name, the step's one human line (built by value in feed.ts) — with
 * the full record one tap away in an inset that keeps its own
 * surface, because a code record needs one. A failure shows its code
 * right under its line (§14.10: a problem is never one tap away); the
 * rare export action lives inside the expansion, not on every
 * collapsed row. */
type CardItem = Extract<FeedItem, { kind: "card" }>

const StepGlyph = ({ tone }: { tone: CardItem["tone"] }) => {
  if (tone === "pending") return <ActivityIndicator size={12} color={color.accent} />
  if (tone === "ok") return <Ionicons name="checkmark-circle" size={14} color={color.okDot} />
  if (tone === "bad") return <Ionicons name="alert-circle" size={14} color={color.danger} />
  return <Ionicons name="ellipse-outline" size={11} color={color.grip} />
}

const StepRow = ({ item, onExport }: { item: CardItem; onExport?: (id: string) => void }) => {
  const [expanded, setExpanded] = useState(false)
  const expandable = item.body !== "" && item.body !== item.preview
  const toggle = expandable ? () => setExpanded((now) => !now) : undefined
  const [line, ...tail] = item.preview.split("\n")
  return (
    <View style={styles.stepCell}>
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
    {cards.map((item) => (
      <StepRow key={item.id} item={item} onExport={onExport} />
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

/** The streaming transient reads as the document too — the words
 * settle into the same flat face they streamed in, and card fences
 * lift LIVE (§12.1): a closed fence stands as its card the moment it
 * closes, an open one stays unseen until it does — the user meets the
 * control, never the streaming spec. The live face is inert: the
 * message has no block yet, so no act can name it — the landed face
 * replaces it and answers. */
export const TransientBubble = ({ text }: { text: string }) => (
  <View style={styles.stackAssistant}>
    {readCardsLive(text).map((segment, at) =>
      segment.kind === "card" ? (
        <View key={`card·${at}`} pointerEvents="none">
          <CardFaceView face={{ block: "", spec: segment.spec, answers: {} }} />
        </View>
      ) : Platform.OS === "web" ? (
        <MarkdownBody key={`words·${at}`} text={segment.text} />
      ) : (
        <Text key={`words·${at}`} style={styles.assistantText}>
          {segment.text}
        </Text>
      ),
    )}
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
  stackUser: { maxWidth: "86%", gap: 6, alignSelf: "flex-end", alignItems: "flex-end" },
  stackAssistant: { alignSelf: "stretch", gap: 6 },
  bubbleUser: {
    borderRadius: 16,
    borderBottomRightRadius: 4,
    paddingHorizontal: 14,
    paddingVertical: 10,
    backgroundColor: color.accentGround,
  },
  assistantText: { color: color.ink, fontSize: 15, lineHeight: 21 },
  bubbleUserText: { color: color.accentGroundInk, fontSize: 15, lineHeight: 21 },
  pending: { opacity: 0.6 },
  steps: { alignSelf: "stretch" },
  stepCell: { paddingVertical: 5, gap: 4 },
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
