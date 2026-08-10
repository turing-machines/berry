import { StatusBar } from "expo-status-bar"
import { useCallback, useMemo, useRef, useState } from "react"
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Linking,
  Platform,
  Pressable,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native"

import { serverUrl } from "./src/server-url"
import { useBerry } from "./src/use-berry"
import { Composer } from "./src/composer"
import { activityLabel, BubbleView, CardView, ProgressLine, TransientBubble } from "./src/rows"
import { AttachmentViewer, entriesOfStaged, entriesOfViews, type GalleryEntry } from "./src/attachments"

/**
 * THE COMPOSITION, and nothing else: the header, the notice, the feed,
 * the composer, the one attachment viewer. What a row is lives in
 * feed.ts, how it draws in rows.tsx and attachments.tsx, what is true in
 * use-berry.ts. The one law kept HERE is the scroll's: only new content
 * chases the tail with animation.
 */
export default function App() {
  const berry = useBerry(serverUrl)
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
  const closureUrl = berry.closureUrl
  const galleries = useMemo(() => {
    const map = new Map<string, readonly GalleryEntry[]>()
    for (const item of berry.items) {
      if (item.kind === "bubble" && item.attachments !== undefined) {
        map.set(item.id, entriesOfViews(item.attachments, bytesUrl, closureUrl))
      }
    }
    return map
  }, [berry.items, bytesUrl, closureUrl])

  const showTransient = berry.transient !== ""
  const showProgress = berry.busy && !showTransient

  // §10.7: the pill states which state the head is in — a resting head,
  // a working one and a stalled one must never look alike.
  const stalled = !berry.busy && berry.activity.fault !== null
  const pill = !berry.online ? "offline" : stalled ? "stalled" : berry.busy ? "working" : "resting"

  return (
    <SafeAreaView style={styles.screen}>
      <StatusBar style="dark" />
      <View style={styles.header}>
        <View style={styles.headerInner}>
          <View style={styles.titleBlock}>
            <Text style={styles.titleBrand}>Berry</Text>
            <Text style={styles.titleSub} numberOfLines={1}>
              {berry.page === undefined ? "connecting" : `${berry.head} · ${berry.page.status}${berry.page.queued > 0 ? ` · ${berry.page.queued} queued` : ""}`}
            </Text>
          </View>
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
      </View>

      {berry.notice !== undefined && (
        <Pressable style={styles.notice} onPress={berry.dismissNotice}>
          <Text style={styles.noticeText} numberOfLines={2}>
            {berry.notice}
          </Text>
        </Pressable>
      )}

      <KeyboardAvoidingView style={styles.body} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <ScrollView
          ref={scroll}
          style={styles.feed}
          contentContainerStyle={styles.feedContent}
          onScroll={onScroll}
          scrollEventThrottle={64}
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
                return <CardView key={item.id} item={item} onExport={() => void Linking.openURL(berry.closureUrl([item.id]))} />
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
      </KeyboardAvoidingView>

      {viewer !== undefined && (
        <AttachmentViewer
          entries={viewer.entries}
          index={viewer.index}
          onClose={() => setViewer(undefined)}
          onIndex={(index) => setViewer({ entries: viewer.entries, index })}
        />
      )}
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "#f2f4f7" },
  header: { backgroundColor: "#ffffff", borderBottomWidth: 1, borderBottomColor: "#e3e7ee" },
  headerInner: {
    width: "100%",
    maxWidth: 760,
    alignSelf: "center",
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  titleBlock: { flex: 1, gap: 1 },
  titleBrand: { fontSize: 16, fontWeight: "700", color: "#1d6ef2" },
  titleSub: { fontSize: 12, color: "#8a8f99" },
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
  body: { flex: 1 },
  feed: { flex: 1 },
  feedContent: { width: "100%", maxWidth: 760, alignSelf: "center", padding: 16, gap: 10 },
  empty: { alignItems: "center", gap: 10, paddingVertical: 48 },
  emptyText: { color: "#8a8f99", fontSize: 14 },
})
