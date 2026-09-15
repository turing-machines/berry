import { Ionicons } from "@expo/vector-icons"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Pressable, ScrollView, Text, View, type NativeScrollEvent, type NativeSyntheticEvent } from "react-native"
import type { MediaEntry } from "./presentation-types.ts"
import { useWorkspacePresentation } from "./presentation-context.tsx"
import { Composer } from "./composer.tsx"
import { FeedRow } from "./rows.tsx"
import { feedRows, workStatus } from "./feed-rows.ts"
import { Typing } from "./typing.tsx"
import { color, layout, themedStyles } from "./theme"
import type { MachineHandle } from "./use-machine.ts"
import type { WireJson } from "../../../server/wire.ts"
import { screenReport } from "./screen-report.ts"

const TAIL_GAP = 64

export const ChatPane = ({ machine, onMedia, onScreen, onSession, readOnly = false, session = "root" }: Readonly<{
  machine: MachineHandle
  onMedia(entries: readonly MediaEntry[], index: number): void
  onScreen(address: string): void
  onSession?(sessid: string): void
  readOnly?: boolean
  session?: string
}>) => {
  const presentation = useWorkspacePresentation()
  const anchor = useRef(presentation?.snapshot().scroll[session] ?? null)
  const positions = useRef(new Map<string, number>())
  const restored = useRef(false)
  const scroll = useRef<ScrollView>(null)
  const following = useRef(anchor.current === null)
  const lastOffset = useRef(0)
  const [atTail, setAtTail] = useState(true)
  const [composerHeight, setComposerHeight] = useState(readOnly ? 0 : 76)
  const messages = machine.conversation?.messages ?? []
  const entries = useMemo(() => feedRows(messages), [messages])
  const working = workStatus(messages, machine.busy)
  const available = useRef(new Set<string>())
  available.current = new Set(entries.map(entry => entry.id))
  const answers = new Map<string, WireJson[]>()
  for (const message of messages) {
    const report = screenReport(message)
    if (report?.event !== undefined) answers.set(report.screen, [...(answers.get(report.screen) ?? []), report.event])
  }

  const pin = useCallback(() => {
    if (!restored.current && presentation?.snapshot().ready) {
      anchor.current = presentation.snapshot().scroll[session] ?? null
      following.current = anchor.current === null
      if (anchor.current) {
        if (available.current.size && !available.current.has(anchor.current.entry)) { anchor.current = null; following.current = true }
      }
      if (anchor.current) {
        const y = positions.current.get(anchor.current.entry)
        if (y === undefined) return
        scroll.current?.scrollTo({ y: Math.max(0, y + anchor.current.offset), animated: false })
        setAtTail(false)
      }
      restored.current = true
    }
    if (following.current) scroll.current?.scrollToEnd({ animated: false })
  }, [presentation, session])

  useEffect(pin, [messages.length, pin, presentation?.snapshot().ready])

  const onScroll = (event: NativeSyntheticEvent<NativeScrollEvent>): void => {
    if (!restored.current) return
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent
    const tail = contentOffset.y + layoutMeasurement.height >= contentSize.height - 24
    const movedUp = contentOffset.y < lastOffset.current - 2
    lastOffset.current = contentOffset.y
    if (movedUp && !tail) following.current = false
    if (tail) following.current = true
    setAtTail(following.current)
    const entry = [...positions.current].filter(([, y]) => y <= contentOffset.y).sort((a, b) => b[1] - a[1])[0]
    if (following.current) presentation?.scroll(session, null)
    else if (entry) presentation?.scroll(session, { entry: entry[0], offset: contentOffset.y - entry[1] })
  }

  const openScreen = (prefix: string): void => {
    const addresses = machine.conversation?.addresses.filter(address => address.startsWith(prefix)) ?? []
    if (addresses.length === 1) onScreen(addresses[0]!)
  }
  return (
    <View style={styles.pane}>
      <ScrollView
        ref={scroll}
        contentContainerStyle={[styles.feed, { paddingTop: 26, paddingBottom: composerHeight + TAIL_GAP }]}
        onContentSizeChange={pin}
        onLayout={pin}
        onScroll={onScroll}
        scrollEventThrottle={32}
      >
        {machine.conversation === undefined && machine.error === undefined && <Text style={styles.empty}>Connecting to the machine…</Text>}
        {machine.conversation !== undefined && messages.length === 0 && <Text style={styles.empty}>The machine is ready.</Text>}
        {entries.map(entry => <View key={`${entry.kind}:${entry.id}`} onLayout={event => { positions.current.set(entry.id, event.nativeEvent.layout.y); pin() }}>
          {entry.kind === "day"
            ? <View style={styles.day} accessibilityRole="header"><Text style={styles.dayLabel}>{entry.label}</Text></View>
            : <FeedRow message={entry.message} {...(entry.time === undefined ? {} : { time: entry.time })} source={machine.data} linkPreview={machine.linkPreview} onMedia={onMedia} onScreen={openScreen} {...(onSession === undefined ? {} : { onSession })} answers={answers.get(entry.message.address ?? "") ?? []} onReport={(address, event) => { void machine.report(address, event) }} />}
        </View>)}
        {working !== undefined && <Typing label={working} />}
        {machine.error !== undefined && <View style={styles.trouble} accessibilityRole="alert">
          <Text style={styles.troubleText}>{troubleWords(machine.error)}</Text>
          {!readOnly && <Pressable accessibilityRole="button" accessibilityLabel="Try again" onPress={() => void machine.resume()} style={styles.troubleAction}><Text style={styles.troubleActionText}>Try again</Text></Pressable>}
        </View>}
      </ScrollView>
      {!atTail && (
        <Pressable accessibilityLabel="Jump to latest" onPress={() => {
          following.current = true
          setAtTail(true)
          scroll.current?.scrollToEnd({ animated: true })
        }} style={[styles.jump, { bottom: composerHeight + 10 }]}>
          <Ionicons name="arrow-down" size={15} color={color.ink} />
        </Pressable>
      )}
      {!readOnly && <Composer busy={machine.busy} onSend={machine.send} onStop={machine.interrupt} onHeight={setComposerHeight} />}
    </View>
  )
}

