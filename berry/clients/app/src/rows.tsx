import { Ionicons } from "@expo/vector-icons"
import { isValidElement, useState, type ReactNode } from "react"
import { Platform, Pressable, Text, View, type TextStyle } from "react-native"
import type { WireMessage, WirePart, WireJson } from "../../../server/wire.ts"
import { dataEntries, Gallery } from "./attachments.tsx"
import type { MediaEntry } from "./presentation-types.ts"
import { renderMarkdown } from "./prose.ts"
import { color, font, themedStyles } from "./theme"
import { readCards, foldAnswers } from "./card-spec.ts"
import { CardFaceView } from "./cards.tsx"
import { screenReport } from "./screen-report.ts"
import { displayParts, resolveFile } from "./message-parts.ts"
import { timeLabel } from "./feed-rows.ts"
import { ProseView } from "./prose-view"
import { LinkPreviews } from "./link-previews"
import type { PreviewLoader } from "./preview-cache.ts"

const breakable: TextStyle & Readonly<{ overflowWrap?: "anywhere"; wordBreak?: "break-word" }> = Platform.OS === "web"
  ? { overflowWrap: "anywhere", wordBreak: "break-word" }
  : {}

const TextPart = ({ part, assistant, html, onScreen, onAttachment }: Readonly<{ part: Extract<WirePart, { kind: "text" }>; assistant: boolean; html?: string; onScreen(address: string): void; onAttachment(address: string): void }>) => {
  if (part.text === "") return null
  if (assistant) return <ProseView html={html ?? renderMarkdown(part.text)} onScreen={onScreen} onAttachment={onAttachment} />
  return <Text selectable style={[assistant ? styles.assistantText : styles.userText, breakable]}>{part.text}</Text>
}

const Disclosure = ({ label, detail, pending = false }: Readonly<{ label: string; detail: string; pending?: boolean }>) => {
  const [open, setOpen] = useState(false)
  return (
    <Pressable accessibilityLabel={`${open ? "Hide" : "Show"} ${label}`} onPress={() => setOpen((held) => !held)} style={styles.work}>
      <View style={styles.workHead}>
        <Ionicons name={open ? "chevron-down" : "chevron-forward"} size={12} color={color.inkMuted} />
        <Text style={styles.workLabel} numberOfLines={1}>{label}</Text>
        {pending && <Text style={styles.pending}>running</Text>}
      </View>
      {open && <Text selectable style={[styles.workDetail, breakable]}>{detail}</Text>}
    </Pressable>
  )
}

