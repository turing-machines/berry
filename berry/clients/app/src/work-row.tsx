import { Ionicons } from "@expo/vector-icons"
import { useState } from "react"
import { Pressable, StyleSheet, Text, View } from "react-native"
import type { WireBlock } from "../../../server/wire.ts"
import type { BubbleSegment, WorkPiece } from "./feed.ts"
import type { AttachmentEntry } from "./attachments.tsx"
import { Gallery, entriesOf, sizeLabel } from "./attachments.tsx"
import { color, font } from "./theme.ts"

/**
 * THE ONE WORK ROW (SSOT): every piece of work chrome — a tool call
 * with its result, a process event card — draws as ONE quiet disclosure
 * line, the platform's own grammar: a small chevron, a muted label, no
 * ground, no status dot; a tap opens the details in place and a second
 * tap closes them. A consecutive run folds into the same single line
 * whether one record arrived or many. Status is words, never a circle:
 * a failure names itself in the label; pending trails an ellipsis.
 */

const processLabel = (piece: Extract<WorkPiece, { kind: "process" }>): string => {
  const meta = piece.meta
  if (meta === undefined) return "process"
  const bare = meta.process.replace(/^process:/, "")
  const [hex = "", slot] = bare.split(":")
  const size = piece.fold !== undefined ? sizeLabel(piece.fold.bytes) : meta.bytes === undefined ? undefined : sizeLabel(meta.bytes)
  return [
    `process #${hex.slice(0, 12)}${slot === undefined ? "" : `:${slot}`}`,
    meta.event,
    ...(piece.fold === undefined ? [] : [`${piece.fold.events} events`]),
    ...(size === undefined ? [] : [size]),
  ].join(" · ")
}

const nameOf = (piece: WorkPiece): string => (piece.kind === "card" ? piece.title : "process")

/** The collapsed line's words: a lone piece speaks its own full title;
 * a run counts itself and names its distinct steps in order. */
const labelOf = (pieces: readonly WorkPiece[]): string => {
  const lone = pieces[0]
  if (pieces.length === 1 && lone !== undefined) return lone.kind === "process" ? processLabel(lone) : lone.title
  const names: string[] = []
  for (const piece of pieces) {
    const name = nameOf(piece)
    if (names[names.length - 1] !== name) names.push(name)
  }
  const shown = names.slice(0, 4)
  return `${pieces.length} steps · ${shown.join(" · ")}${names.length > shown.length ? " · …" : ""}`
}

const Detail = ({
  piece,
  blob,
  bundle,
  descriptors,
  onOpen,
}: {
  piece: WorkPiece
  blob: (descriptor: string) => string
  bundle: (root: string) => string
  descriptors: ReadonlyMap<string, WireBlock>
  onOpen: (entries: readonly AttachmentEntry[], index: number) => void
}) => {
  if (piece.kind === "card") {
    return (
      <View style={styles.piece}>
        <Text style={styles.pieceTitle} numberOfLines={1}>
          {piece.title}
          {piece.tone === "bad" ? <Text style={styles.failed}> — failed</Text> : null}
          {piece.tone === "pending" ? " …" : ""}
        </Text>
        {piece.body === "" ? null : (
          <Text style={styles.pieceBody} numberOfLines={16}>
            {piece.body}
          </Text>
        )}
      </View>
    )
  }
  const media = piece.segments.filter((held): held is Extract<BubbleSegment, { kind: "media" }> => held.kind === "media")
  const words = piece.segments.filter((held): held is Extract<BubbleSegment, { kind: "text" }> => held.kind === "text")
  const entries = entriesOf(media, descriptors, { payload: blob, bundle })
  return (
    <View style={[styles.piece, piece.pending === true && styles.pending]}>
      <Text style={styles.pieceTitle} numberOfLines={1}>
        {processLabel(piece)}
      </Text>
      {words.map((part, at) => (
        <Text key={at} style={styles.pieceBody} numberOfLines={16}>
          {part.text}
        </Text>
      ))}
      {entries.length > 0 && <Gallery entries={entries} onOpen={(index) => onOpen(entries, index)} />}
    </View>
  )
}

export const WorkRow = ({
  id,
  pieces,
  blob,
  bundle,
  descriptors,
  onOpen,
}: {
  id: string
  pieces: readonly WorkPiece[]
  blob: (descriptor: string) => string
  bundle: (root: string) => string
  descriptors: ReadonlyMap<string, WireBlock>
  onOpen: (entries: readonly AttachmentEntry[], index: number) => void
}) => {
  const [open, setOpen] = useState(false)
  const failed = pieces.filter((piece) => piece.kind === "card" && piece.tone === "bad").length
  const busy = pieces.some((piece) => (piece.kind === "card" ? piece.tone === "pending" : piece.pending === true))
  return (
    <View>
      <Pressable
        style={styles.line}
        onPress={() => setOpen((held) => !held)}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={`${open ? "collapse" : "expand"} ${labelOf(pieces)}`}
        hitSlop={4}
      >
        <Ionicons name={open ? "chevron-down" : "chevron-forward"} size={11} color={color.inkFaint} />
        <Text style={styles.label} numberOfLines={1}>
          {labelOf(pieces)}
          {busy ? " …" : ""}
        </Text>
        {failed > 0 && <Text style={styles.failed}>{pieces.length === 1 ? "failed" : `${failed} failed`}</Text>}
      </Pressable>
      {open && (
        <View style={styles.details}>
          {pieces.map((piece) => (
            <Detail key={`${id}-${piece.id}`} piece={piece} blob={blob} bundle={bundle} descriptors={descriptors} onOpen={onOpen} />
          ))}
        </View>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  line: { flexDirection: "row", alignItems: "center", gap: 6, paddingVertical: 3, alignSelf: "flex-start", maxWidth: "100%" },
  label: { flexShrink: 1, fontSize: 12, color: color.inkMuted },
  failed: { fontSize: 12, color: color.danger },
  details: { gap: 8, paddingLeft: 17, paddingTop: 2, paddingBottom: 4, alignSelf: "stretch" },
  piece: { gap: 3 },
  pieceTitle: { fontSize: 12, fontWeight: "600", color: color.inkSecondary },
  pieceBody: { fontFamily: font.mono, fontSize: 12, lineHeight: 17, color: color.inkSecondary, maxWidth: "100%" },
  pending: { opacity: 0.6 },
})
