import { Ionicons } from "@expo/vector-icons"
import { ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native"

import type { HeadEntry } from "./api"
import type { Activity, Transient } from "./use-berry"
import { type AttachmentRef, type Bubble, type Card, type Files, type Screen } from "./feed"
import { AttachmentGrid } from "./attachments"
import { SpecCard } from "./spec-view"
import { writesNothing, type SpecAction } from "./spec.ts"
import { readMessage } from "./message-view.ts"
import { sayRuns } from "./say-chips.ts"
import { serverUrl } from "./server-url.ts"

/**
 * THE FEED'S ROWS: one component per feed item kind, plus the transient
 * and the progress line. Pure view — every law they render (what a row IS,
 * where it stands, what state it shows) is decided in feed.ts and only
 * drawn here.
 */

/** Words and nothing else: attachments stand as their own FilesView row.
 * Inside the model's words an inline offer (`[label](say: …)`) draws as a
 * pressable chip; pressing it says its target as the user's next message.
 * The user's own bubbles stay plain text — the mark is the model's. */
export const BubbleView = ({
  item,
  isPending,
  onSay,
}: {
  item: Bubble
  isPending: boolean
  onSay: (text: string) => void
}) => (
  <View
    style={[styles.bubble, item.role === "user" ? styles.bubbleUser : styles.bubbleAssistant, isPending && styles.bubblePending]}
  >
    {item.text !== "" &&
      (item.role === "user" ? (
        <Text selectable style={styles.bubbleUserText}>
          {item.text}
        </Text>
      ) : (
        <Text selectable style={styles.bubbleText}>
          {sayRuns(item.text).map((run, index) =>
            run.kind === "text" ? (
              <Text key={index}>{run.text}</Text>
            ) : (
              <Text key={index} style={styles.sayChip} onPress={() => onSay(run.say)}>
                {run.label}
              </Text>
            ),
          )}
        </Text>
      ))}
    {item.extras.map((extra, index) => (
      <Text selectable key={index} style={[styles.mono, item.role === "user" && styles.monoOnAccent]}>
        {extra}
      </Text>
    ))}
  </View>
)

/** Every attachment row — a user's files, an agent's artifacts — is the
 * same bare tile row: no bubble around it, reading from its author's side. */
export const FilesView = ({ item, onOpen }: { item: Files; onOpen: (attachment: AttachmentRef) => void }) => (
  <View style={[styles.filesRow, item.role === "user" && styles.filesRowUser]}>
    <AttachmentGrid items={item.items} serverUrl={serverUrl} onOpen={onOpen} />
  </View>
)

/**
 * THE TASKBAR: every Head this machine holds, and the one standing in
 * front. A machine is not one conversation — calls fork Heads, daemons
 * live on their own, each with its own trajectory and its own face. Live
 * Heads come first, because what is running is what a reader looks for.
 * Nothing here is state: the row is what the machine reported.
 */
export const Taskbar = ({
  heads,
  shown,
  onOpen,
}: {
  heads: readonly HeadEntry[]
  shown: string | undefined
  onOpen: (name: string) => void
}) => {
  if (heads.length < 2) return null
  const ordered = [...heads].sort((a, b) => {
    const busy = Number(b.activity.busy) - Number(a.activity.busy)
    return busy !== 0 ? busy : a.name.localeCompare(b.name)
  })
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.taskbar} contentContainerStyle={styles.taskbarInner}>
      {ordered.map((head) => {
        const open = head.name === shown
        return (
          <Pressable
            key={head.name}
            onPress={() => onOpen(head.name)}
            style={[styles.task, open && styles.taskOpen]}
            accessibilityLabel={`Show the head ${head.name}`}
          >
            <View style={[styles.taskDot, head.activity.busy && styles.taskDotBusy, head.status !== "open" && styles.taskDotClosed]} />
            <Text style={[styles.taskName, open && styles.taskNameOpen]} numberOfLines={1}>
              {head.name}
            </Text>
            {head.face !== undefined && <Ionicons name="globe-outline" size={13} color="#5b6270" />}
            {head.queued > 0 && <Text style={styles.taskQueued}>{head.queued}</Text>}
          </Pressable>
        )
      })}
    </ScrollView>
  )
}

