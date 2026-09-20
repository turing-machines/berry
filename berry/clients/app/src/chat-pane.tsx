import { Ionicons } from "@expo/vector-icons"
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"
import { Platform, Pressable, ScrollView, Text, View, type NativeScrollEvent, type NativeSyntheticEvent } from "react-native"
import type { MediaEntry } from "./presentation-types.ts"
import { Composer } from "./composer.tsx"
import { FeedRow } from "./rows.tsx"
import { DaySeparator } from "./day-separator.tsx"
import { feedRows, streamRows, workStatus } from "./feed-rows.ts"
import { ActivityCall, ActivityNote } from "./activity-line.tsx"
import { Typing } from "./typing.tsx"
import { callCaptions } from "./call-captions.ts"
import { color, layout, themedStyles } from "./theme"
import type { MachineHandle } from "./use-machine.ts"
import type { WireJson, WireMessage } from "../../../server/wire.ts"
import { screenReport } from "./screen-report.ts"
import { MessageMenu, type MenuPoint } from "./message-menu.tsx"
import { writeClipboard } from "./clipboard"

const TAIL_GAP = 64
/** Within this many points of the top, the page of older messages is asked for: the feed reads the line by pages. */
const TOP_REACH = 320
/** From Android 13 the system shows what was copied by itself, and asks an app not to say it a second time. */
const SYSTEM_SAYS_COPIED = Platform.OS === "android" && Number(Platform.Version) >= 33

