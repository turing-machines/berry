import { Ionicons } from "@expo/vector-icons"
import { createElement, useState, type MouseEvent, type ReactNode } from "react"
import { Platform, Pressable, Text, View, type AccessibilityActionEvent, type TextStyle, type ViewProps } from "react-native"
import type { WireMessage, WirePart } from "../../../server/wire.ts"
import { dataEntries, Gallery } from "./attachments.tsx"
import type { MediaEntry } from "./presentation-types.ts"
import { renderMarkdown } from "./prose.ts"
import { color, themedStyles } from "./theme"
import { readCards } from "../../../utils/cards.ts"
import type { Report } from "../../../utils/card-state.ts"
import { CardFaceView, type SealKey } from "./cards.tsx"
import { copyText, displayParts, messageAttachments, replyWords } from "./message-parts.ts"
import { resolveFile } from "../../../utils/markdown.ts"
import { replySections } from "./reply-sections.ts"
import type { MenuPoint } from "./message-menu.tsx"
import { sessionStanding, timeLabel } from "./feed-rows.ts"
import { ProseView } from "./prose-view"
import type { ReferenceLink } from "./screen-link.ts"
import { LinkPreviews } from "./link-previews"
import { MediaPlayer } from "./media-player"
import type { PreviewLoader } from "./preview-cache.ts"

const breakable: TextStyle & Readonly<{ overflowWrap?: "anywhere"; wordBreak?: "break-word" }> = Platform.OS === "web"
  ? { overflowWrap: "anywhere", wordBreak: "break-word" }
  : {}

/** A long press on a message's words: with a place it asks for the message's menu there, without one, as a screen
 * reader's action comes, for the copy itself. */
type Hold = (at?: MenuPoint) => void

/** The copy a screen reader offers on an element it reads. The phone's alone: on the web the context menu's own key
 * opens the menu from the keyboard. */
const copyAction = (onHold: Hold | undefined) => Platform.OS === "web" || onHold === undefined ? {} : {
  accessibilityActions: [{ name: "copy", label: "Copy message" }],
  onAccessibilityAction: (event: AccessibilityActionEvent) => { if (event.nativeEvent.actionName === "copy") onHold() },
}

/** A message's bubble, which answers the way a messenger's does: a long press on the phone, a right click where there
 * is a mouse, and only while no words of it are selected, since then the click belongs to the selection and the
 * browser's own menu. The mouse's long press is left alone, it is how a selection begins. Words drawn by a web view
 * (`prose`) are read by a screen reader from the page itself, link by link, so that bubble is not made one element
 * over them and the copy is offered on the message's stamp instead: the whole message's, whatever bubbles its
 * sections are shown as, a section's bubble being no element a screen reader could be offered an action on. */
const Bubble = ({ mine, prose = false, onHold, children }: Readonly<{ mine: boolean; prose?: boolean; onHold: Hold | undefined; children: ReactNode }>) => {
  const style = mine ? styles.bubbleOut : styles.bubbleIn
  if (onHold === undefined) return <View style={style}>{children}</View>
  if (Platform.OS === "web") return createElement(View, { style, "aria-haspopup": "menu", onContextMenu: (event: MouseEvent<HTMLElement>) => {
    const selection = globalThis.getSelection?.()
    if (selection != null && !selection.isCollapsed && selection.containsNode(event.currentTarget, true)) return
    event.preventDefault()
    onHold({ x: event.clientX, y: event.clientY })
  } } as ViewProps, children)
  return <Pressable accessible={!prose} {...(prose ? {} : copyAction(onHold))} onLongPress={event => onHold({ x: event.nativeEvent.pageX, y: event.nativeEvent.pageY })} style={style}>{children}</Pressable>
}

const TextPart = ({ part, assistant, html, onOpen, onAttachment, onHold }: Readonly<{ part: Extract<WirePart, { kind: "text" }>; assistant: boolean; html?: string; onOpen(link: ReferenceLink): void; onAttachment(address: string): void; onHold: Hold | undefined }>) => {
  if (part.text === "") return null
  if (assistant) return <ProseView html={html ?? renderMarkdown(part.text)} onOpen={onOpen} onAttachment={onAttachment} {...(onHold === undefined ? {} : { onHold })} />
  // On the phone a selectable text takes the long press for itself, and the press is the menu's.
  return <Text selectable={Platform.OS === "web" || onHold === undefined} style={[assistant ? styles.assistantText : styles.userText, breakable]}>{part.text}</Text>
}