const Content = ({ parts, files = [], assistant, source, onMedia, onScreen, address, answers, onReport, linkPreview }: Readonly<{
  linkPreview: PreviewLoader
  parts: readonly WirePart[]
  files?: readonly WirePart[]
  assistant: boolean
  source(address: string): string
  onMedia(entries: readonly MediaEntry[], index: number): void
  onScreen(address: string): void
  address?: string
  answers: readonly WireJson[]
  onReport(address: string, event: WireJson): void
}>) => {
  const native = dataEntries(parts, source)
  const candidates = [...dataEntries(files, source), ...native]
  const unique = new Map<string, MediaEntry>()
  for (const entry of candidates) if (!unique.has(entry.address)) unique.set(entry.address, entry)
  const entries = [...unique.values()]
  const media = { resolve: (target: string) => resolveFile(target, candidates), inline: new Set<string>(), linked: new Set<string>(), names: new Map<string, string>() }
  const openAttachment = (address: string): void => {
    const index = published.findIndex(entry => entry.address === address)
    if (index >= 0) onMedia(published, index)
  }
  const words = parts.flatMap((part, index) => {
    if (part.kind !== "text") return []
    return (assistant ? readCards(part.text) : [{ kind: "words" as const, text: part.text }]).map((segment, at) => {
      if (segment.kind === "card" && address !== undefined) return <CardFaceView key={`${index}:${at}`} face={{ block: address, spec: segment.spec, answers: foldAnswers(answers) }} onAct={onReport} />
      if (segment.kind !== "words") return null
      const html = assistant ? renderMarkdown(segment.text, media) : undefined
      return <TextPart key={`${index}:${at}`} part={{ kind: "text", text: segment.text }} assistant={assistant} {...(html === undefined ? {} : { html })} onScreen={onScreen} onAttachment={openAttachment} />
    })
  })
  const published = entries.filter(entry => native.some(part => part.address === entry.address) || media.linked.has(entry.address) || media.inline.has(entry.address))
    .map(entry => entry.name !== undefined || !media.names.has(entry.address) ? entry : { ...entry, name: media.names.get(entry.address)! })
  const shown = published.filter(entry => !media.inline.has(entry.address))
  // Words share one bubble, the way a messenger frames a message; cards stand on their own between bubbles.
  const body: ReactNode[] = []
  let run: ReactNode[] = []
  const settle = (): void => { if (run.length) { body.push(<View key={`bubble:${body.length}`} style={assistant ? styles.bubbleIn : styles.bubbleOut}>{run}</View>); run = [] } }
  for (const element of words) {
    if (element === null) continue
    if (isValidElement(element) && element.type === CardFaceView) { settle(); body.push(element) } else run.push(element)
  }
  settle()
  return <>{body}<Gallery entries={shown} onOpen={index => { const entry = shown[index]; if (entry !== undefined) openAttachment(entry.address) }} /><LinkPreviews text={parts.flatMap(part => part.kind === "text" ? [part.text] : []).join("\n")} load={linkPreview} /></>
}

const clock = (ms: number): string => `${Math.floor(ms / 60_000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`

export const FeedRow = ({ message, time, source, onMedia, onScreen, onSession, answers, onReport, linkPreview }: Readonly<{
  linkPreview: PreviewLoader
  message: WireMessage
  /** The admission wall time, shown under the bubble the way a messenger stamps a message. */
  time?: string
  onSession?(sessid: string): void
  source(address: string): string
  onMedia(entries: readonly MediaEntry[], index: number): void
  onScreen(address: string): void
  answers: readonly WireJson[]
  onReport(address: string, event: WireJson): void
}>) => {
  const stamp = time === undefined ? "" : timeLabel(time)
  if (message.session?.call) {
    // A call is a messenger's call entry: the person placed it, so it stands on their side and opens the transcript.
    const session = message.session
    const live = session.status !== "terminal"
    const duration = session.began !== undefined && session.ended !== undefined ? Math.max(0, Date.parse(session.ended) - Date.parse(session.began)) : undefined
    const detail = live ? "In progress" : duration === undefined ? "Ended" : `Ended · ${clock(duration)}`
    return (
      <View style={styles.userStack}>
        <Pressable accessibilityRole="button" accessibilityLabel="Open call transcript" onPress={() => onSession?.(session.sessid)} style={[styles.bubbleOut, styles.callRow]}>
          <View style={styles.callGlyph}><Ionicons name={live ? "call" : "call-outline"} size={17} color={color.bubbleOutInk} /></View>
          <View style={styles.callWords}>
            <Text style={styles.callTitle}>Voice call</Text>
            <Text style={styles.callDetail}>{detail}</Text>
          </View>
        </Pressable>
        {stamp !== "" && <Text style={styles.time} accessibilityLabel={`Called at ${stamp}`}>{stamp}</Text>}
      </View>
    )
  }
  if (message.session) {
    const session = message.session
    return <Pressable style={styles.work} accessibilityLabel={`Open ${session.name} conversation`} onPress={() => onSession?.(session.sessid)}>
      <View style={styles.workHead}>
        <Ionicons name="chatbubbles-outline" size={15} color={color.accent} />
        <Text style={styles.workLabel}>{session.name}</Text>
        <Text style={styles.pending}>{session.status === "terminal" ? "Ended" : session.busy ? "Working" : "Waiting"}</Text>
        <Ionicons name="open-outline" size={13} color={color.inkMuted} />
      </View>
    </Pressable>
  }
  if ("source" in message && message.source === "machine") return null
  const report = screenReport(message)
  if (report !== undefined) return <Disclosure label={report.fault === undefined ? "Screen interaction" : "Screen error"} detail={JSON.stringify(report.event ?? report.fault, null, 2)} />
  if (message.role === "user") return (
    <View style={styles.userStack}>
      <Content parts={displayParts(message)} assistant={false} source={source} onMedia={onMedia} onScreen={onScreen} answers={answers} onReport={onReport} linkPreview={linkPreview} />
      {stamp !== "" && <Text style={styles.time} accessibilityLabel={`Sent at ${stamp}`}>{stamp}</Text>}
    </View>
  )
  if (message.role === "tool") return null
  return (
    <View style={styles.assistantStack}>
      <Content parts={displayParts(message)} files={message.files} assistant source={source} onMedia={onMedia} onScreen={onScreen} {...(message.address === undefined ? {} : { address: message.address })} answers={answers} onReport={onReport} linkPreview={linkPreview} />
      {stamp !== "" && <Text style={styles.time} accessibilityLabel={`Replied at ${stamp}`}>{stamp}</Text>}
    </View>
  )
}

