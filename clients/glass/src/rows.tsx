import { Ionicons } from "@expo/vector-icons"
import { createElement, useEffect, useState } from "react"
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, View } from "react-native"

import type { ClosureMeasure, JsonValue } from "../../packages/protocol/api"
import type { FeedItem } from "./feed"
import { stackFaceOf } from "./feed"
import { AttachmentGallery } from "./attachments"
import { formatSize, type GalleryEntry } from "./entry"
import { readCardsLive } from "./card-spec"
import { CardFaceView } from "./cards"
import { CHIP_ICON, ObjectChip } from "./chip"
import { headFace } from "./payload"
import { renderMarkdown } from "./prose"
import { color, font } from "../../packages/ui/theme"

/** How a row draws, and nothing else — what a row IS lives in feed.ts. */

/** An assistant's words read as MARKDOWN on the web glass — the same
 * one pipeline the document reader draws through (markdown.ts: raw
 * HTML escapes, links open beside, fences highlight; the shell injects
 * the one stylesheet). A user's words stay the words they typed, and a
 * platform without a DOM keeps plain text. */
const MarkdownBody = ({ text }: { text: string }) =>
  createElement("div", { className: "doc chat", dangerouslySetInnerHTML: { __html: renderMarkdown(text) } })

/** THE DOCUMENT GRAMMAR: the assistant's words ARE the document —
 * flat markdown on the feed's ground, the full column's width, no
 * bubble chrome (a bubble once framed every answer and the feed's
 * weight fell on the wrong side); the user's words are a quiet
 * compact reply on the trailing margin. The gallery rides above the
 * words, an attachments-only message stands as its gallery alone,
 * and the message draws as its ordered parts (§12.1) — a lifted card
 * face stands at its fence's own place IN the prose, never gathered
 * after the words (cards once pooled under the answer whole). */
/** The inline trace a joined turn hands its bubble (BubbleWithTrace):
 * the compact face of the acts that follow this document — flowed
 * INTO the last paragraph's own line on the web glass, because the
 * prose that ends "…:" is pointing at exactly this. A FACT, not a
 * control: it names the acts and opens nothing — deep inspection of
 * work lives on the record surface, and only a fault fans its own
 * rows out below (a problem never hides). */
export type InlineTrace = Readonly<{ label: string; tone: "ok" | "bad" | "pending" | "info" }>

/** ONE glyph vocabulary: the inline pill wears the same StepGlyph as
 * the block pill and the fault rows — a second iconography for the
 * same concept read as noise on a live glass (a gear inline, a check
 * in the rows). The spinner's motion already says "running". */
const tracePill = (trace: InlineTrace) =>
  createElement(
    "span",
    { className: `trace-pill${trace.tone === "bad" ? " bad" : ""}` },
    <StepGlyph key="glyph" tone={trace.tone} />,
    trace.label,
  )

export const BubbleView = ({
  item,
  isPending,
  attachments,
  onOpenAttachment,
  onCardAct,
  trace,
}: {
  item: Extract<FeedItem, { kind: "bubble" }>
  isPending?: boolean
  attachments?: readonly GalleryEntry[]
  onOpenAttachment?: (index: number) => void
  onCardAct?: (block: string, event: JsonValue) => void
  /** Present only when the caller joined a trailing work run into
   * this document's flow (web, assistant, words tail). */
  trace?: InlineTrace
}) => {
  const gallery = attachments !== undefined && attachments.length > 0
  const tail = item.parts.length - 1
  return (
    <View style={[item.side === "user" ? styles.stackUser : styles.stackAssistant, isPending === true && styles.pending]}>
      {gallery && <AttachmentGallery entries={attachments} onOpen={onOpenAttachment} />}
      {item.parts.map((part, at) =>
        part.kind === "card" ? (
          <CardFaceView key={`${part.face.block}·${at}`} face={part.face} onAct={onCardAct} />
        ) : item.side === "user" ? (
          <View key={`words·${at}`} style={styles.bubbleUser}>
            <Text style={styles.bubbleUserText}>{part.text}</Text>
          </View>
        ) : Platform.OS === "web" ? (
          trace !== undefined && at === tail ? (
            // The join: the wrapper dissolves into the parent flow
            // (display: contents), the LAST paragraph turns inline, and
            // The pill continues its own line — "Check: ⚙ bash".
            createElement(
              "div",
              { key: `words·${at}` },
              createElement("div", { className: "doc chat join", dangerouslySetInnerHTML: { __html: renderMarkdown(part.text) } }),
              tracePill(trace),
            )
          ) : (
            <MarkdownBody key={`words·${at}`} text={part.text} />
          )
        ) : (
          <Text key={`words·${at}`} style={styles.assistantText}>
            {part.text}
          </Text>
        ),
      )}
    </View>
  )
}