export const ChatPane = ({ machine, onMedia, onScreen, onSession, onRecording, onActivity, readOnly = false, stream = false, spoken = false, session = "root", topInset = 0 }: Readonly<{
  machine: MachineHandle
  /** Room at the top for controls that float over the feed. */
  topInset?: number
  /** A tap on the typing bubble opens what Berry is doing. */
  onActivity?(): void
  onMedia(entries: readonly MediaEntry[], index: number): void
  onScreen(address: string): void
  onSession?(sessid: string): void
  onRecording?(id: string): void
  readOnly?: boolean
  /** A session's own pane shows its work between its words: a line per thing it did. The chat's feed never does. */
  stream?: boolean
  /** A call's transcript: every word Berry said was said aloud, beside a tool call too, so every one stands. */
  spoken?: boolean
  session?: string
}>) => {
  // A call's transcript shows what is heard and said at once; the record's rows take the captions' place.
  const captions = useSyncExternalStore(callCaptions.subscribe, callCaptions.snapshot)
  const live = captions.sessid === session ? captions : undefined
  const scroll = useRef<ScrollView>(null)
  // The feed opens at its end, where a conversation is, and shows itself once it stands there: no scrolling to watch.
  const following = useRef(true)
  const lastOffset = useRef(0)
  // An older page joins the front of the feed: the content the person was reading keeps its place on the screen.
  const anchor = useRef<Readonly<{ height: number; y: number }>>(undefined)
  const viewport = useRef(0)
  const contentHeight = useRef(0)
  const [atTail, setAtTail] = useState(true)
  const [settled, setSettled] = useState(false)
  const [composerHeight, setComposerHeight] = useState(readOnly ? 0 : 76)
  // One message's menu at a time, by the place it was pressed at, and a word said once the copy is made.
  const [menu, setMenu] = useState<Readonly<{ text: string; at: MenuPoint }>>()
  const [flash, setFlash] = useState<string>()
  const flashed = useRef<ReturnType<typeof setTimeout>>(undefined)
  const copy = useCallback((text: string): void => {
    setMenu(undefined)
    void writeClipboard(text).then(done => {
      if (done && SYSTEM_SAYS_COPIED) return
      setFlash(done ? "Copied" : "Couldn't copy")
      clearTimeout(flashed.current)
      flashed.current = setTimeout(() => setFlash(undefined), 1400)
    })
  }, [])
  useEffect(() => () => clearTimeout(flashed.current), [])
  const onHold = useCallback((text: string, at?: MenuPoint): void => { if (at === undefined) copy(text); else setMenu({ text, at }) }, [copy])
  const messages = machine.conversation?.messages ?? []
  const entries = useMemo(() => stream ? streamRows(messages, machine.busy) : feedRows(messages, new Date(), spoken), [messages, stream, spoken, machine.busy])
  const working = workStatus(messages, machine.busy)
  const answers = new Map<string, WireJson[]>()
  for (const message of messages) {
    const report = screenReport(message)
    if (report?.event !== undefined) answers.set(report.screen, [...(answers.get(report.screen) ?? []), report.event])
  }

  const settle = useRef<ReturnType<typeof setTimeout>>(undefined)
  const pin = useCallback(() => {
    const toEnd = (): void => { if (following.current) scroll.current?.scrollToEnd({ animated: false }) }
    toEnd()
    // The viewport settles after the content: the composer takes its height, fonts land; the end is asked again once
    // the frame is laid out, and the feed shows itself standing there.
    clearTimeout(settle.current)
    settle.current = setTimeout(() => {
      toEnd()
      if (machine.conversation !== undefined) setSettled(true)
      // A window shorter than the screen leaves nothing to scroll: the older page is asked for until the screen is full.
      if (contentHeight.current < viewport.current + TOP_REACH) reach.current(contentHeight.current, lastOffset.current)
    }, 120)
  }, [machine.conversation !== undefined])
  useEffect(() => () => clearTimeout(settle.current), [])

  useEffect(pin, [messages.length, pin, composerHeight, live?.heard, live?.said])
  useEffect(() => { if (live !== undefined) callCaptions.recorded() }, [messages.length, live !== undefined])

  const reachOlder = (height: number, y: number): void => {
    if (!machine.olderAvailable || machine.loadingOlder || anchor.current !== undefined) return
    anchor.current = { height, y }
    void machine.older().finally(() => { setTimeout(() => { anchor.current = undefined }, 300) })
  }
  const reach = useRef(reachOlder)
  reach.current = reachOlder
  const onContentSizeChange = (_width: number, height: number): void => {
    contentHeight.current = height
    const held = anchor.current
    if (held !== undefined && height !== held.height) {
      anchor.current = undefined
      if (!following.current) scroll.current?.scrollTo({ y: held.y + (height - held.height), animated: false })
    }
    pin()
  }

  const onScroll = (event: NativeSyntheticEvent<NativeScrollEvent>): void => {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent
    viewport.current = layoutMeasurement.height
    const tail = contentOffset.y + layoutMeasurement.height >= contentSize.height - 24
    const movedUp = contentOffset.y < lastOffset.current - 2
    lastOffset.current = contentOffset.y
    if (movedUp && !tail) following.current = false
    if (tail) following.current = true
    setAtTail(following.current)
    if (contentOffset.y < TOP_REACH && !tail) reachOlder(contentSize.height, contentOffset.y)
  }

  // A launch row says what its session is now, not what it was when the row was read: the machine's list stands over
  // the feed's copy (desktop 2026-09-18: two ended tasks stood as Working, since the feed only grows at its end).
  const liveSessions = useMemo(() => new Map(machine.sessions.map(session => [session.sessid, session])), [machine.sessions])
  const current = (message: WireMessage): WireMessage => message.session === undefined ? message : { ...message, session: liveSessions.get(message.session.sessid) ?? message.session }
  const openScreen = (prefix: string): void => {
    const addresses = machine.conversation?.addresses.filter(address => address.startsWith(prefix)) ?? []
    if (addresses.length === 1) onScreen(addresses[0]!)
  }
  // A thread link is spelled as the window spells it; the sessions this feed holds complete it.
  const openSession = (spelling: string): void => {
    const held = messages.flatMap(message => message.session !== undefined && message.session.sessid.startsWith(spelling) ? [message.session.sessid] : [])
    onSession?.(held[0] ?? spelling)
  }
  return (
    <View style={styles.pane}>
      <ScrollView
        ref={scroll}
        style={{ opacity: settled ? 1 : 0 }}
        contentContainerStyle={[styles.feed, { paddingTop: 26 + topInset, paddingBottom: composerHeight + TAIL_GAP }]}
        onContentSizeChange={onContentSizeChange}
        onLayout={event => { viewport.current = event.nativeEvent.layout.height; pin() }}
        onScroll={onScroll}
        scrollEventThrottle={32}
      >
        {machine.conversation === undefined && machine.error === undefined && <Text style={styles.empty}>Connecting to the machine…</Text>}
        {machine.conversation !== undefined && messages.length === 0 && <Text style={styles.empty}>The machine is ready.</Text>}
        {entries.map(entry => <View key={`${entry.kind}:${entry.id}`} onLayout={pin}>
          {entry.kind === "day"
            ? <DaySeparator label={entry.label} />
            : entry.kind === "call" ? <ActivityCall line={entry} />
            : entry.kind === "note" ? <ActivityNote text={entry.text} />
            : <FeedRow id={entry.id} message={current(entry.message)} {...(entry.time === undefined ? {} : { time: entry.time })} source={machine.data} linkPreview={machine.linkPreview} onMedia={onMedia} onScreen={openScreen} {...(onSession === undefined ? {} : { onSession: openSession })} {...(onRecording === undefined ? {} : { onRecording })} answers={answers.get(entry.message.address ?? "") ?? []} onReport={(address, event) => { void machine.report(address, event) }} spoken={spoken} onHold={onHold} />}
        </View>)}
        {live !== undefined && live.heard !== "" && <View style={styles.heard}><Text style={styles.heardText}>{live.heard}</Text></View>}
        {live !== undefined && live.said !== "" && <View style={styles.said}><Text style={styles.saidText}>{live.said}</Text></View>}
        {working !== undefined && (onActivity === undefined ? <Typing />
          : <Pressable accessibilityRole="button" accessibilityLabel="What Berry is doing" onPress={onActivity} style={styles.typing}><Typing /></Pressable>)}
        {machine.error !== undefined && <View style={styles.trouble} accessibilityRole="alert">
          <Text style={styles.troubleText}>{troubleWords(machine.error)}</Text>
          {!readOnly && <Pressable accessibilityRole="button" accessibilityLabel="Try again" onPress={() => void machine.resume()} style={styles.troubleAction}><Text style={styles.troubleActionText}>Try again</Text></Pressable>}
        </View>}
      </ScrollView>
      {machine.loadingOlder && <View style={[styles.loading, { top: topInset + 8 }]} pointerEvents="none"><Text style={styles.loadingText}>Loading earlier messages…</Text></View>}
      {!atTail && (
        <Pressable accessibilityLabel="Jump to latest" onPress={() => {
          following.current = true
          setAtTail(true)
          scroll.current?.scrollToEnd({ animated: true })
        }} style={[styles.jump, { bottom: composerHeight + 10 }]}>
          <Ionicons name="arrow-down" size={15} color={color.ink} />
        </Pressable>
      )}
      {flash !== undefined && <View style={[styles.loading, { bottom: composerHeight + 52 }]} pointerEvents="none" aria-live="polite"><Text style={styles.flashText}>{flash}</Text></View>}
      {menu !== undefined && <MessageMenu at={menu.at} onClose={() => setMenu(undefined)} actions={[{ label: "Copy", icon: "copy-outline", run: () => copy(menu.text) }]} />}
      {!readOnly && <Composer busy={machine.busy} onSend={machine.send} onStop={() => machine.interrupt()} onHeight={setComposerHeight} />}
    </View>
  )
}