/**
 * A screen in the feed: one component, two faces. A page keeps a chip that
 * toggles the pane; a spec IS the card, drawn in place. Placement follows
 * the payload — never a second code path.
 */
export const ScreenView = ({
  item,
  isOpen,
  onToggle,
  onAct,
}: {
  item: Screen
  isOpen: boolean
  onToggle: (attachment: AttachmentRef) => void
  onAct: (block: string, action: SpecAction) => void
}) => {
  if (item.view.kind === "spec") {
    const standing = item.view.data
    const card = (
      <SpecCard
        spec={item.view.spec}
        data={standing}
        onAct={(action) =>
          // An act that leaves the data exactly as it was says so: the
          // model decides whether a repeat means anything.
          onAct(item.block, writesNothing(standing, action.data) ? { ...action, unchanged: true } : action)
        }
      />
    )
    // A replaced revision is history: it shows what stood there and takes
    // no acts — a press would write into the state its successor owns.
    if (item.superseded !== true) return card
    return (
      <View style={styles.superseded} pointerEvents="none">
        {card}
        <Text style={styles.supersededNote}>replaced below</Text>
      </View>
    )
  }
  const page = item.view.item
  // A replaced revision stays openable — history is addressable — but it
  // says what it is, so nobody debugs a version its author already fixed.
  const replaced = item.superseded === true
  return (
    <Pressable
      style={[styles.screenChip, isOpen && styles.screenChipOpen, replaced && styles.screenChipReplaced]}
      onPress={() => onToggle(page)}
      accessibilityLabel={`${isOpen ? "Close" : "Open"} the screen ${page.label}`}
    >
      <Ionicons name="globe-outline" size={18} color={replaced ? "#8a8f99" : "#1d6ef2"} />
      <View style={styles.screenChipMeta}>
        <Text style={styles.screenChipTitle} numberOfLines={1}>
          Screen
        </Text>
        <Text style={styles.screenChipSub} numberOfLines={1}>
          {replaced ? "replaced by a newer version" : isOpen ? "shown in the pane · tap to close" : "tap to open"}
        </Text>
      </View>
      <Ionicons name={isOpen ? "close" : "chevron-forward"} size={16} color="#5b6270" />
    </Pressable>
  )
}

export const CardView = ({ item }: { item: Card }) => (
  <View style={styles.card}>
    <View style={styles.cardHeader}>
      <Text style={styles.cardTitle}>{item.title}</Text>
      {item.status !== undefined && (
        <Text
          style={[
            styles.cardStatus,
            item.tone === "ok" && styles.statusOk,
            item.tone === "pending" && styles.statusPending,
            item.tone === "bad" && styles.statusBad,
          ]}
        >
          {item.status}
        </Text>
      )}
    </View>
    {item.body !== undefined && item.body !== "" && (
      <Text selectable style={styles.mono}>
        {item.body}
      </Text>
    )}
  </View>
)

/**
 * The pass in flight. The SAME reading the settled feed uses, so the
 * message keeps its layout when the block lands: words, interface, words —
 * in order. An interface being written is announced, never streamed as
 * source: its JSON would scroll past and then snap away when the card
 * takes its place.
 */
