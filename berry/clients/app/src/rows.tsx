import { createElement, useEffect } from "react"
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, View, type TextStyle } from "react-native"
import type { WireBlock } from "../../../server/wire.ts"
import type { MediaRef } from "./api.ts"
import type { AddressPiece } from "./address.ts"
import { Pieces } from "./address-link.tsx"
import { useFaces } from "./face-context.ts"
import { weaveFlow, wovenHtml } from "./markdown.ts"
import { renderMarkdown } from "./prose.ts"
import type { AttachmentEntry } from "./entry.ts"
import { entriesOf } from "./entry.ts"
import { Gallery } from "./attachments.tsx"
import type { BubbleSegment, FeedItem } from "./feed.ts"
import {  } from "./feed.ts"
import type { ViewKey } from "./ui-spec.ts"
import { UiControl } from "./ui-cards.tsx"
import { WorkRow } from "./work-row.tsx"
import { color, font } from "./theme.ts"

/** Native Text wraps at its measured edge; the web also needs permission to
 * break opaque protocol words that have no lexical boundary. The spelling is
 * untouched — this is only the browser's line-breaking rule. */
const breakableText: TextStyle & Readonly<{ overflowWrap?: "anywhere"; wordBreak?: "break-word" }> = Platform.OS === "web"
  ? { overflowWrap: "anywhere", wordBreak: "break-word" }
  : {}

type FlowGroup =
  | Readonly<{ kind: "flow"; parts: AddressPiece[] }>
  | Readonly<{ kind: "media"; refs: MediaRef[] }>
  | Readonly<{ kind: "ui"; segment: Extract<BubbleSegment, { kind: "ui" }> }>

const groupsOf = (segments: Extract<FeedItem, { kind: "bubble" | "process" }>["segments"]): FlowGroup[] => {
  const groups: FlowGroup[] = []
  for (const segment of segments) {
    const last = groups[groups.length - 1]
    if (segment.kind === "media") {
      if (last !== undefined && last.kind === "media") last.refs.push(segment)
      else groups.push({ kind: "media", refs: [segment] })
    } else if (segment.kind === "ui") groups.push({ kind: "ui", segment })
    else if (last !== undefined && last.kind === "flow") last.parts.push(segment)
    else groups.push({ kind: "flow", parts: [segment] })
  }
  return groups
}

/** The assistant's words read as MARKDOWN on the web glass — the one
 * pipeline the document reader draws through (markdown.ts: raw HTML
 * escapes, links open beside, fences highlight; App injects the one
 * stylesheet). Addresses stay the glass's one address face: the weave
 * carries them through the pipeline as sentinels and this surface
 * delegates their taps to the same opener AddressLink uses. A user's
 * words stay the words they typed, and a platform without a DOM keeps
 * plain text. */
const MarkdownFlow = ({ pieces, onOpen }: { pieces: readonly AddressPiece[]; onOpen?: (address: string) => void }) => {
  const faces = useFaces()
  // the face rides the weave: an unlabelled address wears its glyph and
  // name, a writer's label wins, an unread address wears its spelling
  const faced = pieces.map((piece) => {
    if (piece.kind !== "address" || piece.label !== undefined || faces === undefined) return piece
    const face = faces.faceOf(piece.address)
    return face.kind === "address" ? piece : { ...piece, label: `${face.glyph}\u2009${face.name}` }
  })
  const unread = pieces.flatMap((piece) => (piece.kind === "address" && faces?.faceOf(piece.address).kind === "address" ? [piece.address] : []))
  useEffect(() => {
    for (const address of unread) faces?.resolve(address)
  }, [faces, unread.join(" ")])
  const { text, links } = weaveFlow(faced)
  const open = onOpen ?? faces?.open
  const onClick = (event: { target: unknown; preventDefault: () => void }): void => {
    const held = event.target as { closest?: (selector: string) => { getAttribute: (name: string) => string | null } | null }
    const anchor = held.closest?.("[data-address]")
    if (anchor === null || anchor === undefined) return
    event.preventDefault()
    const address = anchor.getAttribute("data-address")
    if (address !== null && open !== undefined) open(address)
  }
  return createElement("div", { className: "doc chat", dangerouslySetInnerHTML: { __html: wovenHtml(renderMarkdown(text), links) }, onClick })
}

/** One row of the feed: a bubble (its words whole, its gallery under
 * them — the placement law), a folded tool card, or a chip. The user bubble wears the
 * accent GROUND with its own ink — a deep blue under the light color scheme, a
 * quiet raised neutral under the dark one (the palette's law, not this
 * file's). */
/** A peer's name for the eye: enough of the key to tell two peers apart, never the whole 72 characters. */
const shortName = (name: string): string => (name.length > 24 ? `${name.slice(0, 20)}…` : name)