/** What a person reads when a reply could not be finished: a sentence, never a code. The reason stays in the machine details. */
export const troubleWords = (reason: string): string =>
  /^The AI service/.test(reason) ? reason
    : /^recording_absent\b/.test(reason) ? "This recording is not on this Berry. Open one from the Berry card."
    : "Berry couldn't finish that reply. Give it another try in a moment."

const styles = themedStyles(() => ({
  pane: { flex: 1, minWidth: 0, backgroundColor: color.ground },
  feed: { width: "100%", maxWidth: layout.contentMaxWidth, alignSelf: "center", paddingHorizontal: 18, gap: 10 },
  empty: { color: color.inkMuted, fontSize: 13, textAlign: "center", paddingTop: 36 },
  typing: { alignSelf: "flex-start" },
  heard: { maxWidth: "100%", minWidth: 0, alignSelf: "flex-end", backgroundColor: color.bubbleOut, opacity: 0.72, borderRadius: 18, borderBottomRightRadius: 5, paddingHorizontal: 14, paddingVertical: 9 },
  heardText: { color: color.bubbleOutInk, fontSize: 15, lineHeight: 21 },
  said: { maxWidth: "100%", minWidth: 0, alignSelf: "flex-start", backgroundColor: color.bubbleIn, opacity: 0.72, borderRadius: 18, borderBottomLeftRadius: 5, paddingHorizontal: 14, paddingVertical: 9 },
  saidText: { color: color.bubbleInInk, fontSize: 15, lineHeight: 21 },
  trouble: { alignSelf: "flex-start", maxWidth: "92%", flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10, backgroundColor: color.noticeBg, borderWidth: 1, borderColor: color.noticeEdge, borderRadius: 16, borderBottomLeftRadius: 5, paddingHorizontal: 14, paddingVertical: 9 },
  troubleText: { flexShrink: 1, color: color.noticeText, fontSize: 14, lineHeight: 20 },
  troubleAction: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 14, backgroundColor: color.surface },
  troubleActionText: { color: color.accent, fontSize: 13, fontWeight: "600" },
  jump: { position: "absolute", alignSelf: "center", width: 32, height: 32, borderRadius: 16, alignItems: "center", justifyContent: "center", backgroundColor: color.surface, borderWidth: 1, borderColor: color.border, boxShadow: `0 3px 10px ${color.shadowSoft}` },
  loading: { position: "absolute", alignSelf: "center", paddingHorizontal: 12, paddingVertical: 5, borderRadius: 12, backgroundColor: color.surface, borderWidth: 1, borderColor: color.border },
  loadingText: { color: color.inkMuted, fontSize: 12 },
  flashText: { color: color.ink, fontSize: 12, fontWeight: "600" },
}))
