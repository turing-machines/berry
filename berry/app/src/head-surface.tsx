import { useCallback, useMemo, useRef, useState } from "react"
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
import { Composer } from "./composer"
import { activityLabel, BubbleView, CardView, HeadChipView, ProgressLine, TransientBubble } from "./rows"
import { AttachmentGallery, AttachmentViewer, entriesOfStaged, entriesOfViews, type GalleryEntry } from "./attachments"

/**
 * THE ONE HEAD SURFACE: what any head is on the glass — its record as
 * the feed, its activity register as the sign of life, its own status
 * line and its own composer. The component is head-parameterized and
 * holds one `useBerry` instance per mount, so heads stay isolated on
 * the glass exactly as they are in the machine — send, stop, pending
 * echoes and the streaming transient all belong to this instance's
 * head and no other; `main` is just the instance the root mounts. A
 * spawned head appears as its sys_run chip in the spawner's feed
 * (§13.3), chronological like any row; the chip toggles the head in
 * the dock through `onToggleHead` — where a surface opens is the
 * shell's decision, never this component's.
 *
 * The one scroll law lives here too: only new content chases the tail
 * with animation.
 */
export const HeadSurface = ({
  serverUrl,
  head,
  embedded = false,
  onToggleHead,
  openHeads,
}: {
  serverUrl: string
  head: string
  embedded?: boolean
  onToggleHead: (head: string) => void
  openHeads: ReadonlySet<string>
}) => {
  const berry = useBerry(serverUrl, head)
  const scroll = useRef<ScrollView>(null)
  const followsTail = useRef(true)
  const [viewer, setViewer] = useState<Readonly<{ entries: readonly GalleryEntry[]; index: number }>>()

  const onScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent
    followsTail.current = contentSize.height - layoutMeasurement.height - contentOffset.y < 80
  }, [])

  const openViewer = useCallback((entries: readonly GalleryEntry[], index: number) => setViewer({ entries, index }), [])

  // The gallery entries derive from the feed once per page — the same one
  // reading for user and assistant bubbles (SSOT lives in attachments.tsx).
  const bytesUrl = berry.bytesUrl
  const screenUrl = berry.screenUrl
  const closureUrl = berry.closureUrl
  const galleries = useMemo(() => {
    const map = new Map<string, readonly GalleryEntry[]>()
    for (const item of berry.items) {
      if (item.kind === "bubble" && item.attachments !== undefined) {
        map.set(item.id, entriesOfViews(item.attachments, bytesUrl, closureUrl, screenUrl))
      }
      // §12.4: landing is evidence — a result's artifact strip is the
      // same one attachment reading every bubble uses.
      if (item.kind === "artifacts") {
        map.set(item.id, entriesOfViews(item.views, bytesUrl, closureUrl, screenUrl))
      }
    }
    return map
  }, [berry.items, bytesUrl, closureUrl, screenUrl])

  const showTransient = berry.transient !== ""
  const showProgress = berry.busy && !showTransient

  // §10.7: the pill states which state the head is in — a resting head,
  // a working one and a stalled one must never look alike.
  const stalled = !berry.busy && berry.activity.fault !== null
  const pill = !berry.online ? "offline" : stalled ? "stalled" : berry.busy ? "working" : "resting"

  return (
    <View style={embedded ? styles.embedded : styles.fill}>
      <View style={styles.status}>
        <Text style={styles.statusText} numberOfLines={1}>
          {berry.page === undefined ? `${head} · connecting` : `${head} · ${berry.page.status}${berry.page.queued > 0 ? ` · ${berry.page.queued} queued` : ""}`}
        </Text>
        <View style={styles.pill}>
          <View
            style={[
              styles.dot,
              pill === "offline" && styles.dotOffline,
              pill === "stalled" && styles.dotStalled,
              pill === "working" && styles.dotWorking,
              pill === "resting" && styles.dotOnline,
            ]}
          />
          <Text style={styles.pillText}>{pill}</Text>
        </View>
      </View>

      {berry.notice !== undefined && (
        <Pressable style={styles.notice} onPress={berry.dismissNotice}>
          <Text style={styles.noticeText} numberOfLines={2}>
            {berry.notice}
          </Text>
        </Pressable>
      )}

      <ScrollView
        ref={scroll}
        style={styles.feed}
        contentContainerStyle={styles.feedContent}
        onScroll={onScroll}
        scrollEventThrottle={64}
        nestedScrollEnabled
        onContentSizeChange={() => {
          if (followsTail.current) scroll.current?.scrollToEnd({ animated: true })
        }}
      >
        {berry.page === undefined ? (
          <View style={styles.empty}>
            <ActivityIndicator color="#1d6ef2" />
            <Text style={styles.emptyText}>{berry.online ? "Loading the record" : "Connecting to berry"}</Text>
          </View>
        ) : berry.items.length === 0 && berry.pending.length === 0 && !showTransient && !showProgress ? (
          <View style={styles.empty}>
            <Text style={styles.emptyText}>No messages yet — say hello.</Text>
          </View>
        ) : (
          <>
            {berry.items.map((item) => {
              if (item.kind === "bubble") {
                const entries = galleries.get(item.id)
                return (
                  <BubbleView
                    key={item.id}
                    item={item}
                    attachments={entries}
                    onOpenAttachment={entries === undefined ? undefined : (index) => openViewer(entries, index)}
                  />
                )
              }
              if (item.kind === "head") {
                return <HeadChipView key={item.id} item={item} open={openHeads.has(item.head)} onToggle={() => onToggleHead(item.head)} />
              }
              // §12.4: landing is evidence — the result's minted files
              // stand as chips at their place; history never executes.
              if (item.kind === "artifacts") {
                const entries = galleries.get(item.id) ?? []
                return <AttachmentGallery key={item.id} entries={entries} onOpen={(index) => openViewer(entries, index)} />
              }
              // §12.4: showing is naming — the row records the
              // presentation; the name's face opens live in the viewer
              // through the frame door, which decides the block's road.
              if (item.kind === "screen") {
                const entry: GalleryEntry = { kind: "screen", key: item.id, name: item.name, meta: "live", uri: screenUrl(item.block), block: item.block }
                return (
                  <Pressable key={item.id} accessibilityLabel={`Open screen ${item.name}`} style={styles.presented} onPress={() => openViewer([entry], 0)}>
                    <Text style={styles.presentedText} numberOfLines={1}>
                      {item.name} — presented live · tap to open
                    </Text>
                  </Pressable>
                )
              }
              return <CardView key={item.id} item={item} onExport={() => void Linking.openURL(closureUrl([item.id]))} />
            })}
            {berry.pending.map((input) => {
              const entries = input.attachments.length === 0 ? undefined : entriesOfStaged(input.attachments)
              return (
                <BubbleView
                  key={input.id}
                  item={{ kind: "bubble", id: input.id, side: "user", text: input.text }}
                  isPending
                  attachments={entries}
                  onOpenAttachment={entries === undefined ? undefined : (index) => openViewer(entries, index)}
                />
              )
            })}
          </>
        )}
        {showTransient && <TransientBubble text={berry.transient} />}
        {showProgress && <ProgressLine label={activityLabel(berry.activity, berry.pending.length > 0)} />}
      </ScrollView>

      <Composer
        ready={berry.online}
        closed={berry.closed}
        busy={berry.busy}
        stopping={berry.stopping}
        onSend={berry.send}
        onStop={() => void berry.stop()}
        upload={berry.upload}
      />

      {viewer !== undefined && (
        <AttachmentViewer
          entries={viewer.entries}
          index={viewer.index}
          onClose={() => setViewer(undefined)}
          onIndex={(index) => setViewer({ entries: viewer.entries, index })}
          onScreenAct={(block, report) => void berry.act(block, report)}
        />
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  // An embedded surface fills whatever dock hosts it — same anatomy as
  // the root, its own instance, only the frame differs.
  embedded: { flex: 1, backgroundColor: "#f7f8fa" },
  status: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 6,
    backgroundColor: "#ffffff",
    borderBottomWidth: 1,
    borderBottomColor: "#e3e7ee",
  },
  statusText: { flex: 1, fontSize: 12, color: "#8a8f99" },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: "#eef1f5",
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  dot: { width: 8, height: 8, borderRadius: 4 },
  dotOnline: { backgroundColor: "#2fa36b" },
  dotOffline: { backgroundColor: "#c94f3f" },
  dotWorking: { backgroundColor: "#1d6ef2" },
  dotStalled: { backgroundColor: "#d9822b" },
  pillText: { fontSize: 12, color: "#5b6270" },
  notice: { backgroundColor: "#fbeae7", borderBottomWidth: 1, borderBottomColor: "#eed4cf" },
  noticeText: {
    width: "100%",
    maxWidth: 760,
    alignSelf: "center",
    paddingHorizontal: 16,
    paddingVertical: 8,
    color: "#a13a2c",
    fontSize: 13,
  },
  feed: { flex: 1 },
  feedContent: { width: "100%", maxWidth: 760, alignSelf: "center", padding: 16, gap: 10 },
  presented: { backgroundColor: "#e8f0fe", borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8 },
  presentedText: { color: "#1d4fa8", fontSize: 12 },
  empty: { alignItems: "center", gap: 10, paddingVertical: 48 },
  emptyText: { color: "#8a8f99", fontSize: 14 },
})