/** What a person reads when a reply could not be finished: a sentence, never a code. The reason stays in the machine details. */
export const troubleWords = (reason: string): string =>
  /^The AI service/.test(reason) ? reason : "Berry couldn't finish that reply. Give it another try in a moment."

const styles = themedStyles(() => ({
  pane: { flex: 1, minWidth: 0, backgroundColor: color.ground },
  feed: { width: "100%", maxWidth: layout.contentMaxWidth, alignSelf: "center", paddingHorizontal: 18, gap: 10 },
  empty: { color: color.inkMuted, fontSize: 13, textAlign: "center", paddingTop: 36 },
  day: { alignItems: "center", paddingVertical: 8 },
  dayLabel: { color: color.inkMuted, fontSize: 12, fontWeight: "600", borderRadius: 12, paddingHorizontal: 10, paddingVertical: 3, backgroundColor: color.fill, overflow: "hidden" },
  trouble: { alignSelf: "flex-start", maxWidth: "92%", flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10, backgroundColor: color.noticeBg, borderWidth: 1, borderColor: color.noticeEdge, borderRadius: 16, borderBottomLeftRadius: 5, paddingHorizontal: 14, paddingVertical: 9 },
  troubleText: { flexShrink: 1, color: color.noticeText, fontSize: 14, lineHeight: 20 },
  troubleAction: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 14, backgroundColor: color.surface },
  troubleActionText: { color: color.accent, fontSize: 13, fontWeight: "600" },
  jump: { position: "absolute", alignSelf: "center", width: 32, height: 32, borderRadius: 16, alignItems: "center", justifyContent: "center", backgroundColor: color.surface, borderWidth: 1, borderColor: color.border, boxShadow: `0 3px 10px ${color.shadowSoft}` },
}))
