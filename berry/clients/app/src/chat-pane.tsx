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
import type { MediaRef } from "./api.ts"
import { buildFeed, collapsedFeed } from "./feed.ts"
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
  onContext,
  onOpenRecord,
}: {
  machine: MachineHandle
  /** wide client hands the aux dock's opener; without it the viewer serves */
  onDock?: (entries: readonly AttachmentEntry[], index: number) => void
  /** open a context's pane beside the document — a handle chip's tap */
  onContext?: (key: string, label: string) => void
  /** Open the record named by an inline address beside the document. */
  onOpenRecord?: (address: string) => void
}) => {
  const busy = machine.page?.busy === true
  const feed = useMemo(() => (machine.page === undefined ? [] : buildFeed(machine.page)), [machine.page])
  // THE DOCUMENT (default): the base context's thread — a guest's whole
  // stretch folds behind its handle (the call tree's reading of the one
  // chain); THE RECORD (the toggle): the flat trace in tape order — the
  // truth stays one tap away, because the fold is presentation, never
  // the truth
  const [flat, setFlat] = useState(false)
  const document = useMemo(
    () => (machine.page === undefined ? [] : collapsedFeed(feed, "base", machine.page.processes, machine.page.busy)),
    [feed, machine.page],
  )
  const items = flat ? feed : document
  const folded = feed.length !== document.length
  // the running context's key: the table's current row — in the folded
  // document a running guest spins on its handle, not at the tail
  const currentKey = machine.page?.processes[0]?.spawn ?? "base"
  const liveTail = flat || currentKey === "base"
  // THE COMPOSER SPEAKS TO THE CONTEXT WHOSE VIEW IT STANDS UNDER — the
  // pane law, now the center's too: the document IS the base thread, so
  // its words go to base. Base current → the machine's own input; base
  // away (a guest holds the machine) → the operator's post to base's
  // standing image, delivered when base returns (measured: an operator's
  // aside typed mid-research was drawn by the guest and vanished behind
  // its handle). Steering the RUNNING guest is one tap away — its
  // spinning handle opens its own pane, whose composer speaks live. The
  // flat record view stays the raw console: words to the machine.
  const baseAway = !flat && currentKey !== "base"
  const baseImage = machine.page?.processes.find((held) => (held.spawn ?? "base") === "base")?.image
  const send = useCallback(
    async (text: string, attachments: readonly MediaRef[]): Promise<boolean> => {
      // attachments need the machine's own road (the workspace commit),
      // so a gallery send always goes to the machine
      if (!baseAway || attachments.length > 0 || baseImage === undefined) return machine.send(text, attachments)
      if (text === "") return false
      try {
        await machine.api.post(baseImage, text)
        return true
      } catch {
        return false // the draft stands; the next page states the table's truth
      }
    },
    [machine, baseAway, baseImage],
  )
  const closed = machine.page?.status === "closed"
  const [viewing, setViewing] = useState<Readonly<{ entries: readonly AttachmentEntry[]; index: number }>>()
  const scroll = useRef<ScrollView>(null)
  const followsTail = useRef(true)
  // the ref drives the scroll law (no re-render per wheel tick); the
  // state only shows and hides the jump-to-tail button
  const [atTail, setAtTail] = useState(true)
  // the composer floats; the feed pads by its measured height so
  // nothing hides beneath the card
  const [composerHeight, setComposerHeight] = useState(76)
  // one opener: the wide client's dock, else the pane's own lightbox
  const open = onDock ?? ((entries: readonly AttachmentEntry[], index: number) => setViewing({ entries, index }))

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

      {(flat || folded) && (
        <Pressable
          style={styles.viewBar}
          role="button"
          accessibilityLabel={flat ? "back to the document" : "show the flat record"}
          onPress={() => setFlat((held) => !held)}
        >
          <Text style={styles.viewLabel} numberOfLines={1}>
            {flat
              ? "record · tape order — back to the document"
              : baseAway
                ? "document · a context is running — your words mail to base; tap its handle to speak to it live"
                : "document · contexts folded — show the record"}
          </Text>
          <Ionicons name={flat ? "contract-outline" : "expand-outline"} size={14} color={color.inkSecondary} />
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
          ) : items.length === 0 ? (
            <View style={styles.empty}>
              <Text style={styles.emptyText}>No messages yet — say hello.</Text>
            </View>
          ) : (
            items.map((item) => (
              <FeedRow
                key={item.id}
                item={item}
                blob={machine.api.payloadUrl}
                descriptors={machine.descriptors}
                onOpen={open}
                {...(onContext === undefined ? {} : { onContext })}
                {...(onOpenRecord === undefined ? {} : { onOpenRecord })}
              />
            ))
          )}
          {/* THE TAIL: what the machine is doing now (activity.ts) — the
              ghost of the answer as it forms (the same row as the record it
              will become, drawn pending; the tape notification replaces it,
              a cut withdraws it), and under it — or alone — a spinning chip
              naming the phase, standing as long as the pass is open: waiting
              for the model, thinking, answering, calling a tool (the call
              forming after the words), running the trap's tools, a carrier
              fault and its retry */}
          {liveTail && machine.activity.kind === "answer" ? (
            <FeedRow
              item={{ kind: "bubble", id: "activity", context: currentKey, side: "assistant", segments: [{ kind: "text", text: machine.activity.text }], pending: true }}
              blob={machine.api.payloadUrl}
              descriptors={machine.descriptors}
              onOpen={open}
            />
          ) : null}
          {liveTail && activityLabel(machine.activity, machine.currentModel) !== undefined ? (
            <FeedRow
              item={{
                kind: "chip",
                id: "activity",
                context: currentKey,
                label: activityLabel(machine.activity, machine.currentModel) as string,
                busy: true,
              }}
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

        <Composer closed={closed} busy={busy} onSend={send} onStop={machine.interrupt} upload={machine.api.upload.bind(machine.api)} onHeight={setComposerHeight} />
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
  viewBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 6,
    backgroundColor: color.surface,
    borderBottomWidth: 1,
    borderBottomColor: color.border,
  },
  viewLabel: { flex: 1, fontSize: 12, color: color.inkSecondary },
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
