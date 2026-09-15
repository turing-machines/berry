import type { WireConversation, WireMessage } from "../../../server/wire.ts"
import { displayParts } from "./message-parts.ts"
import { parseJson } from "../../../utils/parse-json.cjs"

export type ToolCall = NonNullable<Extract<WireMessage, { role: "assistant" }>["calls"]>[number]
export type ToolResult = Extract<WireMessage, { role: "tool" }>
export type FeedEntry = Readonly<{ kind: "message"; id: string; message: WireMessage; time?: string }>
  | Readonly<{ kind: "calls"; id: string; calls: readonly ToolCall[] }>
  | Readonly<{ kind: "day"; id: string; label: string }>

const dayKey = (date: Date): string => `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`
const startOfDay = (date: Date): number => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()

/** The day a message belongs to, the way a messenger names it: today, yesterday, then the date. */
export const dayLabel = (time: Date, now: Date): string => {
  const days = Math.round((startOfDay(now) - startOfDay(time)) / 86_400_000)
  if (days === 0) return "Today"
  if (days === 1) return "Yesterday"
  return time.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric", ...(time.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) })
}

export const timeLabel = (time: string): string => {
  const date = new Date(time)
  return Number.isFinite(date.getTime()) ? date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }) : ""
}

/** Group adjacent work across receipts, but never move calls across visible content. A day separator
 * precedes the first message of each day that carries an admission time. */
export function feedRows(messages: WireConversation["messages"], now = new Date()): readonly FeedEntry[] {
  const rows: FeedEntry[] = []
  let calls: ToolCall[] = []
  let day: string | undefined
  const flush = () => {
    if (calls.length) rows.push({ kind: "calls", id: calls[0]!.id, calls })
    calls = []
  }
  const place = (message: WireConversation["messages"][number]) => {
    flush()
    const time = message.time !== undefined && Number.isFinite(Date.parse(message.time)) ? message.time : undefined
    if (time !== undefined) {
      const date = new Date(time), key = dayKey(date)
      if (key !== day) { day = key; rows.push({ kind: "day", id: key, label: dayLabel(date, now) }) }
    }
    rows.push({ kind: "message", id: message.id, message, ...(time === undefined ? {} : { time }) })
  }
  for (const message of messages) {
    if (message.session) { place(message); continue }
    if (message.role === "tool" || ("source" in message && message.source === "machine")) continue
    const visible = message.role === "user" || displayParts(message).some(part => part.kind === "data" || part.text.trim() !== "")
    if (visible) place(message)
    if (message.role === "assistant") calls.push(...(message.calls ?? []))
  }
  flush()
  return rows
}

export function callState(call: ToolCall, result: ToolResult | undefined, busy: boolean): "running" | "returned" | "failed" | "incomplete" {
  if (!result) return busy ? "running" : "incomplete"
  for (const part of result.content) {
    if (part.kind !== "text" || !part.text.trimStart().startsWith("{")) continue
    try {
      const value = parseJson(part.text) as { invocation?: unknown; status?: unknown; error?: unknown } | null
      if (value?.invocation === call.id && value.status === "running") return busy ? "running" : "incomplete"
      if (typeof value?.error === "string" && value.error) return "failed"
    } catch { /* An arbitrary tool's prose is not a lifecycle receipt. */ }
  }
  return "returned"
}
