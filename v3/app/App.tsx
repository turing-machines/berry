import { Ionicons } from "@expo/vector-icons"
import { StatusBar } from "expo-status-bar"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type TextInputKeyPressEvent,
} from "react-native"

import type { Activity, PickedFile, Transient } from "./src/use-berry"
import type { HeadEntry } from "./src/api"
import { useBerry } from "./src/use-berry"
import { faceOf, type AttachmentRef, type Bubble, type Card, type Files, type Screen } from "./src/feed"
import { AttachmentGrid, AttachmentViewer } from "./src/attachments"
import { ScreenPane } from "./src/screen-pane"
import { SpecCard } from "./src/spec-view"
import { readMessage, writesNothing, type SpecAction } from "./src/spec.ts"
import { Split } from "./src/split"

const serverUrl = process.env.EXPO_PUBLIC_BERRY_URL ?? "http://127.0.0.1:4626"

const BubbleView = ({
  item,
  isPending,
  onOpen,
}: {
  item: Bubble
  isPending: boolean
  onOpen: (attachment: AttachmentRef) => void
}) => (
  <View
    style={[styles.bubble, item.role === "user" ? styles.bubbleUser : styles.bubbleAssistant, isPending && styles.bubblePending]}
  >
    {item.text !== "" && (
      <Text selectable style={item.role === "user" ? styles.bubbleUserText : styles.bubbleText}>
        {item.text}
      </Text>
    )}
    {item.attachments.length > 0 && <AttachmentGrid items={item.attachments} serverUrl={serverUrl} onOpen={onOpen} />}
    {item.extras.map((extra, index) => (
      <Text selectable key={index} style={[styles.mono, item.role === "user" && styles.monoOnAccent]}>
        {extra}
      </Text>
    ))}
  </View>
)

