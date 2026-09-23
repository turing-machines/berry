import { Ionicons } from "@expo/vector-icons"
import { useContext, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"
import { Platform, Pressable, ScrollView, Text, View, type NativeScrollEvent, type NativeSyntheticEvent } from "react-native"
import type { MediaEntry } from "./presentation-types.ts"
import { Composer } from "./composer.tsx"
import { FeedRow } from "./rows.tsx"
import { DaySeparator } from "./day-separator.tsx"
import { doingWords, feedRows, streamRows, workStatus } from "./feed-rows.ts"
import { currentMessages } from "./feed-store.ts"
import { ActivityCall, ActivityNote } from "./activity-line.tsx"
import { Typing } from "./typing.tsx"
import { callCaptions } from "./call-captions.ts"
import { color, layout, themedStyles } from "./theme"
import type { MachineHandle } from "./use-machine.ts"
import { screenReport } from "./screen-report.ts"
import type { Report } from "../../../utils/card-state.ts"
import { MessageMenu, type MenuPoint } from "./message-menu.tsx"
import { writeClipboard } from "./clipboard"
import { ContentLayout } from "./content-layout"
import { useOutbox } from "./use-outbox"
import { FirstSession } from "./first-session"
import { CustomerContext, productEvent } from "./customer-panel"
import { attentive, subscribeAttention } from "./attention"
import { isReply } from "../../../server/wire.ts"

const TAIL_GAP = 64
/** Within this many points of the top, the page of older messages is asked for: the feed reads the line by pages. */
const TOP_REACH = 320
/** From Android 13 the system shows what was copied by itself, and asks an app not to say it a second time. */
const SYSTEM_SAYS_COPIED = Platform.OS === "android" && Number(Platform.Version) >= 33

export const ChatPane = ({ machine, onMedia, onScreen, onSession, onRecording, onActivity, onReportProblem, readOnly = false, stream = false, spoken = false, session = "root", topInset = 0 }: Readonly<{
  machine: MachineHandle
  /** Room at the top for controls that float over the feed. */
  topInset?: number
  /** A tap on the typing bubble opens what Berry is doing. */
  onActivity?(): void
  onReportProblem?(text: string): void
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
  const customer = useContext(CustomerContext)
  const captions = useSyncExternalStore(callCaptions.subscribe, callCaptions.snapshot)
  const live = captions.sessid === session ? captions : undefined
  const scroll = useRef<ScrollView>(null)
  // The feed opens at its end, where a conversation is, and shows itself once it stands there: no scrolling to watch.
  const following = useRef(machine.view?.anchor === undefined)
  const restoring = useRef(machine.view?.anchor !== undefined)
  const positions = useRef(new Map<string, number>())
  const lastOffset = useRef(0)
  // An older page joins the front of the feed: the content the person was reading keeps its place on the screen.
  const anchor = useRef<Readonly<{ height: number; y: number }>>(undefined)
  const viewport = useRef(0)
  const contentHeight = useRef(0)
  const [atTail, setAtTail] = useState(following.current)
  const [settled, setSettled] = useState(false)
  const [measuring, setMeasuring] = useState(0)
  const measure = useCallback(() => {
    setMeasuring(count => count + 1)
    let pending = true
    return () => { if (pending) { pending = false; setMeasuring(count => count - 1) } }
  }, [])
  const [composerHeight, setComposerHeight] = useState(readOnly ? 0 : 76)
  // One message's menu at a time, by the place it was pressed at, and a word said once the copy is made.
  const [menu, setMenu] = useState<Readonly<{ text: string; at: MenuPoint }>>()
  const [flash, setFlash] = useState<string>()
  const flashed = useRef<ReturnType<typeof setTimeout>>(undefined)
  const copy = useCallback((text: string): void => {
    setMenu(undefined)
    void writeClipboard(text).then(done => {
      if (done) productEvent(customer, "result_saved_or_shared")
      if (done && SYSTEM_SAYS_COPIED) return
      setFlash(done ? "Copied" : "Couldn't copy")
      clearTimeout(flashed.current)
      flashed.current = setTimeout(() => setFlash(undefined), 1400)
    })
  }, [customer])
  useEffect(() => () => clearTimeout(flashed.current), [])
  const holdAction = useCallback((text: string, at?: MenuPoint): void => { if (at === undefined) copy(text); else setMenu({ text, at }) }, [copy])
  // On the web the words of a message are selectable and the browser's own menu copies them, so Berry offers no Copy
  // of its own there and no menu at all where it has nothing else to offer (the person asked for the button gone,
  // 2026-09-22); the phone keeps the long press, its only way to a message's words.
  const onHold = Platform.OS === "web" && !onReportProblem ? undefined : holdAction
  const outbox = useOutbox(machine, !readOnly)
  const messages = useMemo(() => [...currentMessages(machine.conversation?.messages ?? [], machine.sessions, machine.recordings), ...outbox.messages], [machine.conversation?.messages, machine.sessions, machine.recordings, outbox.messages])
  const entries = useMemo(() => stream ? streamRows(messages, machine.busy) : feedRows(messages, new Date(), spoken), [messages, stream, spoken, machine.busy])
  const seenResult = useRef<string>(undefined)
  const latestReply = messages.findLast(message => isReply(message))?.address
  useEffect(() => {
    const seen = () => {
      if (!attentive() || !latestReply || seenResult.current === latestReply || !atTail) return
      seenResult.current = latestReply
      productEvent(customer, "result_seen")
    }
    seen()
    return subscribeAttention(seen)
  }, [latestReply, atTail, customer])
  useEffect(() => {
    const current = new Set(entries.map(entry => `${entry.kind}:${entry.id}`))
    for (const id of positions.current.keys()) if (!current.has(id)) positions.current.delete(id)
  }, [entries])
  const working = workStatus(messages, machine.busy)
  const answers = new Map<string, Report[]>()
  for (const message of messages) {
    const report = screenReport(message)
    if (report?.event !== undefined) answers.set(report.screen, [...(answers.get(report.screen) ?? []), { event: report.event, ...(report.set === undefined ? {} : { set: report.set }) }])
  }

  const settle = useRef<number | undefined>(undefined)
  const pin = useCallback(() => {
    if (settle.current !== undefined) cancelAnimationFrame(settle.current)
    settle.current = requestAnimationFrame(() => {
      if (viewport.current <= 0 || machine.conversation === undefined) return
      const saved = machine.view?.anchor
      const y = saved === undefined ? undefined : positions.current.get(saved.entry)
      if (restoring.current && saved !== undefined && y !== undefined) scroll.current?.scrollTo({ y: y + saved.offset, animated: false })
      else if (following.current) scroll.current?.scrollToEnd({ animated: false })
      if (contentHeight.current < viewport.current + TOP_REACH && machine.olderAvailable && machine.error === undefined) {
        reach.current(contentHeight.current, lastOffset.current)
        return
      }
      if (measuring === 0) setSettled(true)
    })
  }, [machine.conversation !== undefined, machine.olderAvailable, machine.loadingOlder, machine.error, machine.view, measuring])
  useEffect(() => () => { if (settle.current !== undefined) cancelAnimationFrame(settle.current) }, [])

  useEffect(pin, [messages.length, pin, composerHeight, live?.heard, live?.said])
  useEffect(() => { if (live !== undefined) callCaptions.recorded() }, [messages.length, live !== undefined])

  const reachOlder = (height: number, y: number): void => {
    if (!machine.olderAvailable || machine.loadingOlder || anchor.current !== undefined) return
    anchor.current = { height, y }
    void machine.older().finally(() => { requestAnimationFrame(() => { anchor.current = undefined }) })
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
    if (!settled || restoring.current) return
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent
    viewport.current = layoutMeasurement.height
    const tail = contentOffset.y + layoutMeasurement.height >= contentSize.height - 24
    const movedUp = contentOffset.y < lastOffset.current - 2
    lastOffset.current = contentOffset.y
    if (movedUp && !tail) following.current = false
    if (tail) following.current = true
    if (machine.view) {
      const placed = [...positions.current].sort((a, b) => a[1] - b[1])
      const entry = placed.findLast(([, y]) => y <= contentOffset.y) ?? placed[0]
      if (following.current) delete machine.view.anchor
      else if (entry !== undefined) machine.view.anchor = { entry: entry[0], offset: contentOffset.y - entry[1] }
    }
    setAtTail(following.current)
    if (contentOffset.y < TOP_REACH && !tail) reachOlder(contentSize.height, contentOffset.y)
  }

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
    <ContentLayout.Provider value={measure}><View style={styles.pane}>
      <ScrollView
        ref={scroll}
        style={{ opacity: settled || machine.conversation === undefined ? 1 : 0 }}
        contentContainerStyle={[styles.feed, { paddingTop: 26 + topInset, paddingBottom: composerHeight + TAIL_GAP }]}
        onContentSizeChange={onContentSizeChange}
        onLayout={event => { viewport.current = event.nativeEvent.layout.height; pin() }}
        onScroll={onScroll}
        onScrollBeginDrag={() => { restoring.current = false }}
        onTouchStart={() => { restoring.current = false }}
        scrollEventThrottle={32}
      >
        {machine.conversation === undefined && <Text style={styles.empty}>Connecting to your agent…</Text>}
        {machine.conversation !== undefined && messages.length === 0 && (!readOnly && session === "root" && !machine.busy
          ? <FirstSession /> : <Text style={styles.empty}>No messages yet.</Text>)}
        {entries.map(entry => <View key={`${entry.kind}:${entry.kind === "message" ? entry.message.inputId ?? entry.id : entry.id}`} onLayout={event => {
          positions.current.set(`${entry.kind}:${entry.id}`, event.nativeEvent.layout.y)
          if (restoring.current) pin()
        }}>
          {entry.kind === "day"
            ? <DaySeparator label={entry.label} />
            : entry.kind === "call" ? <ActivityCall line={entry} expanded={machine.view?.expanded} />
            : entry.kind === "note" ? <ActivityNote text={entry.text} />
            : <FeedRow id={entry.message.inputId ?? entry.id} message={entry.message} delivery={outbox.delivery(entry.message.inputId ?? "")} {...(entry.time === undefined ? {} : { time: entry.time })} source={outbox.source} sound={machine.recordingSound} linkPreview={machine.linkPreview} onMedia={outbox.delivery(entry.message.inputId ?? "") ? () => {} : onMedia} onScreen={openScreen} {...(onSession === undefined ? {} : { onSession: openSession })} {...(onRecording === undefined ? {} : { onRecording })} answers={answers.get(entry.message.address ?? "") ?? []} onReport={(address, report) => { void machine.report(address, report) }} onSeal={machine.putSecret} spoken={spoken} onHold={onHold} />}
        </View>)}
        {live !== undefined && live.heard !== "" && <View style={styles.heard}><Text style={styles.heardText}>{live.heard}</Text></View>}
        {live !== undefined && live.said !== "" && <View style={styles.said}><Text style={styles.saidText}>{live.said}</Text></View>}
        {working !== undefined && (stream ? <View style={styles.typing} accessibilityLiveRegion="polite"><Text style={styles.progress}>{doingWords({ busy: machine.busy, doing: machine.sessions.find(held => held.sessid === session)?.doing })}</Text></View> : onActivity === undefined ? <Typing />
          : <Pressable accessibilityRole="button" accessibilityLabel="What Berry is doing" onPress={onActivity} style={styles.typing}><Typing /></Pressable>)}
        {machine.error?.kind === "request" && <View style={styles.trouble} accessibilityRole="alert">
          <Text style={styles.troubleText}>{machine.error.message}</Text>
        </View>}
        {machine.failure !== undefined && <View style={styles.trouble} accessibilityRole="alert">
          <Text style={styles.troubleText}>{troubleWords(machine.failure)}</Text>
          {!readOnly && <Pressable accessibilityRole="button" accessibilityLabel="Try again" disabled={machine.control !== undefined || machine.busy} accessibilityState={{ disabled: machine.control !== undefined || machine.busy }} onPress={() => void machine.resume()} style={styles.troubleAction}><Text style={styles.troubleActionText}>{machine.control === "resume" ? "Continuing…" : "Try again"}</Text></Pressable>}
        </View>}
        {machine.controlNotice && <Text accessibilityLiveRegion="polite" style={styles.progress}>{machine.controlNotice}</Text>}
      </ScrollView>
      {machine.loadingOlder && <View style={[styles.loading, { top: topInset + 8 }]} pointerEvents="none"><Text style={styles.loadingText}>Loading earlier messages…</Text></View>}
      {!atTail && (
        <Pressable accessibilityLabel="Jump to latest" onPress={() => {
          following.current = true
          restoring.current = false
          if (machine.view) delete machine.view.anchor
          setAtTail(true)
          scroll.current?.scrollToEnd({ animated: true })
        }} style={[styles.jump, { bottom: composerHeight + 10 }]}>
          <Ionicons name="arrow-down" size={15} color={color.ink} />
        </Pressable>
      )}
      {flash !== undefined && <View style={[styles.loading, { bottom: composerHeight + 52 }]} pointerEvents="none" aria-live="polite"><Text style={styles.flashText}>{flash}</Text></View>}
      {menu !== undefined && <MessageMenu at={menu.at} onClose={() => setMenu(undefined)} actions={[...(Platform.OS === "web" ? [] : [{ label: "Copy", icon: "copy-outline" as const, run: () => copy(menu.text) }]), ...(onReportProblem ? [{ label: "Report a problem", icon: "flag-outline" as const, run: () => { onReportProblem(menu.text); setMenu(undefined) } }] : []), ...(customer ? [{ label: "This was useful", icon: "thumbs-up-outline" as const, run: () => { productEvent(customer, "useful_result_marked"); setMenu(undefined) } }] : [])]} />}
      {!readOnly && <Composer busy={machine.busy} stopping={machine.control === "stop"} onStop={() => machine.interrupt()} onHeight={setComposerHeight} />}
    </View></ContentLayout.Provider>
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
  progress: { color: color.inkMuted, fontSize: 13, paddingVertical: 8 },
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