export const FeedRow = ({
  item,
  blob,
  bundle,
  descriptors,
  onOpen,
  onFrame,
  onOpenMemory,
  onAct,
}: {
  item: FeedItem
  blob: (descriptor: string) => string
  bundle: (root: string) => string
  descriptors: ReadonlyMap<string, WireBlock>
  onOpen: (entries: readonly AttachmentEntry[], index: number) => void
  /** open a frame's pane — hands a call card and a folded handle chip their tap; without it they draw as any card or chip */
  onFrame?: (key: string, label: string) => void
  /** Open the block named by an inline address on `/memory`. */
  onOpenMemory?: (address: string) => void
  /** Send a control's act on the one door; without it every control draws inert. */
  onAct?: (view: ViewKey, event: unknown) => void
}) => {
  if (item.kind === "work") {
    // the SSOT disclosure line: work chrome opens and closes in place
    return <WorkRow id={item.id} pieces={item.pieces} blob={blob} bundle={bundle} descriptors={descriptors} onOpen={onOpen} />
  }
  if (item.kind === "chip") {
    const enter = item.enter
    const open = enter !== undefined && onFrame !== undefined ? () => onFrame(enter.key, enter.target) : undefined
    return (
      <View style={styles.chipRow}>
        <Pressable
          style={styles.chip}
          disabled={open === undefined}
          onPress={open}
          {...(enter === undefined ? {} : { accessibilityLabel: `open the ${enter.target} frame` })}
        >
          {item.busy === true ? <ActivityIndicator size={10} color={color.inkMuted} style={styles.chipSpinner} /> : null}
          <Text style={styles.chipText}>{item.label}</Text>
        </Pressable>
      </View>
    )
  }
  if (item.kind === "divider") {
    return (
      <View style={styles.dividerRow}>
        <Text style={styles.divider}>· · ·</Text>
      </View>
    )
  }
  if (item.kind === "card") {
    // a frame handle keeps its card face (its tap is navigation); every
    // other card is work chrome and draws as the one disclosure line
    if (item.enter === undefined) {
      return <WorkRow id={item.id} pieces={[item]} blob={blob} bundle={bundle} descriptors={descriptors} onOpen={onOpen} />
    }
    return (
      <View style={styles.card}>
        <View style={styles.cardTitleRow}>
          <Text style={styles.cardTitle}>{item.title}</Text>
          {item.tone === "pending" ? <Text style={styles.cardPending}>…</Text> : null}
        </View>
        {item.body === "" ? null : (
          <Text style={styles.cardBody} numberOfLines={12}>
            {item.body}
          </Text>
        )}
      </View>
    )
  }
  if (item.kind === "attachments") {
    const entries = entriesOf(item.refs, descriptors, { payload: blob, bundle })
    return <Gallery entries={entries} onOpen={(index) => onOpen(entries, index)} />
  }
  if (item.kind === "process") {
    // an enveloped event is work chrome — the same disclosure line as a
    // tool card; only the legacy envelope-less event keeps its flow face
    if (item.meta !== undefined) {
      return <WorkRow id={item.id} pieces={[item]} blob={blob} bundle={bundle} descriptors={descriptors} onOpen={onOpen} />
    }
    return (
      <View style={[styles.stackProcess, item.pending === true && styles.pending]}>
        {groupsOf(item.segments).map((group, at) => {
          if (group.kind === "flow") {
            return (
              <View key={at} style={styles.processEvent}>
                <Text style={[styles.processText, breakableText]}>
                  <Pieces pieces={group.parts} {...(onOpenMemory === undefined ? {} : { onOpen: onOpenMemory })} />
                </Text>
              </View>
            )
          }
          if (group.kind === "ui") {
            const control = group.segment
            return <UiControl key={at} spec={control.spec} answers={control.answers} {...(control.view === undefined ? {} : { view: control.view })} {...(onAct === undefined ? {} : { onAct })} />
          }
          const entries = entriesOf(group.refs, descriptors, { payload: blob, bundle })
          return <Gallery key={at} entries={entries} onOpen={(index) => onOpen(entries, index)} />
        })}
      </View>
    )
  }
  // THE DOCUMENT GRAMMAR, the legacy's: the assistant's words ARE the
  // document — flat on the feed's ground, the full column's width, no
  // bubble chrome (a bubble once framed every answer and the feed's
  // weight fell on the wrong side); the user's words are a quiet
  // compact reply on the trailing margin, the gallery riding ABOVE the
  // words and an attachments-only message standing as its gallery
  // alone. The assistant's document is markdown's: a picture stands where
  // its reference stood; every other placed value reads as the name it
  // wrote, linked, and gathers in one gallery under the words (feed.ts,
  // the placement law).
  if (item.side === "user") {
    const media = item.segments.filter((held): held is Extract<(typeof item.segments)[number], { kind: "media" }> => held.kind === "media")
    const words = item.segments.filter((held): held is Extract<(typeof item.segments)[number], { kind: "text" }> => held.kind === "text")
    const entries = entriesOf(media, descriptors, { payload: blob, bundle })
    // the captions, the messenger's grammar: who spoke (a machine's name)
    // ABOVE the bubble, when it was spoken BELOW it — the message's own timestamp,
    // the sender's wall clock as HH:MM of its RFC 3339
    const when = item.at?.slice(11, 16)
    return (
      <View style={[styles.stackUser, item.pending === true && styles.pending]}>
        {item.from !== undefined && (
          <Text style={styles.fromCaption} numberOfLines={1}>
            {shortName(item.from)}
          </Text>
        )}
        {entries.length > 0 && <Gallery entries={entries} onOpen={(index) => onOpen(entries, index)} />}
        {words.map((part, at) => (
          <View key={at} style={styles.bubbleUser}>
            <Text style={[styles.bubbleUserText, breakableText]}>{part.text}</Text>
          </View>
        ))}
        {entries.length === 0 && words.length === 0 && (
          <View style={styles.bubbleUser}>
            <Text style={styles.bubbleUserText}>·</Text>
          </View>
        )}
        {when !== undefined && (
          <Text style={styles.timeCaption} accessibilityLabel={item.at}>
            {when}
          </Text>
        )}
      </View>
    )
  }
  // One flow group preserves the position of text and addresses.
  const groups = groupsOf(item.segments)
  return (
    <View style={[styles.stackAssistant, item.pending === true && styles.pending]}>
      {item.warn === undefined ? null : <Text style={styles.warn}>{item.warn}</Text>}
      {groups.map((group, at) => {
        if (group.kind === "flow") {
          if (Platform.OS === "web") {
            return <MarkdownFlow key={at} pieces={group.parts} {...(onOpenMemory === undefined ? {} : { onOpen: onOpenMemory })} />
          }
          return (
            <Text key={at} style={[styles.assistantText, breakableText]}>
              <Pieces pieces={group.parts} {...(onOpenMemory === undefined ? {} : { onOpen: onOpenMemory })} />
            </Text>
          )
        }
        if (group.kind === "ui") {
          const control = group.segment
          return <UiControl key={at} spec={control.spec} answers={control.answers} {...(control.view === undefined ? {} : { view: control.view })} {...(onAct === undefined ? {} : { onAct })} />
        }
        const entries = entriesOf(group.refs, descriptors, { payload: blob, bundle })
        return <Gallery key={at} entries={entries} onOpen={(index) => onOpen(entries, index)} />
      })}
    </View>
  )
}

