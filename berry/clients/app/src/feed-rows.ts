import type { WireConversation, WireJson, WireMessage } from "../../../server/wire.ts"
import { displayParts } from "./message-parts.ts"
import { parseJson } from "../../../utils/parse-json.cjs"

export type ToolCall = NonNullable<Extract<WireMessage, { role: "assistant" }>["calls"]>[number]
export type ToolResult = Extract<WireMessage, { role: "tool" }>
export type FeedEntry = Readonly<{ kind: "message"; id: string; message: WireMessage; time?: string }>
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

/** Visible messages only, the way a messenger reads: tool work never enters the feed. A day separator
 * precedes the first message of each day that carries an admission time. */
export function feedRows(messages: WireConversation["messages"], now = new Date()): readonly FeedEntry[] {
  const rows: FeedEntry[] = []
  let day: string | undefined
  for (const message of messages) {
    if (!message.session) {
      if (message.role === "tool" || ("source" in message && message.source === "machine")) continue
      if (message.role !== "user" && !displayParts(message).some(part => part.kind === "data" || part.text.trim() !== "")) continue
      if (message.role === "assistant" && isWorkingFragment(message)) continue
    }
    const time = message.time !== undefined && Number.isFinite(Date.parse(message.time)) ? message.time : undefined
    if (time !== undefined) {
      const date = new Date(time), key = dayKey(date)
      if (key !== day) { day = key; rows.push({ kind: "day", id: key, label: dayLabel(date, now) }) }
    }
    rows.push({ kind: "message", id: message.id, message, ...(time === undefined ? {} : { time }) })
  }
  return rows
}

/** Words beside tool calls that begin mid-sentence are the tail of hidden working, not something said to the person. */
export const isWorkingFragment = (message: WireMessage): boolean => {
  if (message.role !== "assistant" || !(message.calls?.length)) return false
  const words = message.content.flatMap(part => part.kind === "text" ? [part.text] : []).join("").trim()
  return words !== "" && /^[a-z]/.test(words) && !message.content.some(part => part.kind === "data")
}

export type ActivityCall = Readonly<{ id: string; tool: string; args: WireJson; state: "running" | "returned" | "failed" | "incomplete"; result?: string }>
export type ActivityStep = Readonly<{ id: string; time?: string; words?: string; calls: readonly ActivityCall[] }>

const RESULT_LIMIT = 600
const resultExcerpt = (result: ToolResult): string =>
  result.content.map(part => part.kind === "text" ? part.text : `[${part.mediaType}]`).join(" ").replace(/\s+/g, " ").trim().slice(0, RESULT_LIMIT)

/** What happened inside the work the feed keeps out of sight: every generation that made calls is a step, its
 * calls in order with their outcome and a short receipt, the way a log reads for whoever opens it. */
export function activitySteps(messages: WireConversation["messages"], busy: boolean): readonly ActivityStep[] {
  const results = new Map(messages.flatMap(message => message.role === "tool" ? [[message.call, message] as const] : []))
  const steps: ActivityStep[] = []
  for (const message of messages) {
    if (message.role !== "assistant" || message.session || !message.calls?.length) continue
    const words = message.content.flatMap(part => part.kind === "text" ? [part.text.trim()] : []).filter(Boolean).join(" ")
    const time = message.time !== undefined && Number.isFinite(Date.parse(message.time)) ? message.time : undefined
    steps.push({ id: message.id, ...(time === undefined ? {} : { time }), ...(words === "" ? {} : { words }), calls: message.calls.map(call => {
      const result = results.get(call.id)
      return { id: call.id, tool: call.tool, args: call.args, state: callState(call, result, busy), ...(result === undefined ? {} : { result: resultExcerpt(result) }) }
    }) })
  }
  return steps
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

const ACTIVITY: readonly (readonly [RegExp, string])[] = [
  [/search/, "Searching the web…"],
  [/browser|page|navigate/, "Looking at a web page…"],
  [/exec|shell|command|run/, "Working on the computer…"],
  [/read|load|list|history|diff|referrers/, "Reading…"],
  [/write|store|edit|save/, "Saving…"],
  [/launch|spawn|send|stdin|stop/, "Running a task…"],
]

/** What the machine is doing right now, in the words a person expects from a companion: a running tool
 * names an activity, otherwise it is thinking. Nothing while it is idle; the details never reach the feed. */
export function workStatus(messages: WireConversation["messages"], busy: boolean): string | undefined {
  if (!busy) return undefined
  const results = new Map(messages.flatMap(message => message.role === "tool" ? [[message.call, message] as const] : []))
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!
    if (message.role !== "assistant") continue
    const running = (message.calls ?? []).find(call => callState(call, results.get(call.id), true) === "running")
    if (running === undefined) break
    return ACTIVITY.find(([pattern]) => pattern.test(running.tool))?.[1] ?? "Working…"
  }
  return "Thinking…"
}
