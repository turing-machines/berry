import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react"
import {
  ActivityIndicator,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native"

import { useBerry } from "./use-berry"
import { groupRuns, joinsPrecedingBubble } from "./feed"
import { readingOf } from "./reading"
import { Composer } from "./composer"
import { CallPanel } from "./call-strip"
import { streamSupported } from "./stream-client"
import type { StreamEntry } from "./panes"
import { BubbleView, BubbleWithTrace, HeadChipView, ProgressLine, StepsStack, TransientBubble } from "./rows"
import { activityLabel, pulseOf } from "./pulse"
import { CHIP_ICON, ObjectChip } from "./chip"
import { Ionicons } from "@expo/vector-icons"
import { AttachmentGallery, AttachmentViewer } from "./attachments"
import { entriesOfViews, entryOfPresentation, type GalleryEntry } from "./entry"
import { color, layout } from "../../packages/ui/theme"

/** The air between the last message and the floating composer. */
const TAIL_GAP = 64

/**
 * THE ONE HEAD SURFACE: what any head is on the glass — its record as
 * the feed, its activity register as the sign of life, its own status
 * line and its own composer. The component is head-parameterized and
 * holds one `useBerry` instance per mount, so heads stay isolated on
 * the glass exactly as they are in the machine — send, stop and the
 * streaming transient all belong to this instance's head and no
 * other; `main` is just the instance the root mounts. A
 * spawned head appears as its sys_run chip in the spawner's feed
 * (§13.3), chronological like any row; the chip toggles the head in
 * the dock through `onToggleHead` — where a surface opens is the
 * shell's decision, never this component's.
 *
 * The one scroll law lives here too: only new content chases the tail
 * with animation.
 */
export const HeadPane = ({
  serverUrl,
  head,
  embedded = false,
  onToggleHead,
  openHeads,
  onOpenBeside,
  onOpenName,
  streams = [],
  liveModel,
}: {
  serverUrl: string
  head: string
  embedded?: boolean
  /** docs/LIVE.md: the machine's stream doors, facts verbatim — the
   * pane assembles its CALL presentation (button, floating panel)
   * from them; absent, no call surface renders. */
  streams?: readonly StreamEntry[]
  /** docs/LIVE.md: the admitted streaming model — the deterministic
   * dial selects it; absent, the dial button never renders. */
  liveModel?: Readonly<{ provider: string; model: string }>
  onToggleHead: (head: string) => void
  openHeads: ReadonlySet<string>
  /** Quick Look's second gesture: pin the viewed entry as a standing
   * pane beside the conversation — where it opens is the shell's
   * decision, never this component's. */
  onOpenBeside?: (head: string, entry: GalleryEntry) => void
  /** §12.4: a presentation chip opens the NAME beside — the pane holds
   * the key and follows the fold, so it always shows the present face. */
  onOpenName?: (head: string, key: string) => void
}) => {
  const berry = useBerry(serverUrl, head)
  const scroll = useRef<ScrollView>(null)
  // THE CALL assembly (docs/LIVE.md §4): the app's own reading of the
  // stream facts. `dialing` marks the user's OWN ask — their dial
  // auto-answers, nobody rings at them; `dismissed` holds hung-up
  // lines until the machine ends them, so the panel never re-rings a
  // line the user just left and the dial button returns at once.
  const [dialing, setDialing] = useState(false)
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set())
  const callStreams = streams.filter((entry) => !dismissed.has(entry.url))
  useEffect(() => {
    // Lines the machine ended leave the dismissal set; a machine with
    // no line at all also clears the dialing latch.
    if (streams.length === 0) {
      setDialing(false)
      if (dismissed.size > 0) setDismissed(new Set())
      return
    }
    const standing = new Set(streams.map((entry) => entry.url))
    if ([...dismissed].some((url) => !standing.has(url))) setDismissed(new Set([...dismissed].filter((url) => standing.has(url))))
  }, [streams, dismissed])
  // THE DETERMINISTIC DIAL (docs/LIVE.md): the run door births the
  // line in one POST — the same branch machinery sys_run rides, zero
  // model passes. The persona is the APP's own; the agent's own dial
  // (the sandwich, model-decided) stands untouched beside this.
  const dial = useCallback(() => {
    if (liveModel === undefined) return
    setDialing(true)
    void berry
      .run({
        value:
          "You are a friendly voice assistant on a live line. Speak conversationally in the user's language. Keep replies short and natural for spoken dialogue — no lists, no markdown, no monologues. Hand real work to the machine with your tools instead of doing it in conversation. When the caller says goodbye, say a brief farewell and close your own head (sys_close) in the same turn.",
        input: "The user pressed the call button — greet them and talk.",
        daemon: true,
        config: { model: { provider: liveModel.provider, model: liveModel.model } },
      })
      .catch(() => setDialing(false))
  }, [berry, liveModel])
  const hangUp = useCallback(
    (liveHead: string) => {
      setDialing(false)
      const hung = streams.find((entry) => entry.head === liveHead)
      if (hung !== undefined) setDismissed((prior) => new Set([...prior, hung.url]))
      // THE DETERMINISTIC HANG-UP: the close door ends the line in one
      // POST — the one close mechanism, the closure delivered to the
      // spawner; every glass drops the ring the moment the door
      // withdraws (a model-path close once left a second glass chiming
      // at a line nobody could end).
      void berry.closeHead(liveHead).catch(() => undefined)
    },
    [berry, streams],
  )
  const followsTail = useRef(true)
  const [viewer, setViewer] = useState<Readonly<{ entries: readonly GalleryEntry[]; index: number }>>()
  // The composer floats over the feed; the tail pads by its measured
  // height PLUS breathing room, so the last message never sits flush
  // against the card.
  const [composerHeight, setComposerHeight] = useState(76)
  // The status floats the same way at the head: no bar, the feed
  // scrolls beneath, and the head pads by the measured height.
  const [statusHeight, setStatusHeight] = useState(40)

  const onScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent
    followsTail.current = contentSize.height - layoutMeasurement.height - contentOffset.y < 80
  }, [])

  const openViewer = useCallback((entries: readonly GalleryEntry[], index: number) => setViewer({ entries, index }), [])

  // Each content kind opens where it reads best: a text-bearing file
  // goes BESIDE the chat (the dock is the reading column), media keeps
  // Quick Look in the center. Without a shell road beside, everything
  // stays in the viewer.
  const openFromGallery = useCallback(
    (entries: readonly GalleryEntry[], index: number) => {
      const entry = entries[index]
      if (entry !== undefined && onOpenBeside !== undefined) {
        // A live page is a standing surface — it belongs beside.
        if (entry.kind === "page") {
          onOpenBeside(head, entry)
          return
        }
        // A document reads best in the reading column: a text-bearing
        // file, and a pdf — the substrate's own raster (§12.2) — go
        // beside; imageless media keep Quick Look in the center.
        if (entry.kind === "pdf" || (entry.kind === "file" && entry.mediaType !== undefined && readingOf(entry.name, entry.mediaType) !== undefined)) {
          onOpenBeside(head, entry)
          return
        }
      }
      setViewer({ entries, index })
    },
    [head, onOpenBeside],
  )

  // The gallery entries derive from the feed once per page — the same one
  // reading for user and assistant bubbles (SSOT lives in attachments.tsx).
  const bytesUrl = berry.bytesUrl
  const pageUrl = berry.pageUrl
  const pageSourceUrl = berry.pageSourceUrl
  const closureUrl = berry.closureUrl
  const closureMeasure = berry.closureMeasure
  const galleries = useMemo(() => {
    const map = new Map<string, readonly GalleryEntry[]>()
    for (const item of berry.items) {
      if (item.kind === "bubble" && item.attachments !== undefined) {
        map.set(item.id, entriesOfViews(item.attachments, bytesUrl, closureUrl, pageUrl, pageSourceUrl))
      }
      // §12.4: landing is evidence — a result's artifact strip is the
      // same one attachment reading every bubble uses.
      if (item.kind === "artifacts") {
        map.set(item.id, entriesOfViews(item.views, bytesUrl, closureUrl, pageUrl, pageSourceUrl))
      }
    }
    return map
  }, [berry.items, bytesUrl, closureUrl, pageUrl, pageSourceUrl])

  // §10.7: the sign of life is ONE derivation from the machine's own
  // registers (pulse.ts) — a busy register or a served queue works, a
  // governing fault stalls even over a queued count, and nothing here
  // re-decides. The line stands even while the transient streams (a
  // pass that moved from text into a tool call once looked finished
  // mid-work), and its label mirrors the register's phase, so the user
  // watches the work change shape instead of a bare spinner.
  const showTransient = berry.transient !== ""
  // §11.13: the queue is loud by construction (boot heals legacy
  // housekeeping out of it), so its bare length is the debt.
  const queued = berry.page?.queue.length ?? 0
  const { pill, spins } = pulseOf({ online: berry.online, closed: berry.closed, activity: berry.activity, queued })
  const showProgress = spins

  // Both readings hold EVERY item — hiding work bred a false seam:
  // the chat filter once erased the acts between two fragments of one
  // working turn, the scene-break dots claimed a turn ended where the
  // machine had acted, and the announcing colon pointed at nothing.
  // The reading differs only in the run's face: work fans out, chat
  // folds to the named trace row (StepsStack).
  const runs = useMemo(() => groupRuns(berry.items), [berry.items])

  return (
    <View style={embedded ? styles.embedded : styles.fill}>
      {berry.notice !== undefined && (
        <Pressable style={styles.notice} onPress={berry.dismissNotice}>
          <Text style={styles.noticeText} numberOfLines={2}>
            {berry.notice}
          </Text>
        </Pressable>
      )}

      <View style={styles.feedHost}>
        <ScrollView
          ref={scroll}
          style={styles.feed}
          contentContainerStyle={[styles.feedContent, { paddingTop: statusHeight + 6, paddingBottom: composerHeight + TAIL_GAP }]}
          onScroll={onScroll}
          scrollEventThrottle={64}
          nestedScrollEnabled
          onContentSizeChange={() => {
            if (followsTail.current) scroll.current?.scrollToEnd({ animated: true })
          }}
        >
        {berry.page === undefined ? (
          <View style={styles.empty}>
            <ActivityIndicator color={color.accent} />
            <Text style={styles.emptyText}>{berry.online ? "Loading the record" : "Connecting to berry"}</Text>
          </View>
        ) : runs.length === 0 && !showTransient && !showProgress ? (
          <View style={styles.empty}>
            <Text style={styles.emptyText}>No messages yet — say hello.</Text>
          </View>
        ) : (
          <>
            {runs.map((item, at) => {
              if (item.kind === "bubble") {
                const entries = galleries.get(item.id)
                // The ":" law: the run standing directly after this
                // document is its own tail — the trace flows inline
                // after the words that announced it (BubbleWithTrace
                // owns the one disclosure for pill and fan-out).
                const next = runs[at + 1]
                const trailing = joinsPrecedingBubble(runs, at + 1) && next?.kind === "steps" ? next : undefined
                if (trailing !== undefined) {
                  return (
                    <BubbleWithTrace
                      key={item.id}
                      item={item}
                      cards={trailing.cards}
                      onExport={(id) => void Linking.openURL(closureUrl([id]))}
                      onMeasure={(id) => closureMeasure([id])}
                      isPending={item.pending}
                      attachments={entries}
                      onOpenAttachment={entries === undefined ? undefined : (index) => openFromGallery(entries, index)}
                      onCardAct={(block, event) => void berry.act(block, { event })}
                    />
                  )
                }
                return (
                  <Fragment key={item.id}>
                    <BubbleView
                      item={item}
                      // §7.4: a queued block is pending by the machine's own
                      // word — the row dims until the delivery settles it.
                      isPending={item.pending}
                      attachments={entries}
                      onOpenAttachment={entries === undefined ? undefined : (index) => openFromGallery(entries, index)}
                      // §12.1: a card's answer is an act naming the message
                      // block — the same one act road every page rides.
                      onCardAct={(block, event) => void berry.act(block, { event })}
                    />
                  </Fragment>
                )
              }
              if (item.kind === "head") {
                return <HeadChipView key={item.id} item={item} open={openHeads.has(item.head)} onToggle={() => onToggleHead(item.head)} />
              }
              // §12.4: landing is evidence — the result's minted files
              // stand as chips at their place; history never executes.
              if (item.kind === "artifacts") {
                const entries = galleries.get(item.id) ?? []
                return <AttachmentGallery key={item.id} entries={entries} onOpen={(index) => openFromGallery(entries, index)} />
              }
              // §12.4: showing is naming — the chip records the
              // presentation; the name's face opens live in the viewer
              // through the frame door, which decides the block's road.
              if (item.kind === "surface") {
                const entry = entryOfPresentation(item.name, item.block, pageUrl, pageSourceUrl)
                return (
                  <ObjectChip
                    key={item.id}
                    icon={CHIP_ICON.page}
                    name={item.name}
                    meta="surface · live"
                    tint="accent"
                    onPress={onOpenName === undefined ? () => openViewer([entry], 0) : () => onOpenName(head, `surface/${item.name}`)}
                    accessibilityLabel={`Open surface ${item.name}`}
                  />
                )
              }
              // A joined run was consumed by the document before it;
              // the rest stand as their own block trace — disclosure
              // per run, no global toggle.
              if (joinsPrecedingBubble(runs, at)) return null
              return (
                <StepsStack
                  key={item.id}
                  cards={item.cards}
                  onExport={(id) => void Linking.openURL(closureUrl([id]))}
                  onMeasure={(id) => closureMeasure([id])}
                />
              )
            })}
          </>
        )}
          {showTransient && <TransientBubble text={berry.transient} />}
          {showProgress && <ProgressLine label={activityLabel(berry.activity, queued)} />}
        </ScrollView>

        {/* The status FLOATS — the same gesture as the composer: no
            bar, no ground; the feed scrolls beneath and the chips are
            the whole chrome. */}
        <View style={styles.statusFloat} onLayout={(event) => setStatusHeight(event.nativeEvent.layout.height)}>
          <View style={styles.statusRow}>
            {/* One LABEL, shadowless — a shadow reads as pressable, and
                this is a fact, not a control: the head's name wears its
                state (the dot and the word) in one quiet capsule. */}
            <View style={styles.statusLabel}>
              <View
                style={[
                  styles.dot,
                  pill === "offline" && styles.dotOffline,
                  pill === "stalled" && styles.dotStalled,
                  pill === "working" && styles.dotWorking,
                  pill === "resting" && styles.dotOnline,
                ]}
              />
              <Text style={styles.statusText} numberOfLines={1}>
                {berry.page === undefined
                  ? `${head} · connecting`
                  : `${head} · ${berry.page.status}${queued > 0 ? ` · ${queued} queued` : ""} · ${pill}`}
              </Text>
            </View>
          </View>
        </View>

        <Composer
          ready={berry.online}
          closed={berry.closed}
          busy={berry.busy}
          stopping={berry.stopping}
          onSend={berry.send}
          onStop={() => void berry.stop()}
          {...(embedded || callStreams.length > 0 || liveModel === undefined || !streamSupported() ? {} : { onDial: dial })}
          upload={berry.upload}
          draftKey={head}
          onHeight={setComposerHeight}
        />
        <CallPanel streams={callStreams} autoJoin={dialing} onHangUp={hangUp} />
      </View>

      {viewer !== undefined && (
        <AttachmentViewer
          entries={viewer.entries}
          index={viewer.index}
          onClose={() => setViewer(undefined)}
          onIndex={(index) => setViewer({ entries: viewer.entries, index })}
          onPageAct={(block, report) => void berry.act(block, report)}
          onOpenBeside={
            onOpenBeside === undefined
              ? undefined
              : (entry) => {
                  setViewer(undefined)
                  onOpenBeside(head, entry)
                }
          }
        />
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  // An embedded surface fills whatever dock hosts it — same anatomy as
  // the root, its own instance, only the frame differs.
  embedded: { flex: 1, backgroundColor: color.panel },
  /** The floating status: transparent host row, each element its own
   * small card — the composer's chrome grammar at the head. */
  statusFloat: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    alignItems: "center",
    paddingHorizontal: 16,
    paddingTop: 10,
    zIndex: 20,
    pointerEvents: "box-none", // in the STYLE — the prop is deprecated on the web
  },
  // The chips ride the surface's own edges, not the reading column —
  // status is chrome, and chrome frames the glass, not the prose.
  statusRow: {
    width: "100%",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    pointerEvents: "box-none",
  },
  /** The passive label: the capsule without the lift — no shadow, so
   * nothing suggests a press. */
  statusLabel: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flexShrink: 1,
    backgroundColor: color.surface,
    borderWidth: 1,
    borderColor: color.border,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  statusText: { fontSize: 12, color: color.inkMuted },
  dot: { width: 8, height: 8, borderRadius: 4 },
  dotOnline: { backgroundColor: color.okDot },
  dotOffline: { backgroundColor: color.danger },
  dotWorking: { backgroundColor: color.accent },
  dotStalled: { backgroundColor: color.warn },
  notice: { backgroundColor: color.noticeBg, borderBottomWidth: 1, borderBottomColor: color.noticeEdge },
  noticeText: {
    width: "100%",
    maxWidth: layout.contentMaxWidth,
    alignSelf: "center",
    paddingHorizontal: 16,
    paddingVertical: 8,
    color: color.noticeText,
    fontSize: 13,
  },
  feedHost: { flex: 1 },
  feed: { flex: 1 },
  feedContent: { width: "100%", maxWidth: layout.contentMaxWidth, alignSelf: "center", padding: 16, gap: 10 },
  empty: { alignItems: "center", gap: 10, paddingVertical: 48 },
  emptyText: { color: color.inkMuted, fontSize: 14 },
})