const styles = StyleSheet.create({
  // the legacy's stacks, measure for measure
  // the feed's gap is 10; the operator's word gets the same again below it,
  // so the answer stands off at twice the distance of any other row
  stackUser: { maxWidth: "86%", minWidth: 0, gap: 6, alignSelf: "flex-end", alignItems: "flex-end", marginBottom: 10 },
  fromCaption: { fontFamily: font.mono, fontSize: 11, color: color.inkMuted, marginRight: 4 },
  timeCaption: { fontSize: 10, color: color.inkMuted, marginRight: 6, marginTop: -2 },
  dividerRow: { alignItems: "center", marginVertical: 4 },
  divider: { fontSize: 14, letterSpacing: 2, color: color.inkMuted },
  stackAssistant: { alignSelf: "stretch", gap: 6 },
  stackProcess: { maxWidth: "100%", minWidth: 0, alignSelf: "stretch", gap: 6 },
  pending: { opacity: 0.6 },
  bubbleUser: {
    maxWidth: "100%",
    minWidth: 0,
    flexShrink: 1,
    borderRadius: 16,
    borderBottomRightRadius: 4,
    paddingHorizontal: 14,
    paddingVertical: 10,
    backgroundColor: color.accentGround,
  },
  bubbleUserText: { maxWidth: "100%", minWidth: 0, flexShrink: 1, color: color.accentGroundInk, fontSize: 15, lineHeight: 21 },
  assistantText: { maxWidth: "100%", minWidth: 0, flexShrink: 1, color: color.ink, fontSize: 15, lineHeight: 21 },
  processEvent: {
    maxWidth: "100%",
    minWidth: 0,
    borderLeftWidth: 2,
    borderLeftColor: color.border,
    paddingLeft: 10,
    paddingVertical: 4,
  },
  processText: { maxWidth: "100%", minWidth: 0, flexShrink: 1, color: color.inkMuted, fontFamily: font.mono, fontSize: 11, lineHeight: 16 },
  warn: { color: color.warn, fontSize: 11 },
  card: {
    borderWidth: 1,
    borderColor: color.border,
    backgroundColor: color.panel,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    maxWidth: 640,
    alignSelf: "flex-start",
  },
  cardTitleRow: { flexDirection: "row", alignItems: "center", gap: 7 },
  cardTitle: { fontWeight: "600", fontSize: 13, color: color.ink },
  cardPending: { color: color.inkMuted, fontSize: 12 },
  cardBody: { fontFamily: font.mono, fontSize: 12, marginTop: 5, lineHeight: 17, color: color.inkSecondary },
  chipRow: { alignItems: "center", marginVertical: 2 },
  chipSpinner: { marginRight: 6 },
  chipText: { fontSize: 11, color: color.inkMuted },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    borderWidth: 1,
    borderColor: color.border,
    borderRadius: 9,
    paddingHorizontal: 9,
    paddingVertical: 2,
    overflow: "hidden",
  },
})
