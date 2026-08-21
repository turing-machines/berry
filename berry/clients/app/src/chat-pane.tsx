import { Ionicons } from "@expo/vector-icons"
import { useCallback, useMemo, useRef, useState } from "react"
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native"
import type { AttachmentEntry } from "./attachments.tsx"
import { Viewer } from "./attachments.tsx"
import { buildFeed } from "./feed.ts"
import { FeedRow } from "./rows.tsx"
import { Composer } from "./composer.tsx"
import type { MachineHandle } from "./use-machine.ts"
import { activityLabel } from "./activity.ts"
import { color, layout } from "./theme.ts"

/** The air between the last message and the floating composer. */
const TAIL_GAP = 64

/**
 * THE ONE CENTER SURFACE, the legacy's anatomy: the record as the feed
 * in a PLAIN scroll (an inverted list rides a scaleY(-1) transform on
 * the web and the wheel runs backwards — the live glitch), the
 * floating status capsule at the head, the floating composer card at
 * the tail, the notification strip above them all. The one scroll law lives
 * here: `followsTail` reads whether the eye is at the tail (within
 * 80px), and only then does new content chase it with animation — a
 * reader up in history is never yanked down.
 */
export const ChatPane = ({
  machine,
  onDock,
}: {
  machine: MachineHandle
  /** wide client hands the aux dock's opener; without it the viewer serves */
  onDock?: (entries: readonly AttachmentEntry[], index: number) => void
}) => {
  const feed = useMemo(() => (machine.page === undefined ? [] : buildFeed(machine.page)), [machine.page])
  const closed = machine.page?.status === "closed"
  const busy = machine.page?.busy === true
  const [viewing, setViewing] = useState<Readonly<{ entries: readonly AttachmentEntry[]; index: number }>>()
  const scroll = useRef<ScrollView>(null)
  const followsTail = useRef(true)
  // the ref drives the scroll law (no re-render per wheel tick); the
  // state only shows and hides the jump-to-tail button
  const [atTail, setAtTail] = useState(true)
  // the composer floats; the feed pads by its measured height so
  // nothing hides beneath the card
  const [composerHeight, setComposerHeight] = useState(76)

  const onScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent
    const follows = contentSize.height - layoutMeasurement.height - contentOffset.y < 80
    followsTail.current = follows
    setAtTail((held) => (held === follows ? held : follows))
  }, [])

  return (
    <View style={styles.fill}>
      {machine.diagnostic !== undefined && (
        <Pressable style={styles.notification} onPress={machine.clearDiagnostic}>
          <Text style={styles.noticeText} numberOfLines={2}>
            {machine.diagnostic}
          </Text>
        </Pressable>
      )}

      <View style={styles.feedHost}>
        <ScrollView
          ref={scroll}
          style={styles.feed}
          contentContainerStyle={[styles.feedContent, { paddingBottom: composerHeight + TAIL_GAP }]}
          onScroll={onScroll}
          scrollEventThrottle={64}
          nestedScrollEnabled
          onContentSizeChange={() => {
            if (followsTail.current) scroll.current?.scrollToEnd({ animated: true })
          }}
        >
          {machine.page === undefined ? (
            <View style={styles.empty}>
              <ActivityIndicator color={color.accent} />
              <Text style={styles.emptyText}>{machine.live ? "Loading the record" : "Connecting to berry"}</Text>
            </View>
          ) : feed.length === 0 ? (
            <View style={styles.empty}>
              <Text style={styles.emptyText}>No messages yet — say hello.</Text>
            </View>
          ) : (
            feed.map((item) => (
              <FeedRow
                key={item.id}
                item={item}
                blob={machine.api.payloadUrl}
                descriptors={machine.descriptors}
                onOpen={onDock ?? ((entries, index) => setViewing({ entries, index }))}
              />
            ))
          )}
          {/* THE TAIL: what the machine is doing now (activity.ts) — the
              ghost of the answer as it forms (the same row as the record it
              will become, drawn pending; the tape notification replaces it,
              a cut withdraws it), else a spinning chip naming the phase:
              waiting for the model, thinking, running the trap's tools, a
              carrier fault and its retry */}
          {machine.activity.kind === "answer" ? (
            <FeedRow
              item={{ kind: "bubble", id: "activity", side: "assistant", segments: [{ kind: "text", text: machine.activity.text }], pending: true }}
              blob={machine.api.payloadUrl}
              descriptors={machine.descriptors}
              onOpen={onDock ?? ((entries, index) => setViewing({ entries, index }))}
            />
          ) : activityLabel(machine.activity, machine.currentModel) !== undefined ? (
            <FeedRow
              item={{ kind: "chip", id: "activity", label: activityLabel(machine.activity, machine.currentModel) as string, busy: machine.activity.kind !== "fault" || machine.activity.backoffMs !== undefined }}
              blob={machine.api.payloadUrl}
              descriptors={machine.descriptors}
              onOpen={() => undefined}
            />
          ) : null}
        </ScrollView>

        {/* the jump to the tail: standing only while the eye is up in
            history — pressing it resumes the tail-follow */}
        {!atTail && (
          <View style={[styles.jumpHost, { bottom: composerHeight + 22 }]} pointerEvents="box-none">
            <Pressable
              accessibilityLabel="Jump to the latest"
              style={styles.jump}
              onPress={() => {
                followsTail.current = true
                setAtTail(true)
                scroll.current?.scrollToEnd({ animated: true })
              }}
            >
              <Ionicons name="chevron-down" size={18} color={color.inkSecondary} />
            </Pressable>
          </View>
        )}

        <Composer closed={closed} busy={busy} onSend={machine.send} onStop={machine.interrupt} upload={machine.api.upload.bind(machine.api)} onHeight={setComposerHeight} />
      </View>

      {viewing !== undefined && (
        <Viewer
          entries={viewing.entries}
          index={viewing.index}
          onClose={() => setViewing(undefined)}
          onIndex={(index) => setViewing((held) => (held === undefined ? held : { ...held, index }))}
        />
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: color.ground },
  feedHost: { flex: 1 },
  feed: { flex: 1 },
  feedContent: { width: "100%", maxWidth: layout.contentMaxWidth, alignSelf: "center", padding: 16, gap: 10 },
  empty: { alignItems: "center", gap: 10, paddingVertical: 48 },
  emptyText: { color: color.inkMuted, fontSize: 14 },
  jumpHost: { position: "absolute", left: 0, right: 0, alignItems: "center", pointerEvents: "box-none" },
  // the composer's chrome grammar: a small lifted circle on the surface
  jump: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: color.surface,
    borderWidth: 1,
    borderColor: color.border,
    alignItems: "center",
    justifyContent: "center",
    boxShadow: `0 5px 16px ${color.shadowSoft}`,
  },
  notification: { backgroundColor: color.noticeBg, borderBottomWidth: 1, borderBottomColor: color.noticeEdge },
  noticeText: {
    width: "100%",
    maxWidth: layout.contentMaxWidth,
    alignSelf: "center",
    paddingHorizontal: 16,
    paddingVertical: 8,
    color: color.noticeText,
    fontSize: 13,
  },
})