const Content = ({ id, parts, files = [], assistant, sectioned = false, source, onMedia, onOpen, address, answers, onReport, onSeal, linkPreview, onHold, onSection }: Readonly<{
  linkPreview: PreviewLoader
  onHold: Hold | undefined
  /** A long press on one section of a reply shown as several bubbles, with that section's words. */
  onSection?: ((text: string, at?: MenuPoint) => void) | undefined
  /** The message's id, which with a section's index names a bubble. */
  id: string
  /** A reply's text is shown a bubble a section (reply-sections.ts); a transcript's line is what was said and stays whole. */
  sectioned?: boolean
  parts: readonly WirePart[]
  files?: readonly Extract<WirePart, { kind: "data" }>[]
  assistant: boolean
  source(address: string): string
  onMedia(entries: readonly MediaEntry[], index: number): void
  onOpen(link: ReferenceLink): void
  address?: string
  answers: readonly Report[]
  onReport(address: string, report: Report): void
  onSeal?: SealKey
}>) => {
  const published = dataEntries(messageAttachments({ role: assistant ? "assistant" : "user", content: parts, files }), source)
  const media = { resolve: (target: string) => resolveFile(target, published), inline: new Set<string>(), linked: new Set<string>() }
  const openAttachment = (address: string): void => {
    const index = published.findIndex(entry => entry.address === address)
    if (index >= 0) onMedia(published, index)
  }
  // Words share one bubble, the way a messenger frames a message; cards stand on their own between bubbles. A reply
  // written in sections, the text between its top-level breaks, is shown the way a messenger shows several messages
  // (2026-09-20): a bubble a section, the break not drawn, each bubble answering a long press with its own words. The
  // sections are told on the whole text, where the parser sees every block in its place, and the cards are read inside
  // a section after that: a card's fence is one block and no break falls inside one, so no card is ever cut. A bubble
  // is keyed by the message, the section and the segment it begins with, a name that stays while the text stays. One
  // `media` serves every section, so a file resolves, and is published, once for the message wherever its link stands.
  const sectionHold = (text: string): Hold | undefined => {
    if (onHold === undefined || onSection === undefined) return undefined
    const words = replyWords(text)
    return words === undefined ? undefined : at => onSection(words, at)
  }
  const body: ReactNode[] = []
  let run: ReactNode[] = [], runKey = "", runHold = onHold, section = 0
  const settle = (): void => { if (run.length) { body.push(<Bubble key={runKey} mine={!assistant} prose={assistant} onHold={runHold}>{run}</Bubble>); run = [] } }
  for (const part of parts) {
    if (part.kind !== "text") continue
    const sections = assistant && sectioned ? replySections(part.text) : [part.text]
    for (const text of sections) {
      const hold = sections.length === 1 ? onHold : sectionHold(text)
      if (sections.length > 1) settle()
      for (const [at, segment] of (assistant ? readCards(text) : [{ kind: "words" as const, text }]).entries()) {
        const key = `${id}:${section}:${at}`
        if (segment.kind === "card") {
          if (address !== undefined) { settle(); body.push(<CardFaceView key={key} face={{ block: address, spec: segment.spec, answers }} source={source} onOpen={onOpen} onAct={onReport} {...(onSeal === undefined ? {} : { onSeal })} />) }
          continue
        }
        const html = assistant ? renderMarkdown(segment.text, media) : undefined
        if (run.length === 0) { runKey = key; runHold = hold }
        run.push(<TextPart key={key} part={{ kind: "text", text: segment.text }} assistant={assistant} {...(html === undefined ? {} : { html })} onOpen={onOpen} onAttachment={openAttachment} onHold={hold} />)
      }
      if (sections.length > 1) settle()
      section++
    }
  }
  settle()
  const shown = published.filter(entry => !media.inline.has(entry.address))
  return <>{body}<Gallery entries={shown} onOpen={index => { const entry = shown[index]; if (entry !== undefined) openAttachment(entry.address) }} /><LinkPreviews text={parts.flatMap(part => part.kind === "text" ? [part.text] : []).join("\n")} load={linkPreview} /></>
}

