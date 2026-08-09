import { StatusBar } from "expo-status-bar"
import { useCallback, useRef } from "react"
import {
  ActivityIndicator,
  KeyboardAvoidingView,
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

import { useBerry } from "./src/use-berry"
import { usePane } from "./src/use-pane"
import { readMessage } from "./src/message-view.ts"
import { AttachmentViewer } from "./src/attachments"
import { ScreenPane } from "./src/screen-pane"
import { Split } from "./src/split"
import { Composer } from "./src/composer"
import { serverUrl } from "./src/server-url.ts"
import { BubbleView, CardView, FilesView, ProgressLine, ScreenView, Taskbar, TransientBubble, activityLabel } from "./src/rows"

/**
 * THE COMPOSITION, and nothing else: the header, the taskbar, the notice,
 * the split of feed and pane, the viewer. Every decision lives below it —
 * what a row is (feed.ts), how it draws (rows.tsx), who owns the pane
 * (use-pane.ts), what the draft does (composer.tsx), what is true
 * (use-berry.ts). The one law kept HERE is the scroll's: only new content
 * chases the tail with animation, and the chat column never remounts —
 * both bought by a live session that watched the feed leap on every pane
 * toggle.
 */
export default function App() {
  const berry = useBerry(serverUrl)
  const pane = usePane(berry.page)
  const scroll = useRef<ScrollView>(null)
  const followsTail = useRef(true)

  const onScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent
    followsTail.current = contentSize.height - layoutMeasurement.height - contentOffset.y < 80
  }, [])

  const showTransient = berry.transient.text !== ""
  // The progress line stays for the whole busy span: the cursor freezing
  // while the model streams tool arguments is not the end of the step. But
  // it yields to the more specific truth — a pass that is writing an
  // interface says so once, not twice beside a generic spinner.
  const building = showTransient && readMessage(berry.transient.text).building
  const showProgress = berry.busy && !building

  return (
    <SafeAreaView style={styles.screen}>
      <StatusBar style="dark" />
      <View style={styles.header}>
        <View style={styles.headerInner}>
          <View style={styles.titleBlock}>
            <Text style={styles.titleBrand}>Berry</Text>
            <Text style={styles.titleSub} numberOfLines={1}>
              {berry.info === undefined ? "connecting" : `${berry.head ?? berry.info.root} · ${berry.info.model}`}
            </Text>
          </View>
          <View style={styles.toggle}>
            {(["chat", "trace"] as const).map((value) => (
              <Pressable
                key={value}
                onPress={() => berry.setMode(value)}
                style={[styles.toggleOption, berry.mode === value && styles.toggleActive]}
              >
                <Text style={[styles.toggleText, berry.mode === value && styles.toggleTextActive]}>
                  {value === "chat" ? "Chat" : "Trace"}
                </Text>
              </Pressable>
            ))}
          </View>
          <View style={styles.pill}>
            <View style={[styles.dot, berry.online ? styles.dotOnline : styles.dotOffline]} />
            <Text style={styles.pillText}>{berry.online ? "online" : "offline"}</Text>
          </View>
        </View>
      </View>

      <Taskbar heads={berry.heads} shown={berry.head} onOpen={berry.openHead} />

      {berry.notice !== undefined && (
        <Pressable style={styles.notice} onPress={berry.dismissNotice}>
          <Text style={styles.noticeText} numberOfLines={2}>
            {berry.notice}
          </Text>
        </Pressable>
      )}

      <Split
        {...(pane.pane !== undefined && pane.wide
          ? {
              right: (
                <ScreenPane
                  item={pane.pane}
                  serverUrl={serverUrl}
                  onClose={pane.closePane}
                  onScreenEvent={berry.screenEvent}
                  onScreenFault={berry.screenFault}
                />
              ),
            }
          : {})}
        left={
          <KeyboardAvoidingView style={styles.body} behavior={Platform.OS === "ios" ? "padding" : undefined}>
            <ScrollView
              ref={scroll}
              style={styles.feed}
              contentContainerStyle={styles.feedContent}
              onScroll={onScroll}
              scrollEventThrottle={64}
              onContentSizeChange={() => {
                // Only new content chases the tail with animation. A
                // relayout (the pane opening or closing) changes the
                // content size too, and animating then is the scroll jerk
                // a live session reported.
                const animated = !pane.relayout.current
                pane.relayout.current = false
                if (followsTail.current) scroll.current?.scrollToEnd({ animated })
              }}
            >
              {berry.page === undefined ? (
                <View style={styles.empty}>
                  <ActivityIndicator color="#1d6ef2" />
                  <Text style={styles.emptyText}>{berry.online ? "Loading the trajectory" : "Connecting to berry"}</Text>
                </View>
              ) : berry.visible.length === 0 && !showTransient && !showProgress ? (
                <View style={styles.empty}>
                  <Text style={styles.emptyText}>No messages yet — say hello.</Text>
                </View>
              ) : (
                berry.visible.map(({ item, isPending }) =>
                  item.kind === "bubble" ? (
                    <BubbleView key={item.id} item={item} isPending={isPending} onSay={(text) => void berry.send(text)} />
                  ) : item.kind === "files" ? (
                    <FilesView key={item.id} item={item} isPending={isPending} onOpen={pane.setViewer} />
                  ) : item.kind === "screen" ? (
                    <ScreenView
                      key={item.id}
                      item={item}
                      isOpen={pane.pane?.block === item.block}
                      onToggle={pane.toggleScreen}
                      onAct={berry.screenEvent}
                    />
                  ) : (
                    <CardView key={item.id} item={item} />
                  ),
                )
              )}
              {showTransient && <TransientBubble transient={berry.transient} />}
              {showProgress && <ProgressLine label={activityLabel(berry.activity, berry.sending, berry.queued)} />}
            </ScrollView>

            <Composer
              ready={berry.info !== undefined}
              closed={berry.closed}
              busy={berry.busy}
              stopping={berry.stopping}
              onSend={berry.send}
              onStop={() => void berry.stop()}
            />
          </KeyboardAvoidingView>
        }
      />
      <AttachmentViewer
        item={pane.viewer}
        serverUrl={serverUrl}
        onClose={() => pane.setViewer(undefined)}
        onScreenEvent={berry.screenEvent}
        onScreenFault={berry.screenFault}
      />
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
  toggle: { flexDirection: "row", backgroundColor: "#eef1f5", borderRadius: 8, padding: 2 },
  toggleOption: { paddingHorizontal: 12, paddingVertical: 5, borderRadius: 6 },
  toggleActive: { backgroundColor: "#ffffff" },
  toggleText: { fontSize: 13, color: "#8a8f99" },
  toggleTextActive: { color: "#1c1f26", fontWeight: "600" },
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