/** A turn whose acts follow its words: the trace flows inline after
 * the last paragraph (web, an assistant document, a words tail);
 * everywhere else the run stands as its block trace (StepsStack).
 * Stateless — the trace is a fact, not a control; only a fault brings
 * its rows out, always. */
export const BubbleWithTrace = ({
  item,
  cards,
  onExport,
  onMeasure,
  isPending,
  attachments,
  onOpenAttachment,
  onCardAct,
}: {
  item: Extract<FeedItem, { kind: "bubble" }>
  cards: readonly CardItem[]
  onExport?: (id: string) => void
  onMeasure?: (id: string) => Promise<ClosureMeasure>
  isPending?: boolean
  attachments?: readonly GalleryEntry[]
  onOpenAttachment?: (index: number) => void
  onCardAct?: (block: string, event: JsonValue) => void
}) => {
  const tail = item.parts[item.parts.length - 1]
  const joins = Platform.OS === "web" && item.side === "assistant" && tail !== undefined && tail.kind === "words"
  if (!joins) {
    return (
      <>
        <BubbleView item={item} isPending={isPending} attachments={attachments} onOpenAttachment={onOpenAttachment} onCardAct={onCardAct} />
        <StepsStack cards={cards} onExport={onExport} onMeasure={onMeasure} />
      </>
    )
  }
  const face = stackFaceOf(cards)
  const faults = cards.filter((c) => c.tone === "bad")
  return (
    <>
      <BubbleView
        item={item}
        isPending={isPending}
        attachments={attachments}
        onOpenAttachment={onOpenAttachment}
        onCardAct={onCardAct}
        trace={{ label: face.label, tone: face.tone }}
      />
      {faults.length > 0 && <StepGroup cards={faults} onExport={onExport} onMeasure={onMeasure} />}
    </>
  )
}

/** THE STEP GROUP: consecutive work steps stand as quiet lines
 * DIRECTLY on the feed's ground — no card, no frame, no dividers (a
 * bounded Settings-style inset once framed every run and the chrome
 * outweighed the words). Each row is one quiet line — status glyph,
 * name, the step's one human line (built by value in feed.ts) — with
 * the full record one tap away in an inset that keeps its own
 * surface, because a code record needs one. A failure shows its code
 * right under its line (§14.10: a problem is never one tap away); the
 * rare export action lives inside the expansion, not on every
 * collapsed row. */
type CardItem = Extract<FeedItem, { kind: "card" }>

/** Color is information, never decoration: only a fault wears color —
 * ok, pending and info stay greyscale (a green check on every routine
 * step celebrated nothing and pulled the eye from the words; the
 * pending spinner's MOTION is its signal, not its tint). */
const StepGlyph = ({ tone }: { tone: CardItem["tone"] }) => {
  if (tone === "pending") return <ActivityIndicator size={12} color={color.grip} />
  if (tone === "ok") return <Ionicons name="checkmark-circle" size={14} color={color.grip} />
  if (tone === "bad") return <Ionicons name="alert-circle" size={14} color={color.danger} />
  return <Ionicons name="ellipse-outline" size={11} color={color.grip} />
}

/** §10.6: the export's two gestures — the first tap states the gauge
 * the door answers (blocks · exact size), the second downloads. The
 * number IS the teaching: a step block is a block on the head's line,
 * its closure is the whole history up to it, and "12041 blocks" says so
 * before a byte leaves — a fact stated in place, never a warning modal.
 * Without a measure seam the single tap exports directly, as before. */
const ExportGauge = ({
  id,
  title,
  onExport,
  onMeasure,
}: {
  id: string
  title: string
  onExport: (id: string) => void
  onMeasure?: (id: string) => Promise<ClosureMeasure>
}) => {
  const [gauge, setGauge] = useState<ClosureMeasure | "pending" | Readonly<{ fault: string }> | undefined>(undefined)
  if (onMeasure === undefined || (gauge !== undefined && gauge !== "pending" && "fault" in gauge)) {
    return (
      <>
        {gauge !== undefined && gauge !== "pending" && "fault" in gauge && (
          <Text style={[styles.stepNote, styles.stepNoteBad]}>{gauge.fault}</Text>
        )}
        <Pressable accessibilityLabel={`Export ${title}`} style={styles.stepExport} onPress={() => onExport(id)} hitSlop={6}>
          <Ionicons name="share-outline" size={13} color={color.accent} />
          <Text style={styles.stepExportText}>Export</Text>
        </Pressable>
      </>
    )
  }
  if (gauge === undefined || gauge === "pending") {
    return (
      <Pressable
        accessibilityLabel={`Measure export of ${title}`}
        style={styles.stepExport}
        disabled={gauge === "pending"}
        onPress={() => {
          setGauge("pending")
          onMeasure(id).then(
            (measured) => setGauge(measured),
            (cause) => setGauge({ fault: cause instanceof Error ? cause.message : String(cause) }),
          )
        }}
        hitSlop={6}
      >
        {gauge === "pending" ? <ActivityIndicator size={12} color={color.grip} /> : <Ionicons name="share-outline" size={13} color={color.accent} />}
        <Text style={styles.stepExportText}>Export</Text>
      </Pressable>
    )
  }
  return (
    <View style={styles.exportGauge}>
      <Text style={styles.exportGaugeText}>{`${gauge.blocks} ${gauge.blocks === 1 ? "block" : "blocks"} · ${formatSize(gauge.bytes)}`}</Text>
      <Pressable accessibilityLabel={`Download ${title}`} style={styles.stepExport} onPress={() => onExport(id)} hitSlop={6}>
        <Ionicons name="download-outline" size={13} color={color.accent} />
        <Text style={styles.stepExportText}>Download</Text>
      </Pressable>
    </View>
  )
}