const clock = (ms: number): string => `${Math.floor(ms / 60_000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`
/** How long a session ran, when both of its clocks are known. */
const ran = (span: Readonly<{ began?: string; ended?: string }>): string | undefined =>
  span.began !== undefined && span.ended !== undefined ? clock(Math.max(0, Date.parse(span.ended) - Date.parse(span.began))) : undefined
/** How an ended media session reads: its length when both clocks are known. */
const ended = (span: Readonly<{ began?: string; ended?: string }>): string => { const length = ran(span); return length === undefined ? "Ended" : `Ended · ${length}` }

/** A media session's entry in the feed, a call's or a recording's: the person began it, so it stands on their
 * side, and it opens the transcript. */
/** A session as a messenger's entry: a call or a recording the person placed stands on their side, a task Berry
 * runs for them on Berry's side, the same chip either way. */
const SessionChip = ({ glyph, title, detail, label, stamp, stampLabel, onPress, side = "user", failed = false }: Readonly<{
  live: boolean; glyph: "call" | "call-outline" | "recording" | "recording-outline" | "briefcase" | "briefcase-outline" | "alert-circle-outline"; title: string; detail: string; label: string; stamp: string; stampLabel: string; onPress(): void
  side?: "user" | "assistant"
  /** The session failed: its standing reads in the danger ink, quietly, the chip itself as any other. */
  failed?: boolean
}>) => {
  const mine = side === "user"
  const ink = mine ? color.bubbleOutInk : color.bubbleInInk
  return (
    <View style={mine ? styles.userStack : styles.assistantStack}>
      <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={[mine ? styles.bubbleOut : styles.bubbleIn, styles.callRow]}>
        <View style={[styles.callGlyph, mine ? undefined : styles.callGlyphIn]}><Ionicons name={glyph} size={17} color={ink} /></View>
        <View style={styles.callWords}>
          <Text style={[styles.callTitle, { color: ink }]} numberOfLines={2}>{title}</Text>
          <Text style={[styles.callDetail, { color: failed ? color.danger : ink }, failed && styles.callFailed]} numberOfLines={2}>{detail}</Text>
        </View>
      </Pressable>
      {stamp !== "" && <Text style={styles.time} accessibilityLabel={`${stampLabel} ${stamp}`}>{stamp}</Text>}
    </View>
  )
}

/** A recording's line heard again: a tap opens the line's own sound under its words and plays it. */
function LineSound({ uri }: Readonly<{ uri: string }>) {
  const [open, setOpen] = useState(false)
  return open ? <View style={styles.lineSound}><MediaPlayer uri={uri} mediaType="audio/wav" name="This line's sound" autoplay /></View>
    : <Pressable accessibilityRole="button" accessibilityLabel="Hear this line" hitSlop={8} onPress={() => setOpen(true)} style={styles.hear}>
      <Ionicons name="play-circle-outline" size={18} color={color.inkMuted} />
    </Pressable>
}