export const TransientBubble = ({ transient }: { transient: Transient }) => {
  const { segments, building } = readMessage(transient.text)
  if (segments.length === 0 && !building) return null
  const last = segments.length - 1
  const cursor = (text: string, live: boolean): string => (live && transient.streaming ? `${text}▌` : text)
  return (
    <>
      {segments.map((segment, index) => {
        const key = `${String(index)}:${segment.kind}`
        if (segment.kind === "text") {
          return (
            <View key={key} style={[styles.bubble, styles.bubbleAssistant]}>
              <Text selectable style={styles.bubbleText}>
                {cursor(segment.text, index === last && !building)}
              </Text>
            </View>
          )
        }
        if (segment.kind === "card") {
          // The interface is written; the block it will live on is not
          // committed yet, so a press has nothing to name. It shows now and
          // takes acts the moment the message lands.
          return (
            <View key={key} style={styles.preview} pointerEvents="none">
              <SpecCard spec={segment.spec} data={segment.spec.data} onAct={() => {}} />
              <Text style={styles.previewNote}>preview · live when the message lands</Text>
            </View>
          )
        }
        if (segment.kind === "page") {
          // A page is bytes: it settles as a blob and opens in the pane the
          // moment the message lands. Until then it stands as its own row
          // here, so nothing moves when it does.
          return (
            <View key={key} style={[styles.screenChip, styles.screenChipPending]} pointerEvents="none">
              <Ionicons name="globe-outline" size={18} color="#8a8f99" />
              <View style={styles.screenChipMeta}>
                <Text style={styles.screenChipTitle} numberOfLines={1}>
                  Screen
                </Text>
                <Text style={styles.screenChipSub} numberOfLines={1}>
                  opens when the message lands
                </Text>
              </View>
            </View>
          )
        }
        if (segment.kind === "unreadable") {
          // The source of a broken interface is machinery: it never stands
          // in the chat as words. The author is told by the machine.
          return (
            <View key={key} style={[styles.bubble, styles.bubbleAssistant, styles.building]}>
              <Ionicons name="alert-circle-outline" size={16} color="#8a8f99" />
              <Text style={styles.buildingText}>an interface could not be read</Text>
            </View>
          )
        }
        // A pin names a screen that already stands in the feed.
        return null
      })}
      {building && (
        <View style={[styles.bubble, styles.bubbleAssistant, styles.building]}>
          <ActivityIndicator size="small" color="#8a8f99" />
          <Text style={styles.buildingText}>building an interface…</Text>
        </View>
      )}
    </>
  )
}

/** Reasoning so far, in the units it actually arrives in: characters. No
 * token count is invented — the provider sends none while it streams. */
const sizeOf = (characters: number): string =>
  characters < 1000 ? `${String(characters)} chars` : `${(characters / 1000).toFixed(1)}k chars`

export const activityLabel = (activity: Activity, sending: boolean, queued: number): string => {
  if (activity.phase === "tool") return `${activity.tool ?? "tool"} · running…`
  // Aliveness is a number that moves. A spinner alone reads the same for a
  // model deep in thought and a connection that died mid-thought.
  if (activity.phase === "thinking") {
    const thought = activity.thought ?? 0
    return thought > 0 ? `thinking… ${sizeOf(thought)}` : "thinking…"
  }
  if (activity.phase === "generating") {
    // Words stream into the bubble where they can be seen; a call's bytes
    // stream nowhere, so the number is the only sign of life.
    const produced = activity.produced ?? 0
    return produced > 0 ? `generating… ${sizeOf(produced)}` : "generating…"
  }
  if (sending) return "sending…"
  if (queued > 0) return "queued…"
  return "working…"
}

/** The step's status: it stands bare on the feed's ground where the next
 * information lands, riding down as records arrive. Not a message — the
 * machine's activity is not something anyone said. */
export const ProgressLine = ({ label }: { label: string }) => (
  <View style={styles.progress}>
    <ActivityIndicator size="small" color="#8a8f99" />
    <Text style={styles.progressText} numberOfLines={1}>
      {label}
    </Text>
  </View>
)

const MONO = Platform.select({ ios: "Menlo", android: "monospace", default: "ui-monospace, Menlo, monospace" })

