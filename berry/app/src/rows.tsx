import { Ionicons } from "@expo/vector-icons"
import { useEffect, useState } from "react"
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, View } from "react-native"

import type { Activity } from "./api"
import type { FeedItem } from "./feed"
import { AttachmentGallery, type GalleryEntry } from "./attachments"

/** How a row draws, and nothing else — what a row IS lives in feed.ts. */
const MONO = Platform.select({ ios: "Menlo", android: "monospace", default: "ui-monospace, Menlo, monospace" })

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

/** Collapsed, a card is its compact preview — built by value in
 * feed.ts, never a slice through a JSON token; the full record is one
 * tap away, the same toggle mechanic as every expandable row. */
export const CardView = ({ item, onExport }: { item: Extract<FeedItem, { kind: "card" }>; onExport?: () => void }) => {
  const [expanded, setExpanded] = useState(false)
  const expandable = item.body !== item.preview
  const toggle = expandable ? () => setExpanded((now) => !now) : undefined
  return (
    <View style={styles.card}>
      <Pressable style={styles.cardHead} onPress={toggle} accessibilityLabel={expandable ? (expanded ? "collapse" : "expand") : undefined}>
        {expandable && <Ionicons name={expanded ? "chevron-down" : "chevron-forward"} size={12} color="#8a8f99" />}
        <Text style={styles.cardTitle} numberOfLines={1}>
          {item.title}
        </Text>
        {onExport !== undefined && (
          <Pressable accessibilityLabel="Export" onPress={onExport} hitSlop={8}>
            <Ionicons name="share-outline" size={15} color="#8a8f99" />
          </Pressable>
        )}
        <Text
          style={[styles.cardStatus, item.tone === "ok" && styles.statusOk, item.tone === "bad" && styles.statusBad, item.tone === "pending" && styles.statusPending]}
        >
          {item.tone === "pending" ? "…" : item.tone}
        </Text>
      </Pressable>
      {expanded && item.body !== "" && (
        <Pressable onPress={toggle}>
          <Text style={styles.mono}>{item.body}</Text>
        </Pressable>
      )}
      {!expanded && item.preview !== "" && (
        <Pressable onPress={toggle} disabled={!expandable}>
          <Text style={styles.mono} numberOfLines={4}>
            {item.preview}
          </Text>
        </Pressable>
      )}
    </View>
  )
}

/** §13.3: the spawned head's chip — the same toggle mechanic as any
 * expandable row: tap opens the head's own surface in place, tap again
 * closes. The chip only names the head; everything it shows lives in
 * the surface component the tap mounts. */
export const HeadChipView = ({ item, open, onToggle }: { item: Extract<FeedItem, { kind: "head" }>; open: boolean; onToggle: () => void }) => (
  <Pressable accessibilityLabel={`head ${item.head}`} onPress={onToggle} style={[styles.headChip, open && styles.headChipOpen]}>
    <Ionicons name={open ? "chevron-down" : "chevron-forward"} size={13} color="#5b6270" />
    <Ionicons name="git-branch-outline" size={14} color="#1d6ef2" />
    <Text style={styles.headChipName}>{item.head}</Text>
    <Text style={styles.headChipTag}>head</Text>
  </Pressable>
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
 * a working one and a climbing ladder must never look alike. */
export const activityLabel = (activity: Activity, sending: boolean): string => {
  if (activity.phase === "retrying")
    return `retrying · ${activity.fault?.code ?? "wire fault"} · next try in ${Math.max(1, Math.round((activity.retryDelayMs ?? 0) / 1000))}s`
  if (activity.phase === "reasoning") return `reasoning · ~${tok(activity.reasoningTokens)} tok`
  if (activity.phase === "tool")
    return activity.usage === null ? "running tools" : `running tools · ${tok(activity.usage.input)} in · ${tok(activity.usage.output)} out`
  if (activity.phase === "generating") return activity.callTokens > 0 ? `writing a call · ~${tok(activity.callTokens)} tok` : "generating"
  return sending ? "sending" : "working"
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
      <ActivityIndicator size="small" color="#1d6ef2" />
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
  bubbleUser: { alignSelf: "flex-end", backgroundColor: "#1d6ef2", borderBottomRightRadius: 4 },
  bubbleAssistant: {
    alignSelf: "flex-start",
    backgroundColor: "#ffffff",
    borderBottomLeftRadius: 4,
    borderWidth: 1,
    borderColor: "#e3e7ee",
  },
  bubbleText: { color: "#1c1f26", fontSize: 15, lineHeight: 21 },
  bubbleUserText: { color: "#ffffff", fontSize: 15, lineHeight: 21 },
  pending: { opacity: 0.6 },
  card: {
    alignSelf: "stretch",
    backgroundColor: "#eef1f5",
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    gap: 4,
  },
  cardHead: { flexDirection: "row", alignItems: "center", gap: 8 },
  headChip: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: "#eef1f5",
    borderRadius: 999,
    borderWidth: 1,
    borderColor: "#e3e7ee",
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  headChipOpen: { backgroundColor: "#e7eefc", borderColor: "#c9d9f7" },
  headChipName: { fontFamily: MONO, fontSize: 13, color: "#1c1f26", fontWeight: "600" },
  headChipTag: { fontFamily: MONO, fontSize: 11, color: "#8a8f99" },
  cardTitle: { flex: 1, fontFamily: MONO, fontSize: 13, color: "#1c1f26", fontWeight: "600" },
  cardStatus: { fontFamily: MONO, fontSize: 12, color: "#8a8f99" },
  statusOk: { color: "#1d7a4f" },
  statusBad: { color: "#b3382e" },
  statusPending: { color: "#b07d1e" },
  mono: { fontFamily: MONO, fontSize: 12, lineHeight: 17, color: "#5b6270" },
  progress: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 4 },
  progressText: { color: "#8a8f99", fontSize: 12, fontFamily: MONO },
})