export const FeedRow = ({ id, message, time, source, sound, onMedia, onScreen, onSession, onRecording, answers, onReport, onSeal, linkPreview, spoken = false, onHold, delivery }: Readonly<{
  delivery?: Readonly<{ status: "queued" | "sending" | "failed" | "accepted"; retry(): void; discard(): void }> | undefined
  linkPreview: PreviewLoader
  /** The message's id in the feed. */
  id: string
  message: WireMessage
  /** A call's transcript, where words beside a call were said aloud and stand, so they are copied too. */
  spoken?: boolean
  /** A long press on the message's words, with the words a copy would take, one section's where the reply is shown
   * as several bubbles; a screen reader's copy comes without a place. */
  onHold?(text: string, at?: MenuPoint): void
  /** The admission wall time, shown under the bubble the way a messenger stamps a message. */
  time?: string
  onSession?(sessid: string): void
  onRecording?(id: string): void
  source(address: string): string
  /** Where a recording's line is heard again, in a recording's transcript. */
  sound?(sound: NonNullable<WireMessage["sound"]>): string | undefined
  onMedia(entries: readonly MediaEntry[], index: number): void
  onScreen(address: string): void
  answers: readonly Report[]
  onReport(address: string, report: Report): void
  onSeal?: SealKey
}>) => {
  const stamp = time === undefined ? "" : timeLabel(time)
  // Words to copy make a message pressable, and nothing else does: a chip, a card, a picture and a day's line have no menu.
  const words = onHold === undefined ? undefined : copyText(message, spoken)
  const hold: Hold | undefined = words === undefined ? undefined : at => onHold?.(words, at)
  // A link in the words opens what it names: a page, a recording's transcript, a thread's conversation.
  const open = (link: ReferenceLink): void => {
    if (link.kind === "screen") onScreen(link.address)
    else if (link.kind === "recording") onRecording?.(link.address)
    else onSession?.(link.address)
  }
  if (message.session?.kind === "voice") {
    // A call is a messenger's call entry: the person placed it, so it stands on their side and opens the transcript.
    const session = message.session
    const live = session.status !== "terminal"
    return <SessionChip live={live} glyph={live ? "call" : "call-outline"} title="Voice call" detail={live ? "In progress" : ended(session)}
      label="Open call transcript" stamp={stamp} stampLabel="Called at" onPress={() => onSession?.(session.sessid)} />
  }
  if (message.recording) {
    // A recording is a messenger's call entry too: the person started it, it stands on their side and opens the transcript.
    const recording = message.recording
    const live = recording.status === "open"
    return <SessionChip live={live} glyph={live ? "recording" : "recording-outline"} title="Recording" detail={live ? "Recording…" : ended(recording)}
      label="Open recording transcript" stamp={stamp} stampLabel="Recorded at" onPress={() => onRecording?.(recording.id)} />
  }
  if (message.gap !== undefined) {
    // Sound the recording heard but could not carry: a gap is said, never silence.
    const seconds = Math.max(1, Math.round((message.gap.end - message.gap.start) / 16_000))
    return <Text style={styles.gap} accessibilityLabel="Speech not transcribed">{`Not transcribed · ${seconds} s`}</Text>
  }
  if (message.origin?.via === "host:recordings" && "source" in message && message.source === "machine") {
    // A heard line: the owner's words stand on their side, anyone else's on the other, an unknown voice unlabelled.
    const mine = message.speaker === "owner"
    const heard = message.sound === undefined ? undefined : sound?.(message.sound)
    return (
      <View style={mine ? styles.userStack : styles.assistantStack}>
        {message.speaker === "other" && <Text style={styles.speaker}>Someone else</Text>}
        {message.speaker === "computer" && <Text style={styles.speaker}>From the computer</Text>}
        <Bubble mine={mine} onHold={hold}>
          <Text style={mine ? styles.userText : styles.assistantText}>{message.content.flatMap(part => part.kind === "text" ? [part.text] : []).join("\n")}</Text>
        </Bubble>
        {(stamp !== "" || heard !== undefined) && <View style={styles.heard}>
          {stamp !== "" && <Text style={styles.time} accessibilityLabel={`Heard at ${stamp}`}>{stamp}</Text>}
          {heard !== undefined && <LineSound key={heard} uri={heard} />}
        </View>}
      </View>
    )
  }
  if (message.session) {
    // A task is Berry's work for the person: its chip stands on Berry's side, titled by the request, and opens its line.
    const session = message.session
    const live = session.status !== "terminal"
    const failed = !live && session.failed === true
    return <SessionChip side="assistant" live={live} failed={failed} glyph={live ? "briefcase" : failed ? "alert-circle-outline" : "briefcase-outline"} title={session.title ?? session.name}
      detail={sessionStanding(session, ran(session))} label={`Open ${session.title ?? session.name} session${failed ? ", failed" : ""}`}
      stamp={stamp} stampLabel="Started at" onPress={() => onSession?.(session.sessid)} />
  }
  if ("source" in message && message.source === "machine") return null
  if (message.role === "user") return (
    <View style={styles.userStack}>
      <Content id={id} parts={displayParts(message)} assistant={false} source={source} onMedia={onMedia} onOpen={open} answers={answers} onReport={onReport} linkPreview={linkPreview} onHold={hold} />
      {delivery === undefined ? stamp !== "" && <Text style={styles.time} accessibilityLabel={`Sent at ${stamp}`}>{stamp}</Text>
        : <View style={styles.delivery}>
          <Text style={styles.time}>{delivery.status === "failed" ? "Couldn't confirm delivery" : delivery.status === "accepted" ? "Sent" : "Sending…"}</Text>
          {delivery.status === "failed" && <>
            <Pressable accessibilityRole="button" accessibilityLabel="Retry sending message" onPress={delivery.retry}><Text style={styles.deliveryAction}>Retry</Text></Pressable>
            <Pressable accessibilityRole="button" accessibilityLabel="Remove local message copy" accessibilityHint="Removes this pending copy only. A message already received by Berry may reappear." onPress={delivery.discard}><Text style={styles.deliveryAction}>Remove local copy</Text></Pressable>
          </>}
        </View>}
    </View>
  )
  if (message.role === "tool") return null
  return (
    <View style={styles.assistantStack}>
      <Content id={id} parts={displayParts(message)} files={message.files} assistant sectioned={!spoken} source={source} onMedia={onMedia} onOpen={open} {...(message.address === undefined ? {} : { address: message.address })} answers={answers} onReport={onReport} {...(onSeal === undefined ? {} : { onSeal })} linkPreview={linkPreview} onHold={hold} onSection={onHold} />
      {stamp !== "" && <Text style={styles.time} accessibilityLabel={`Replied at ${stamp}`} {...copyAction(hold)}>{stamp}</Text>}
    </View>
  )
}

