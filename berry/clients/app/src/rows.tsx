import { Ionicons } from "@expo/vector-icons"
import { createElement, useState } from "react"
import { Platform, Pressable, StyleSheet, Text, View, type TextStyle } from "react-native"
import type { WireMessage, WirePart, WireJson } from "../../../server/wire.ts"
import { parseJson } from "../../../utils/parse-json.cjs"
import { dataEntries, Gallery, type MediaEntry } from "./attachments.tsx"
import { renderMarkdown } from "./prose.ts"
import { color, font } from "./theme.ts"
import { readCards, foldAnswers } from "./card-spec.ts"
import { CardFaceView } from "./cards.tsx"
import { screenReport } from "./screen-report.ts"

const breakable: TextStyle & Readonly<{ overflowWrap?: "anywhere"; wordBreak?: "break-word" }> = Platform.OS === "web"
  ? { overflowWrap: "anywhere", wordBreak: "break-word" }
  : {}

const TextPart = ({ part, assistant, onScreen }: Readonly<{ part: Extract<WirePart, { kind: "text" }>; assistant: boolean; onScreen(address: string): void }>) => {
  if (part.text === "") return null
  if (assistant && Platform.OS === "web") return createElement("div", { className: "doc", onClick: (event: React.MouseEvent) => {
    const link = (event.target as HTMLElement).closest?.("[data-screen]")
    const address = link?.getAttribute("data-screen")
    if (address) { event.preventDefault(); onScreen(address) }
  }, dangerouslySetInnerHTML: { __html: renderMarkdown(part.text) } })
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

const Content = ({ parts, assistant, source, onMedia, onScreen, address, answers, onReport }: Readonly<{
  parts: readonly WirePart[]
  assistant: boolean
  source(address: string): string
  onMedia(entries: readonly MediaEntry[], index: number): void
  onScreen(address: string): void
  address?: string
  answers: readonly WireJson[]
  onReport(address: string, event: WireJson): void
}>) => {
  const entries = dataEntries(parts, source)
  let mediaIndex = 0
  return parts.map((part, index) => {
    if (part.kind === "text") {
      if (!assistant || address === undefined) return <TextPart key={index} part={part} assistant={assistant} onScreen={onScreen} />
      return readCards(part.text).map((segment, at) => segment.kind === "words"
        ? <TextPart key={`${index}:${at}`} part={{ kind: "text", text: segment.text }} assistant onScreen={onScreen} />
        : <CardFaceView key={`${index}:${at}`} face={{ block: address, spec: segment.spec, answers: foldAnswers(answers) }} onAct={onReport} />)
    }
    const at = mediaIndex
    mediaIndex += 1
    const entry = entries[at]
    return entry === undefined ? null : <Gallery key={index} entries={[entry]} onOpen={() => onMedia(entries, at)} />
  })
}

export const FeedRow = ({ message, results, source, onMedia, onScreen, answers, onReport }: Readonly<{
  message: WireMessage
  results: ReadonlyMap<string, Extract<WireMessage, { call: string }>>
  source(address: string): string
  onMedia(entries: readonly MediaEntry[], index: number): void
  onScreen(address: string): void
  answers: readonly WireJson[]
  onReport(address: string, event: WireJson): void
}>) => {
  if ("source" in message && message.source === "machine") return null
  const report = screenReport(message)
  if (report !== undefined) return <Disclosure label={report.fault === undefined ? "Screen interaction" : "Screen error"} detail={JSON.stringify(report.event ?? report.fault, null, 2)} />
  if (message.role === "user") return (
    <View style={styles.userStack}>
      <Content parts={message.content} assistant={false} source={source} onMedia={onMedia} onScreen={onScreen} answers={answers} onReport={onReport} />
    </View>
  )
  if (message.role === "tool") return null
  return (
    <View style={styles.assistantStack}>
      <Content parts={message.content} assistant source={source} onMedia={onMedia} onScreen={onScreen} {...(message.address === undefined ? {} : { address: message.address })} answers={answers} onReport={onReport} />
      {(message.calls ?? []).map((call) => {
        const result = results.get(call.id)
        const returned = result === undefined ? [] : [result.address, ...result.content.map((part) => part.text ?? (part.kind === "data" ? `${part.mediaType} ${part.address}` : ""))]
        const running = result?.role === "tool" && result.content.some(part => {
          if (part.kind !== "text") return false
          try {
            const receipt = parseJson(part.text) as { invocation?: unknown; status?: unknown } | null
            return receipt?.invocation === call.id && receipt.status === "running"
          } catch { return false }
        })
        return <Disclosure key={call.id} label={call.tool} detail={[JSON.stringify(call.args, null, 2), ...returned].join("\n→ ")} pending={result === undefined || running} />
      })}
    </View>
  )
}

const styles = StyleSheet.create({
  userStack: { maxWidth: "86%", minWidth: 0, gap: 6, alignSelf: "flex-end", alignItems: "flex-end", marginBottom: 10 },
  assistantStack: { alignSelf: "stretch", gap: 8 },
  userText: { maxWidth: "100%", minWidth: 0, flexShrink: 1, color: color.accentGroundInk, fontSize: 15, lineHeight: 21, borderRadius: 16, borderBottomRightRadius: 4, paddingHorizontal: 14, paddingVertical: 10, backgroundColor: color.accentGround },
  assistantText: { maxWidth: "100%", minWidth: 0, flexShrink: 1, color: color.ink, fontSize: 15, lineHeight: 21 },
  work: { alignSelf: "stretch", borderLeftWidth: 2, borderLeftColor: color.border, paddingLeft: 10, paddingVertical: 3, gap: 6 },
  workHead: { flexDirection: "row", alignItems: "center", gap: 6 },
  workLabel: { flex: 1, color: color.inkMuted, fontFamily: font.mono, fontSize: 11 },
  pending: { color: color.inkMuted, fontSize: 10 },
  workDetail: { color: color.inkSecondary, fontFamily: font.mono, fontSize: 11, lineHeight: 16, paddingLeft: 18 },
})
