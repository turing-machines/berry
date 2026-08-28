import { Ionicons } from "@expo/vector-icons"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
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
import { AddressLink } from "./address-link.tsx"
import type { MediaRef } from "./api.ts"
import { FaultError } from "./api.ts"
import { buildFeed, collapsedFeed, foldWork, transientSegments } from "./feed.ts"
import { FeedRow } from "./rows.tsx"
import { Composer } from "./composer.tsx"
import type { MachineHandle } from "./use-machine.ts"
import { activityLabel } from "./activity.ts"
import { color, layout } from "./theme.ts"

/** The air between the last message and the floating composer. */
const TAIL_GAP = 64

/**
 * THE ONE CHAT SURFACE: `frame` selects a projection of the same feed;
 * where the surface is mounted changes nothing. The record is drawn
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
  frame = "base",
  onDock,
  onFrame,
  onOpenMemory,
}: {
  machine: MachineHandle
  /** The selected context: the top frame is `base`; a call record names a child. */
  frame?: string
  /** wide client hands the aux dock's opener; without it the viewer serves */
  onDock?: (entries: readonly AttachmentEntry[], index: number) => void
  /** open a frame's pane beside the document — a call card's tap */
  onFrame?: (key: string, label: string) => void
  /** Open the block named by an inline address on `/memory`. */
  onOpenMemory?: (address: string) => void
}) => {
  const busy = machine.page?.busy === true
  const feed = useMemo(() => (machine.page === undefined ? [] : buildFeed(machine.page)), [machine.page])
  // THE DOCUMENT: the selected frame's thread — a child's whole
  // stretch folds behind its call card (the call tree's reading of the one
  // lineage); THE RECORD (the toggle): the flat lineage in closure order — the
  // truth stays one tap away, because the fold is presentation, never
  // the truth
  const [flat, setFlat] = useState(false)
  const document = useMemo(() => (machine.page === undefined ? [] : collapsedFeed(feed, frame, machine.page.frames, machine.page.busy)), [feed, frame, machine.page])
  // the disclosure fold is the eye's LAST pass over whichever list
  // renders: work chrome becomes one collapsible line per run
  const items = useMemo(() => foldWork(flat ? feed : document), [flat, feed, document])
  const folded = feed.length !== document.length
  // THE COMPOSER SPEAKS TO THE MACHINE: the world's words are appended to the chain wherever the head stands — under a
  // child's run the loop takes them into the child's window (the inbox); the document IS the top frame's thread, the
  // words go to the machine all the same
  const send = useCallback(async (text: string, attachments: readonly MediaRef[]): Promise<boolean> => machine.send(text, attachments), [machine])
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
  const selectedFrame = feed.find((held) => held.kind === "card" && held.enter?.key === frame && held.enter.frame !== undefined)
  const selectedFrameAddress = selectedFrame?.kind === "card" ? selectedFrame.enter?.frame : undefined
  const frameRow = machine.page?.frames.find((held) => (held.frame ?? "base") === (selectedFrameAddress ?? frame))
  // Several fork leaves may be current at once. Each pane therefore reads
  // its own recorded frame row; picking the first current row made every
  // sibling look empty until the common join. Forked model streams are
  // intentionally disabled, so their live tail states only the exact fact
  // available before the next Block stands: this frame is working.
  const liveTail = flat || frameRow?.state === "current"
  const paneActivity = selectedFrameAddress !== undefined && frameRow?.state === "current"
    ? ({ kind: "pending" } as const)
    : machine.activity
  const [systemTitle, setSystemTitle] = useState<string>()
  useEffect(() => {
    setSystemTitle(undefined)
    const system = frameRow?.system
    if (system === undefined) return
    let stale = false
    machine.api
      .memory(system)
      .then((entry) => {
        if (stale) return
        if (entry.kind !== "block") return
        const root = entry.block
        const content = root.body.kind === "bytes" ? [] : root.body.kind === "output" ? root.body.completion.content : root.body.content
        const text = content.map((part) => part.kind === "text" ? part.text : "").join("")
        const line = text.split("\n").find((held) => held.trim() !== "")?.trim()
        if (line !== undefined) setSystemTitle(line.length > 80 ? `${line.slice(0, 77)}…` : line)
      })
      .catch((error: unknown) => {
        if (!stale && !(error instanceof FaultError)) setSystemTitle(undefined)
      })
    return () => {
      stale = true
    }
  }, [frameRow?.system, machine.api])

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
              ? "record · closure order — back to the document"
              : machine.page?.frames.some((held) => held.frame !== undefined && held.state === "current") === true
                ? "document · a frame is running — tap its card to watch it live; show the record"
                : "document · frames folded — show the record"}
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
          {frameRow !== undefined && (
            <View style={styles.contextHead}>
              <Text style={styles.contextLine}>
                <Text style={styles.contextState}>{frameRow.state}</Text>
                {frameRow.system === undefined ? (
                  <Text style={styles.contextValue}> · the top frame</Text>
                ) : (
                  <>
                    <Text style={styles.contextValue}> · system </Text>
                    <AddressLink address={frameRow.system} {...(onOpenMemory === undefined ? {} : { onOpen: onOpenMemory })} />
                    {systemTitle === undefined ? null : <Text style={styles.contextValue}> — {systemTitle}</Text>}
                  </>
                )}
              </Text>
            </View>
          )}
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
                bundle={machine.api.bundleUrl}
                descriptors={machine.descriptors}
                onOpen={open}
                {...(onFrame === undefined ? {} : { onFrame })}
                {...(onOpenMemory === undefined ? {} : { onOpenMemory })}
                onAct={(view, event) => machine.act(view, { event })}
              />
            ))
          )}
          {/* THE TAIL: what the machine is doing now (activity.ts) — the
              ghost of the answer as it forms (the same row as the record it
              will become, drawn pending; the memory notification replaces it,
              a cut withdraws it), and under it — or alone — a spinning chip
              naming the phase, standing as long as the pass is open: waiting
              for the model, thinking, answering, calling a tool (the call
              forming after the words), running the trap's tools, a carrier
              fault and its retry */}
          {liveTail && paneActivity.kind === "answer" ? (
            <FeedRow
              item={{ kind: "bubble", id: "activity", context: frame, side: "assistant", segments: transientSegments(paneActivity.text), pending: true }}
              blob={machine.api.payloadUrl}
              bundle={machine.api.bundleUrl}
              descriptors={machine.descriptors}
              onOpen={open}
            />
          ) : null}
          {liveTail && activityLabel(paneActivity, machine.currentModel) !== undefined ? (
            <FeedRow
              item={{
                kind: "chip",
                id: "activity",
                context: frame,
                label: activityLabel(paneActivity, machine.currentModel) as string,
                busy: true,
              }}
              blob={machine.api.payloadUrl}
              bundle={machine.api.bundleUrl}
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
          api={machine.api}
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
  contextHead: { gap: 4, paddingBottom: 6, borderBottomWidth: 1, borderBottomColor: color.border },
  contextLine: { fontSize: 12, color: color.inkSecondary },
  contextState: { fontSize: 11, fontWeight: "600", color: color.inkSection, textTransform: "uppercase", letterSpacing: 0.5 },
  contextValue: { fontSize: 12, color: color.inkSecondary },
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