const styles = StyleSheet.create({
  bubble: {
    maxWidth: "85%",
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: 10,
    gap: 6,
    boxShadow: "0 1px 2px rgba(16, 24, 40, 0.05)",
  },
  bubbleUser: { alignSelf: "flex-end", backgroundColor: "#1d6ef2", borderBottomRightRadius: 4 },
  bubbleAssistant: {
    alignSelf: "flex-start",
    backgroundColor: "#ffffff",
    borderWidth: 1,
    borderColor: "#e3e7ee",
    borderBottomLeftRadius: 4,
  },
  bubblePending: { opacity: 0.7 },
  /** Attachment chips wear no bubble: bare tiles at the row's own place. */
  filesRow: { maxWidth: "85%", alignSelf: "flex-start" },
  filesRowUser: { alignSelf: "flex-end" },
  bubbleText: { color: "#1c1f26", fontSize: 15, lineHeight: 21 },
  /** An inline offer: a chip in the flow of the words, pressed where read. */
  sayChip: { color: "#1d6ef2", backgroundColor: "#eaf1ff", borderRadius: 6, fontWeight: "600" },
  bubbleUserText: { color: "#ffffff", fontSize: 15, lineHeight: 21 },
  mono: { fontFamily: MONO, fontSize: 12, lineHeight: 17, color: "#5b6270" },
  monoOnAccent: { color: "#d7e5ff" },
  taskbar: { flexGrow: 0, backgroundColor: "#f7f8fa", borderBottomWidth: 1, borderBottomColor: "#e3e7ee" },
  taskbarInner: { flexDirection: "row", gap: 6, paddingHorizontal: 12, paddingVertical: 6, alignItems: "center" },
  task: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: "#e3e7ee",
    backgroundColor: "#ffffff",
    maxWidth: 220,
  },
  taskOpen: { borderColor: "#1d6ef2", backgroundColor: "#eef4ff" },
  taskDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: "#c3c9d4" },
  taskDotBusy: { backgroundColor: "#1d6ef2" },
  taskDotClosed: { backgroundColor: "#e3e7ee" },
  taskName: { fontSize: 12, color: "#5b6270", maxWidth: 150 },
  taskNameOpen: { color: "#1d3f8f", fontWeight: "600" },
  taskQueued: { fontSize: 11, color: "#8a8f99" },
  screenChip: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#cdd9f2",
    backgroundColor: "#f3f7ff",
    minWidth: 200,
  },
  screenChipPending: { opacity: 0.6 },
  screenChipReplaced: { opacity: 0.55, borderColor: "#e3e7ee", backgroundColor: "#f7f8fa" },
  screenChipOpen: { borderColor: "#1d6ef2" },
  screenChipMeta: { flex: 1 },
  screenChipTitle: { fontSize: 13, fontWeight: "600", color: "#30343c" },
  screenChipSub: { fontSize: 11, color: "#5b6270" },
  card: {
    backgroundColor: "#eef1f5",
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    gap: 6,
  },
  cardHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  cardTitle: { fontFamily: MONO, fontSize: 13, color: "#1c1f26", fontWeight: "600" },
  cardStatus: { fontFamily: MONO, fontSize: 12, color: "#8a8f99", fontVariant: ["tabular-nums"] },
  statusOk: { color: "#1d7a4f" },
  statusPending: { color: "#b07d1e" },
  statusBad: { color: "#b3382e" },
  building: { flexDirection: "row", alignItems: "center", gap: 8 },
  preview: { opacity: 0.6, gap: 4 },
  superseded: { opacity: 0.45, gap: 4 },
  supersededNote: { fontSize: 11, color: "#98a0ac", paddingLeft: 4 },
  previewNote: { fontSize: 11, color: "#98a0ac", paddingLeft: 4 },
  buildingText: { color: "#8a8f99", fontSize: 13 },
  progress: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 4, paddingVertical: 6 },
  progressText: { color: "#8a8f99", fontSize: 12, fontFamily: MONO },
})
