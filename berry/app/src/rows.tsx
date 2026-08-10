import { Ionicons } from "@expo/vector-icons"
import { useEffect, useState } from "react"
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, View } from "react-native"

import type { Activity } from "./api"
import type { FeedItem } from "./feed"

/** How a row draws, and nothing else — what a row IS lives in feed.ts. */
const MONO = Platform.select({ ios: "Menlo", android: "monospace", default: "ui-monospace, Menlo, monospace" })

export const BubbleView = ({ item, isPending }: { item: Extract<FeedItem, { kind: "bubble" }>; isPending?: boolean }) => (
  <View style={[styles.bubble, item.side === "user" ? styles.bubbleUser : styles.bubbleAssistant, isPending === true && styles.pending]}>
    <Text style={item.side === "user" ? styles.bubbleUserText : styles.bubbleText}>{item.text}</Text>
  </View>
)

export const CardView = ({ item, onExport }: { item: Extract<FeedItem, { kind: "card" }>; onExport?: () => void }) => (
  <View style={styles.card}>
    <View style={styles.cardHead}>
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
    </View>
    {item.body !== "" && <Text style={styles.mono}>{item.body}</Text>}
  </View>
)

export const TransientBubble = ({ text }: { text: string }) => (
  <View style={[styles.bubble, styles.bubbleAssistant]}>
    <Text style={styles.bubbleText}>{text}</Text>
  </View>
)

/** §10.7: the label names the machine's actual state — a resting head,
 * a working one and a climbing ladder must never look alike. */
export const activityLabel = (activity: Activity, sending: boolean): string => {
  if (activity.phase === "retrying")
    return `retrying · ${activity.fault?.code ?? "wire fault"} · next try in ${Math.max(1, Math.round((activity.retryDelayMs ?? 0) / 1000))}s`
  if (activity.phase === "reasoning") return `reasoning · ${activity.reasoningVolume}`
  if (activity.phase === "tool") return "running tools"
  if (activity.phase === "generating") return activity.callBytes > 0 ? `writing a call · ${activity.callBytes} bytes` : "generating"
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
  bubble: {
    maxWidth: "86%",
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
  cardHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  cardTitle: { fontFamily: MONO, fontSize: 13, color: "#1c1f26", fontWeight: "600", flexShrink: 1 },
  cardStatus: { fontFamily: MONO, fontSize: 12, color: "#8a8f99" },
  statusOk: { color: "#1d7a4f" },
  statusBad: { color: "#b3382e" },
  statusPending: { color: "#b07d1e" },
  mono: { fontFamily: MONO, fontSize: 12, lineHeight: 17, color: "#5b6270" },
  progress: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 4 },
  progressText: { color: "#8a8f99", fontSize: 12, fontFamily: MONO },
})