const styles = themedStyles(() => ({
  delivery: { flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", alignItems: "center", gap: 12 },
  deliveryAction: { color: color.inkSecondary, fontSize: 12, paddingVertical: 5 },
  userStack: { maxWidth: "86%", minWidth: 0, gap: 6, alignSelf: "flex-end", alignItems: "flex-end", marginBottom: 10 },
  assistantStack: { maxWidth: "92%", minWidth: 0, gap: 6, alignSelf: "flex-start", alignItems: "flex-start", marginBottom: 10 },
  time: { color: color.inkMuted, fontSize: 11, lineHeight: 14, paddingHorizontal: 4 },
  heard: { flexDirection: "row", alignItems: "center", gap: 4, flexWrap: "wrap" },
  hear: { padding: 2 },
  lineSound: { width: 280, maxWidth: "100%" },
  bubbleOut: { maxWidth: "100%", minWidth: 0, alignSelf: "flex-end", backgroundColor: color.bubbleOut, borderRadius: 18, borderBottomRightRadius: 5, paddingHorizontal: 14, paddingVertical: 9 },
  bubbleIn: { maxWidth: "100%", minWidth: 0, alignSelf: "flex-start", backgroundColor: color.bubbleIn, borderRadius: 18, borderBottomLeftRadius: 5, paddingHorizontal: 14, paddingVertical: 9, boxShadow: `0 1px 2px ${color.shadowSoft}` },
  userText: { maxWidth: "100%", minWidth: 0, flexShrink: 1, color: color.bubbleOutInk, fontSize: 15, lineHeight: 21 },
  assistantText: { maxWidth: "100%", minWidth: 0, flexShrink: 1, color: color.bubbleInInk, fontSize: 15, lineHeight: 21 },
  callRow: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 8, paddingLeft: 10, paddingRight: 18 },
  callGlyph: { flexShrink: 0, width: 34, height: 34, borderRadius: 17, backgroundColor: "rgba(255,255,255,0.18)", alignItems: "center", justifyContent: "center" },
  callGlyphIn: { backgroundColor: "rgba(127,127,127,0.16)" },
  // The words give way to the chip's width and wrap inside it: a column that kept its text's own width pushed a long
  // task title out past the chip's edge (phone 2026-09-20).
  callWords: { gap: 1, flexShrink: 1, minWidth: 0 },
  callTitle: { color: color.bubbleOutInk, fontSize: 14, fontWeight: "600" },
  callDetail: { color: color.bubbleOutInk, opacity: 0.8, fontSize: 12 },
  callFailed: { opacity: 1 },
  gap: { alignSelf: "center", color: color.inkMuted, fontSize: 11, marginBottom: 10 },
  speaker: { color: color.inkMuted, fontSize: 11, paddingHorizontal: 4 },
}))