const StepRow = ({ item, onExport, onMeasure }: { item: CardItem; onExport?: (id: string) => void; onMeasure?: (id: string) => Promise<ClosureMeasure> }) => {
  const [expanded, setExpanded] = useState(false)
  const expandable = item.body !== "" && item.body !== item.preview
  const toggle = expandable ? () => setExpanded((now) => !now) : undefined
  const [line, ...tail] = item.preview.split("\n")
  return (
    <View style={styles.stepCell}>
      <Pressable style={styles.stepHead} onPress={toggle} accessibilityLabel={expandable ? (expanded ? "collapse" : "expand") : undefined}>
        <StepGlyph tone={item.tone} />
        <Text style={styles.stepTitle} numberOfLines={1}>
          {item.title}
        </Text>
        <Text style={styles.stepLine} numberOfLines={1}>
          {line}
        </Text>
        {expandable && <Ionicons name={expanded ? "chevron-down" : "chevron-forward"} size={12} color={color.grip} />}
      </Pressable>
      {tail.length > 0 && !expanded && (
        <Pressable onPress={toggle} disabled={!expandable}>
          <Text style={[styles.stepNote, item.tone === "bad" && styles.stepNoteBad]} numberOfLines={3}>
            {tail.join("\n")}
          </Text>
        </Pressable>
      )}
      {expanded && (
        <View style={styles.stepBody}>
          <Pressable onPress={toggle}>
            <Text style={styles.mono}>{item.body}</Text>
          </Pressable>
          {onExport !== undefined && <ExportGauge id={item.id} title={item.title} onExport={onExport} onMeasure={onMeasure} />}
        </View>
      )}
    </View>
  )
}

export const StepGroup = ({
  cards,
  onExport,
  onMeasure,
}: {
  cards: readonly CardItem[]
  onExport?: (id: string) => void
  onMeasure?: (id: string) => Promise<ClosureMeasure>
}) => (
  <View style={styles.steps}>
    {cards.map((item) => (
      <StepRow key={item.id} item={item} onExport={onExport} onMeasure={onMeasure} />
    ))}
  </View>
)

/** The block trace of a work run — ONE compact line at the acts' own
 * place: the glyph and the tool names, exactly what the fold hides
 * (stackFaceOf — the elision law: the trace names, never a bare
 * mark). A FACT, not a control: nothing expands — deep inspection of
 * work lives on the record surface. Only a fault brings its own rows
 * out, always and untoggled: a problem never hides. */
export const StepsStack = ({
  cards,
  onExport,
  onMeasure,
}: {
  cards: readonly CardItem[]
  onExport?: (id: string) => void
  onMeasure?: (id: string) => Promise<ClosureMeasure>
}) => {
  const face = stackFaceOf(cards)
  const faults = cards.filter((c) => c.tone === "bad")
  return (
    <View style={styles.steps}>
      <View style={styles.stackFace}>
        <StepGlyph tone={face.tone} />
        <Text style={[styles.stackLabel, face.tone === "bad" && styles.stepNoteBad]} numberOfLines={1}>
          {face.label}
        </Text>
      </View>
      {faults.length > 0 && <StepGroup cards={faults} onExport={onExport} onMeasure={onMeasure} />}
    </View>
  )
}

/** §7.5: the asterism — the scene break standing where a hidden
 * inter-head delivery bounded a turn. */
export const SceneBreak = () => (
  <View style={styles.sceneBreak}>
    <Text style={styles.sceneBreakText}>{"• • •"}</Text>
  </View>
)