/** Agent artifacts ride the assistant side as a plain tile row. */
const FilesView = ({ item, onOpen }: { item: Files; onOpen: (attachment: AttachmentRef) => void }) => (
  <View style={[styles.bubble, styles.bubbleAssistant]}>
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
const Taskbar = ({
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
const ScreenView = ({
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
  return (
    <Pressable
      style={[styles.screenChip, isOpen && styles.screenChipOpen]}
      onPress={() => onToggle(page)}
      accessibilityLabel={`${isOpen ? "Close" : "Open"} the screen ${page.label}`}
    >
      <Ionicons name="globe-outline" size={18} color="#1d6ef2" />
      <View style={styles.screenChipMeta}>
        <Text style={styles.screenChipTitle} numberOfLines={1}>
          Screen
        </Text>
        <Text style={styles.screenChipSub} numberOfLines={1}>
          {isOpen ? "shown in the pane · tap to close" : "tap to open"}
        </Text>
      </View>
      <Ionicons name={isOpen ? "close" : "chevron-forward"} size={16} color="#5b6270" />
    </Pressable>
  )
}

const CardView = ({ item }: { item: Card }) => (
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

/** The streamed text of the pass in flight: a cursor while deltas arrive, a
 * settled bubble once the machine moved on to its tools. */
/**
 * The pass in flight. An interface being written is announced, never
 * streamed as source: its JSON would scroll past and then snap away when
 * the card takes its place.
 */
const TransientBubble = ({ transient }: { transient: Transient }) => {
  // The SAME reading the settled feed uses, so the message keeps its
  // layout when the block lands: words, interface, words — in order.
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

const activityLabel = (activity: Activity, sending: boolean, queued: number): string => {
  if (activity.phase === "tool") return `${activity.tool ?? "tool"} · running…`
  // Thinking is not hanging: a pass that reasons for minutes before writing
  // a word says so, instead of showing the same spinner as a dead call.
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
const ProgressLine = ({ label }: { label: string }) => (
  <View style={styles.progress}>
    <ActivityIndicator size="small" color="#8a8f99" />
    <Text style={styles.progressText} numberOfLines={1}>
      {label}
    </Text>
  </View>
)

const INPUT_MIN_HEIGHT = 62
const INPUT_MAX_HEIGHT = 148

/** A draft attachment: picked, shown as a removable chip, sent with the
 * message — nothing leaves the composer until the user sends. */
type DraftFile = Readonly<{ id: number; file: PickedFile }>

export default function App() {
  const berry = useBerry(serverUrl)
  const [draft, setDraft] = useState("")
  const [drafted, setDrafted] = useState<readonly DraftFile[]>([])
  const [inputHeight, setInputHeight] = useState(INPUT_MIN_HEIGHT)
  const [viewer, setViewer] = useState<AttachmentRef>()
  const [pane, setPane] = useState<AttachmentRef>()
  /** The newest screen this surface has already reacted to. A screen takes
   * the pane ONCE, when it arrives; after that the pane belongs to the
   * user — otherwise every render re-asserts the newest one and an older
   * chip can never hold the pane it was pressed for. */
  const greeted = useRef<string | undefined>(undefined)
  const scroll = useRef<ScrollView>(null)
  const followsTail = useRef(true)
  const draftSequence = useRef(0)
  /** Set while a relayout is in flight (the pane opening or closing): the
   * content-size change it causes must not animate the tail-follow. */
  const relayout = useRef(false)
  // The pane composes beside the chat only where both fit; off wide glass a
  // screen opens in the full-screen viewer instead.
  const wide = useWindowDimensions().width >= 1000 && Platform.OS === "web"

  const openScreen = useCallback(
    (item: AttachmentRef) => {
      if (wide) {
        relayout.current = true
        setPane(item)
      } else setViewer(item)
    },
    [wide],
  )

  const closePane = useCallback(() => {
    relayout.current = true
    setPane(undefined)
  }, [])

  /** The chip is a toggle: pressing the screen already standing in the pane
   * puts it away — the same gesture, both directions. */
  const toggleScreen = useCallback(
    (item: AttachmentRef) => {
      if (pane?.block === item.block) closePane()
      else openScreen(item)
    },
    [closePane, openScreen, pane],
  )

  // The screen this Head wears: its pin, else the newest it holds —
  // derived from the page itself, independent of what the feed displays.
  const newestScreen = useMemo(() => (berry.page === undefined ? undefined : faceOf(berry.page)), [berry.page])

  useEffect(() => {
    if (newestScreen === undefined || greeted.current === newestScreen.block) return
    // A screen that just arrived takes the pane by itself, once. Marking it
    // greeted before anything else keeps every later render — a close, an
    // older chip pressed, a resize — the user's to decide.
    greeted.current = newestScreen.block
    if (!wide) return
    relayout.current = pane === undefined
    setPane(newestScreen)
  }, [newestScreen, pane, wide])

  const onScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent
    followsTail.current = contentSize.height - layoutMeasurement.height - contentOffset.y < 80
  }, [])

  const submit = useCallback(async () => {
    const text = draft
    const files = drafted
    setDraft("")
    setDrafted([])
    setInputHeight(INPUT_MIN_HEIGHT)
    if (!(await berry.send(text, files.map((entry) => entry.file)))) {
      // A failed send returns the whole draft to the composer.
      setDraft(text)
      setDrafted(files)
    }
  }, [berry, draft, drafted])

  // Enter sends, Shift+Enter breaks the line (web); native keyboards keep
  // the return key as a line break in a multiline field.
  const onKeyPress = useCallback(
    (event: TextInputKeyPressEvent) => {
      if (Platform.OS !== "web") return
      const native = event.nativeEvent as { key: string; shiftKey?: boolean }
      if (native.key === "Enter" && native.shiftKey !== true) {
        event.preventDefault?.()
        void submit()
      }
    },
    [submit],
  )

  const pickFiles = useCallback(() => {
    if (Platform.OS !== "web") return
    const input = document.createElement("input")
    input.type = "file"
    input.multiple = true
    input.onchange = () => {
      const picked = Array.from(input.files ?? []).map((file): DraftFile => ({ id: (draftSequence.current += 1), file }))
      if (picked.length > 0) setDrafted((prior) => [...prior, ...picked])
    }
    input.click()
  }, [])

  const removeDrafted = useCallback((id: number) => {
    setDrafted((prior) => prior.filter((entry) => entry.id !== id))
  }, [])

  const showTransient = berry.transient.text !== ""
  // The progress line stays for the whole busy span: the cursor freezing
  // while the model streams tool arguments is not the end of the step. But
  // it yields to the more specific truth — a pass that is writing an
  // interface says so once, not twice beside a generic spinner.
  const building = showTransient && readMessage(berry.transient.text).building
  const showProgress = berry.busy && !building
  // One action button: Stop while the step runs and the draft is empty;
  // typing or attaching switches it to Send, clearing switches back.
  const hasDraft = draft.trim() !== "" || drafted.length > 0
  const stopMode = berry.busy && !hasDraft
  const canSend = hasDraft && berry.info !== undefined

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
        {...(pane !== undefined && wide
          ? { right: <ScreenPane
              item={pane}
              serverUrl={serverUrl}
              onClose={closePane}
              onScreenEvent={berry.screenEvent}
              onScreenFault={berry.screenFault}
            /> }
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
            // Only new content chases the tail with animation. A relayout
            // (the pane opening or closing) changes the content size too,
            // and animating then is the scroll jerk a live session reported.
            const animated = !relayout.current
            relayout.current = false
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
                <BubbleView key={item.id} item={item} isPending={isPending} onOpen={setViewer} />
              ) : item.kind === "files" ? (
                <FilesView key={item.id} item={item} onOpen={setViewer} />
              ) : item.kind === "screen" ? (
                <ScreenView
                  key={item.id}
                  item={item}
                  isOpen={pane?.block === item.block}
                  onToggle={toggleScreen}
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

        {berry.closed ? (
          <View style={styles.composer}>
            <Text style={styles.closedText}>This head is closed.</Text>
          </View>
        ) : (
          <View style={styles.composer}>
            {drafted.length > 0 && (
              <View style={styles.draftRow}>
                {drafted.map((entry) => (
                  <View key={entry.id} style={styles.draftChip}>
                    <Ionicons name="document-outline" size={14} color="#5b6270" />
                    <Text style={styles.draftChipText} numberOfLines={1}>
                      {entry.file.name}
                    </Text>
                    <Pressable
                      accessibilityLabel={`Remove ${entry.file.name}`}
                      style={styles.draftChipRemove}
                      onPress={() => removeDrafted(entry.id)}
                    >
                      <Ionicons name="close" size={14} color="#5b6270" />
                    </Pressable>
                  </View>
                ))}
              </View>
            )}
            <View style={styles.composerInner}>
              <Pressable
                accessibilityLabel="Attach files"
                style={[styles.attachButton, berry.info === undefined && styles.actionDisabled]}
                onPress={pickFiles}
                disabled={berry.info === undefined}
              >
                <Ionicons name="add" size={22} color="#5b6270" />
              </Pressable>
              <TextInput
                style={[styles.input, { height: inputHeight }]}
                value={draft}
                onChangeText={(text) => {
                  setDraft(text)
                  if (text === "") setInputHeight(INPUT_MIN_HEIGHT)
                }}
                onKeyPress={onKeyPress}
                onContentSizeChange={(event) => {
                  // contentSize already includes padding; adding to it loops
                  // the field up to the cap.
                  const content = event.nativeEvent.contentSize.height
                  setInputHeight(Math.min(INPUT_MAX_HEIGHT, Math.max(INPUT_MIN_HEIGHT, content)))
                }}
                multiline
                placeholder={berry.info === undefined ? "Waiting for the server…" : "Message berry"}
                placeholderTextColor="#98a0ac"
                editable={berry.info !== undefined}
              />
              {stopMode ? (
                <Pressable
                  accessibilityLabel="Stop"
                  style={[styles.actionButton, styles.stopAction]}
                  onPress={() => void berry.stop()}
                  disabled={berry.stopping}
                >
                  {berry.stopping ? (
                    <ActivityIndicator size="small" color="#ffffff" />
                  ) : (
                    <Ionicons name="stop" size={18} color="#ffffff" />
                  )}
                </Pressable>
              ) : (
                <Pressable
                  accessibilityLabel="Send"
                  style={[styles.actionButton, !canSend && styles.actionDisabled]}
                  onPress={() => void submit()}
                  disabled={!canSend}
                >
                  <Ionicons name="arrow-up" size={20} color="#ffffff" />
                </Pressable>
              )}
            </View>
          </View>
        )}
      </KeyboardAvoidingView>
        }
      />
      <AttachmentViewer
        item={viewer}
        serverUrl={serverUrl}
        onClose={() => setViewer(undefined)}
        onScreenEvent={berry.screenEvent}
        onScreenFault={berry.screenFault}
      />
    </SafeAreaView>
  )
}

const MONO = Platform.select({ ios: "Menlo", android: "monospace", default: "ui-monospace, Menlo, monospace" })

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
  screenChipPending: { opacity: 0.6 },
  screenChipOpen: { borderColor: "#1d6ef2" },
  screenChipMeta: { flex: 1 },
  screenChipTitle: { fontSize: 13, fontWeight: "600", color: "#30343c" },
  screenChipSub: { fontSize: 11, color: "#5b6270" },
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
  bubbleText: { color: "#1c1f26", fontSize: 15, lineHeight: 21 },
  bubbleUserText: { color: "#ffffff", fontSize: 15, lineHeight: 21 },
  mono: { fontFamily: MONO, fontSize: 12, lineHeight: 17, color: "#5b6270" },
  monoOnAccent: { color: "#d7e5ff" },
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
  composer: {
    borderTopWidth: 1,
    borderTopColor: "#e3e7ee",
    backgroundColor: "#ffffff",
  },
  composerInner: {
    width: "100%",
    maxWidth: 760,
    alignSelf: "center",
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  draftRow: {
    width: "100%",
    maxWidth: 760,
    alignSelf: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    paddingHorizontal: 16,
    paddingTop: 10,
  },
  draftChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: "#eef1f5",
    borderRadius: 999,
    paddingLeft: 10,
    paddingRight: 4,
    paddingVertical: 4,
    maxWidth: 240,
  },
  draftChipText: { fontSize: 13, color: "#1c1f26", flexShrink: 1 },
  draftChipRemove: {
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
  },
  closedText: {
    width: "100%",
    maxWidth: 760,
    alignSelf: "center",
    paddingHorizontal: 16,
    paddingVertical: 14,
    color: "#8a8f99",
    fontSize: 14,
  },
  input: {
    flex: 1,
    fontSize: 15,
    lineHeight: 21,
    color: "#1c1f26",
    paddingHorizontal: 14,
    paddingVertical: 10,
    backgroundColor: "#f2f4f7",
    borderRadius: 14,
  },
  attachButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: "#eef1f5",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 11,
  },
  actionButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: "#1d6ef2",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 11,
  },
  stopAction: { backgroundColor: "#c94f3f" },
  actionDisabled: { opacity: 0.4 },
})