const styles = themedStyles(() => ({
  userStack: { maxWidth: "86%", minWidth: 0, gap: 6, alignSelf: "flex-end", alignItems: "flex-end", marginBottom: 10 },
  assistantStack: { maxWidth: "92%", minWidth: 0, gap: 6, alignSelf: "flex-start", alignItems: "flex-start", marginBottom: 10 },
  time: { color: color.inkMuted, fontSize: 11, lineHeight: 14, paddingHorizontal: 4 },
  bubbleOut: { maxWidth: "100%", minWidth: 0, alignSelf: "flex-end", backgroundColor: color.bubbleOut, borderRadius: 18, borderBottomRightRadius: 5, paddingHorizontal: 14, paddingVertical: 9 },
  bubbleIn: { maxWidth: "100%", minWidth: 0, alignSelf: "flex-start", backgroundColor: color.bubbleIn, borderRadius: 18, borderBottomLeftRadius: 5, paddingHorizontal: 14, paddingVertical: 9, boxShadow: `0 1px 2px ${color.shadowSoft}` },
  userText: { maxWidth: "100%", minWidth: 0, flexShrink: 1, color: color.bubbleOutInk, fontSize: 15, lineHeight: 21 },
  assistantText: { maxWidth: "100%", minWidth: 0, flexShrink: 1, color: color.bubbleInInk, fontSize: 15, lineHeight: 21 },
  callRow: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 8, paddingLeft: 10, paddingRight: 18 },
  callGlyph: { width: 34, height: 34, borderRadius: 17, backgroundColor: "rgba(255,255,255,0.18)", alignItems: "center", justifyContent: "center" },
  callWords: { gap: 1 },
  callTitle: { color: color.bubbleOutInk, fontSize: 14, fontWeight: "600" },
  callDetail: { color: color.bubbleOutInk, opacity: 0.8, fontSize: 12 },
  work: { alignSelf: "stretch", borderLeftWidth: 2, borderLeftColor: color.border, paddingLeft: 10, paddingVertical: 3, gap: 6 },
  workHead: { flexDirection: "row", alignItems: "center", gap: 6 },
  workLabel: { flex: 1, color: color.inkMuted, fontFamily: font.mono, fontSize: 11 },
  pending: { color: color.inkMuted, fontSize: 10 },
  workDetail: { color: color.inkSecondary, fontFamily: font.mono, fontSize: 11, lineHeight: 16, paddingLeft: 18 },
}))