/** §13.3: the spawned head's chip — the one object chip, head-tinted:
 * tap opens the head's own surface beside, tap again closes. The chip
 * only names the head; everything it shows lives in the surface the
 * tap mounts. */
export const HeadChipView = ({ item, open, onToggle }: { item: Extract<FeedItem, { kind: "head" }>; open: boolean; onToggle: () => void }) => (
  <ObjectChip
    icon={CHIP_ICON.head}
    name={headFace(item.head)}
    meta="head"
    tint={open ? "accent" : "plain"}
    disclosure={open ? "open" : "closed"}
    onPress={onToggle}
    accessibilityLabel={`head ${item.head}`}
  />
)

/** The streaming transient reads as the document too — the words
 * settle into the same flat face they streamed in, and card fences
 * lift LIVE (§12.1): a closed fence stands as its card the moment it
 * closes, an open one stays unseen until it does — the user meets the
 * control, never the streaming spec. The live face is inert: the
 * message has no block yet, so no act can name it — the landed face
 * replaces it and answers. */
export const TransientBubble = ({ text }: { text: string }) => (
  <View style={styles.stackAssistant}>
    {readCardsLive(text).map((segment, at) =>
      segment.kind === "card" ? (
        <View key={`card·${at}`} style={styles.inert}>
          <CardFaceView face={{ block: "", spec: segment.spec, answers: {} }} />
        </View>
      ) : Platform.OS === "web" ? (
        <MarkdownBody key={`words·${at}`} text={segment.text} />
      ) : (
        <Text key={`words·${at}`} style={styles.assistantText}>
          {segment.text}
        </Text>
      ),
    )}
  </View>
)

/** The line counts its own visible age: a quick pass shows no clock, a
 * long silent one states how long the user has been waiting. */
export const ProgressLine = ({ label }: { label: string }) => {
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    const started = Date.now()
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 1000)
    return () => clearInterval(timer)
  }, [])
  return (
    <View style={styles.progress}>
      <ActivityIndicator size="small" color={color.accent} />
      <Text style={styles.progressText}>{seconds >= 5 ? `${label} · ${seconds}s` : label}</Text>
    </View>
  )
}

const styles = StyleSheet.create({
  stackUser: { maxWidth: "86%", gap: 6, alignSelf: "flex-end", alignItems: "flex-end" },
  // The typographer's scene break (asterism): a hidden inter-head
  // delivery's turn boundary — quiet, centered, never a control.
  sceneBreak: { alignSelf: "center", paddingVertical: 10 },
  sceneBreakText: { fontSize: 27, letterSpacing: 7, color: color.inkMuted, opacity: 0.7 },
  stackAssistant: { alignSelf: "stretch", gap: 6 },
  inert: { pointerEvents: "none" },
  bubbleUser: {
    borderRadius: 16,
    borderBottomRightRadius: 4,
    paddingHorizontal: 14,
    paddingVertical: 10,
    backgroundColor: color.accentGround,
  },
  assistantText: { color: color.ink, fontSize: 15, lineHeight: 21 },
  bubbleUserText: { color: color.accentGroundInk, fontSize: 15, lineHeight: 21 },
  pending: { opacity: 0.6 },
  steps: { alignSelf: "stretch" },
  stackFace: { flexDirection: "row", alignItems: "center", gap: 7, alignSelf: "flex-start", minHeight: 22, paddingVertical: 2 },
  stackLabel: { fontFamily: font.mono, fontSize: 12, color: color.inkMuted },
  stepCell: { paddingVertical: 5, gap: 4 },
  stepHead: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 22 },
  stepTitle: { fontFamily: font.mono, fontSize: 12, color: color.inkSecondary, fontWeight: "600" },
  stepLine: { flex: 1, fontFamily: font.mono, fontSize: 12, color: color.inkMuted },
  stepNote: { fontFamily: font.mono, fontSize: 11, lineHeight: 15, color: color.inkMuted, paddingLeft: 22 },
  stepNoteBad: { color: color.dangerDeep },
  stepBody: {
    alignSelf: "stretch",
    backgroundColor: color.fill,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    marginLeft: 22,
    gap: 6,
  },
  stepExport: { flexDirection: "row", alignItems: "center", gap: 5, alignSelf: "flex-start", paddingVertical: 2 },
  stepExportText: { color: color.accent, fontSize: 12, fontWeight: "600" },
  exportGauge: { flexDirection: "row", alignItems: "center", gap: 10, alignSelf: "flex-start" },
  exportGaugeText: { fontFamily: font.mono, fontSize: 11, color: color.inkMuted },
  mono: { fontFamily: font.mono, fontSize: 12, lineHeight: 17, color: color.inkSecondary },
  progress: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 4 },
  progressText: { color: color.inkMuted, fontSize: 12, fontFamily: font.mono },
})
