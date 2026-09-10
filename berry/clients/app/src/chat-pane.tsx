import { Ionicons } from "@expo/vector-icons"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View, type NativeScrollEvent, type NativeSyntheticEvent } from "react-native"
import type { MediaEntry } from "./attachments.tsx"
import { Composer } from "./composer.tsx"
import { FeedRow } from "./rows.tsx"
import { color, layout } from "./theme.ts"
import type { MachineHandle } from "./use-machine.ts"
import type { WireJson } from "../../../server/wire.ts"
import { screenReport } from "./screen-report.ts"

const TAIL_GAP = 64

export const ChatPane = ({ machine, onMedia, onScreen }: Readonly<{
  machine: MachineHandle
  onMedia(entries: readonly MediaEntry[], index: number): void
  onScreen(address: string): void
}>) => {
  const scroll = useRef<ScrollView>(null)
  const following = useRef(true)
  const lastOffset = useRef(0)
  const [atTail, setAtTail] = useState(true)
  const [composerHeight, setComposerHeight] = useState(76)
  // The first message is the invocation argument; machine observations ride the tail and rows hide them.
  const messages = machine.context?.messages.slice(1) ?? []
  const results = useMemo(() => new Map(messages.flatMap((message) => "call" in message ? [[message.call, message] as const] : [])), [messages])
  const answers = new Map<string, WireJson[]>()
  for (const message of messages) {
    const report = screenReport(message)
    if (report?.event !== undefined) answers.set(report.screen, [...(answers.get(report.screen) ?? []), report.event])
  }

  const pin = useCallback(() => {
    if (following.current) scroll.current?.scrollToEnd({ animated: false })
  }, [])

  useEffect(pin, [messages.length, pin])

  const onScroll = (event: NativeSyntheticEvent<NativeScrollEvent>): void => {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent
    const tail = contentOffset.y + layoutMeasurement.height >= contentSize.height - 24
    const movedUp = contentOffset.y < lastOffset.current - 2
    lastOffset.current = contentOffset.y
    if (movedUp && !tail) following.current = false
    if (tail) following.current = true
    setAtTail(following.current)
  }

  const status = machine.busy ? "working" : machine.status
  const openScreen = (prefix: string): void => {
    const addresses = machine.context?.addresses.filter(address => address.startsWith(prefix)) ?? []
    if (addresses.length === 1) onScreen(addresses[0]!)
  }
  return (
    <View style={styles.pane}>
      <ScrollView
        ref={scroll}
        contentContainerStyle={[styles.feed, { paddingBottom: composerHeight + TAIL_GAP }]}
        onContentSizeChange={pin}
        onLayout={pin}
        onScroll={onScroll}
        scrollEventThrottle={32}
      >
        {machine.context === undefined && machine.error === undefined && <Text style={styles.empty}>Connecting to the machine…</Text>}
        {machine.context !== undefined && messages.length === 0 && <Text style={styles.empty}>The machine is ready.</Text>}
        {messages.map((message, index) => <FeedRow key={index} message={message} results={results} source={machine.data} onMedia={onMedia} onScreen={openScreen} answers={answers.get(message.address ?? "") ?? []} onReport={(address, event) => { void machine.report(address, event) }} />)}
        {machine.error !== undefined && <Text selectable style={styles.error}>{machine.error}</Text>}
      </ScrollView>
      <View style={styles.status}>
        {machine.busy ? <ActivityIndicator size={10} color={color.inkMuted} /> : <View style={[styles.statusDot, { backgroundColor: machine.status === "terminal" ? color.okDot : color.inkFaint }]} />}
        <Text style={styles.statusText}>{status}</Text>
      </View>
      {!atTail && (
        <Pressable accessibilityLabel="Jump to latest" onPress={() => {
          following.current = true
          setAtTail(true)
          scroll.current?.scrollToEnd({ animated: true })
        }} style={[styles.jump, { bottom: composerHeight + 10 }]}>
          <Ionicons name="arrow-down" size={15} color={color.ink} />
        </Pressable>
      )}
      <Composer busy={machine.busy} onSend={machine.send} onStop={machine.interrupt} onHeight={setComposerHeight} />
    </View>
  )
}

const styles = StyleSheet.create({
  pane: { flex: 1, minWidth: 0, backgroundColor: color.ground },
  feed: { width: "100%", maxWidth: layout.contentMaxWidth, alignSelf: "center", paddingHorizontal: 18, paddingTop: 26, gap: 10 },
  empty: { color: color.inkMuted, fontSize: 13, textAlign: "center", paddingTop: 36 },
  error: { color: color.noticeText, backgroundColor: color.noticeBg, borderWidth: 1, borderColor: color.noticeEdge, borderRadius: 10, padding: 12, fontSize: 12 },
  status: { position: "absolute", top: 8, alignSelf: "center", flexDirection: "row", alignItems: "center", gap: 6, borderRadius: 12, paddingHorizontal: 9, paddingVertical: 4, backgroundColor: color.surface, borderWidth: 1, borderColor: color.border, boxShadow: `0 2px 8px ${color.shadowSoft}` },
  statusDot: { width: 6, height: 6, borderRadius: 3 },
  statusText: { color: color.inkMuted, fontSize: 10 },
  jump: { position: "absolute", alignSelf: "center", width: 32, height: 32, borderRadius: 16, alignItems: "center", justifyContent: "center", backgroundColor: color.surface, borderWidth: 1, borderColor: color.border, boxShadow: `0 3px 10px ${color.shadowSoft}` },
})
