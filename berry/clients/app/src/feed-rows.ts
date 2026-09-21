import { isReply, type WireConversation, type WireJson, type WireMessage } from "../../../server/wire.ts"
import { displayParts } from "./message-parts.ts"
import { parseJson } from "../../../utils/parse-json.cjs"
import { isJsonObject } from "../../../utils/json.ts"

export type ToolCall = NonNullable<Extract<WireMessage, { role: "assistant" }>["calls"]>[number]
export type ToolResult = Extract<WireMessage, { role: "tool" }>
export type FeedEntry = Readonly<{ kind: "message"; id: string; message: WireMessage; time?: string }>
  | Readonly<{ kind: "day"; id: string; label: string }>

/** The one time an entry of the feed stands at, whatever it is: a chip at its session's or recording's own beginning,
 * a message at its admission. Days are told and stamps are written from this alone, so a chip and a message are
 * ordered and dated by one law and a day's label never lands between entries of the same day. */
export const entryTime = (message: WireMessage & Readonly<{ time?: string }>): string | undefined => {
  const time = message.session?.began ?? message.recording?.began ?? message.time
  return time !== undefined && Number.isFinite(Date.parse(time)) ? time : undefined
}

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
/** Whether a message stands in a feed the way a messenger reads: tool work and the machine's own lines never do. In a
 * call's transcript every word Berry said stands, beside a tool call too: there the words were spoken aloud, where in
 * a chat words beside calls are the step's own note (desktop 2026-09-19: "Looking for the news", said with the task's
 * call, was heard and never shown). */
const stands = (message: WireMessage, spoken = false): boolean => {
  // A recording's chip stands in the feed like a call's; in a transcript, every heard line and every gap stands.
  const heard = message.gap !== undefined || (message.origin?.via === "host:recordings" && message.recording === undefined && message.content.some(part => part.kind === "text" && part.text.trim() !== ""))
  if (message.session || message.recording || heard) return true
  if (message.role === "tool" || ("source" in message && message.source === "machine")) return false
  if (message.role !== "user" && !displayParts(message).some(part => part.kind === "data" || part.text.trim() !== "")) return false
  return spoken || isReply(message) || message.role !== "assistant"
}

export function feedRows(messages: WireConversation["messages"], now = new Date(), spoken = false): readonly FeedEntry[] {
  const rows: FeedEntry[] = []
  let day: string | undefined
  for (const message of messages) {
    if (!stands(message, spoken)) continue
    const time = entryTime(message)
    if (time !== undefined) {
      const date = new Date(time), key = dayKey(date)
      if (key !== day) { day = key; rows.push({ kind: "day", id: key, label: dayLabel(date, now) }) }
    }
    rows.push({ kind: "message", id: message.id, message, ...(time === undefined ? {} : { time }) })
  }
  return rows
}

/** Words beside tool calls that begin mid-sentence are the tail of hidden working, not something said to the person. */
export type CallState = "running" | "returned" | "failed" | "incomplete"
export type ActivityLine = Readonly<{ kind: "day"; id: string; label: string }>
  | Readonly<{ kind: "note"; id: string; text: string }>
  | Readonly<{ kind: "call"; id: string; text: string; detail?: string; state: CallState }>

const gist = (value: unknown, limit = 80): string => {
  if (typeof value !== "string") return ""
  const text = value.replace(/\s+/g, " ").trim()
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text
}
const site = (url: string): string => { try { const value = new URL(url); return gist(value.hostname + (value.pathname === "/" ? "" : value.pathname), 60) } catch { return gist(url, 60) } }
const when = (iso: string): string => {
  const date = new Date(iso)
  return Number.isFinite(date.getTime()) ? date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : iso
}
const fields = (args: WireJson): Readonly<Record<string, unknown>> => isJsonObject(args) ? args : {}

/** What a call was, as a person would say it: the tool's kind and the one thing it was about, never its fields. */
export const callWords = (tool: string, args: WireJson): string => {
  const a = fields(args)
  const of = (key: string, limit = 80): string => gist(a[key], limit)
  if (/search/.test(tool)) return of("query") ? `Searched the web for “${of("query")}”` : "Searched the web"
  if (/fetch/.test(tool)) return of("url") ? `Read a page at ${site(of("url", 200))}` : "Read a web page"
  if (/browser|page|navigate/.test(tool)) return of("url") ? `Opened ${site(of("url", 200))} in the browser` : a.action === "close" ? "Closed a browser page" : "Used the browser"
  if (/^exec$|^spawn$|shell|command/.test(tool)) return of("command") ? `Ran a command: ${of("command")}` : "Ran a command"
  if (tool === "stdin") return "Typed into a running command"
  if (tool === "stop") return "Stopped a running command"
  if (/^read/.test(tool)) return of("path") ? `Read ${of("path")}` : "Read a file"
  if (/^write|^edit|^append/.test(tool)) return of("path") ? `Wrote ${of("path")}` : "Wrote a file"
  if (/^list/.test(tool)) return of("path") ? `Looked through ${of("path")}` : "Looked through the files"
  if (/^delete|^remove/.test(tool)) return of("path") ? `Deleted ${of("path")}` : "Deleted a file"
  if (tool === "load") return "Read saved information"
  if (tool === "store") return "Saved information"
  if (/recall|history|diff|referrers/.test(tool)) return "Looked back at earlier work"
  if (tool === "task") return "Started a task"
  if (tool === "call") return "Started another step"
  if (tool === "send") return "Sent a message to a task"
  if (tool === "interrupt") return "Stopped a task"
  if (tool === "timer") return a.op === "cancel" ? "Cancelled a reminder" : a.op === "list" ? "Checked the reminders" : of("at") ? `Set a reminder for ${when(of("at"))}` : "Set a reminder"
  if (tool === "recording") return a.op === "open" ? "Started a recording" : a.op === "close" ? "Finished a recording" : a.op === "list" ? "Checked the recordings" : "Added to a recording"
  if (tool === "mcp") return of("action") ? `Used a connected tool: ${of("action")}` : "Used a connected tool"
  if (/summar/.test(tool)) return "Summarized"
  return `Used ${tool.replace(/[_-]+/g, " ")}`
}

const firstLine = (value: unknown): string => typeof value === "string" ? gist(value.split("\n").find(line => line.trim() !== "") ?? "", 120) : ""
const size = (bytes: number): string => bytes < 1024 ? `${bytes} bytes` : bytes < 1048576 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1048576).toFixed(1)} MB`

/** What came of a call, in a line: a failure's words, a command's exit and first line, a file's size, a count. */
export const callDetail = (result: ToolResult | undefined, state: CallState): string | undefined => {
  if (result === undefined) return state === "running" ? "Working…" : undefined
  const text = result.content.map(part => part.kind === "text" ? part.text : "").join(" ").trim()
  let value: unknown
  try { value = parseJson(text) } catch { value = undefined }
  if (isJsonObject(value)) {
    if (typeof value.error === "string" && value.error) return `Failed: ${gist(value.error, 160)}`
    if (typeof value.exitCode === "number") {
      const out = firstLine(value.stdout) || firstLine(value.stderr)
      return value.exitCode === 0 ? (out ? `Done: ${out}` : "Done") : `Exited with ${value.exitCode}${out ? `: ${out}` : ""}`
    }
    if (typeof value.outcome === "string" && typeof value.bytes === "number") return `${value.outcome}, ${size(value.bytes)}`
    if (Array.isArray(value.results)) return `${value.results.length} results`
    if (typeof value.status === "string") return value.status === "pending" ? "Pending" : gist(value.status, 40)
    return undefined
  }
  return text ? gist(text, 160) : undefined
}

/** A session's line as its work reads: what it said to the person as the feed shows it, and between those, a line
 * per thing it did with the step's own note, in the order they happened. The chat's feed hides the work; a task's
 * pane is where a person who opened the task reads it. */
export type StreamEntry = FeedEntry | Extract<ActivityLine, { kind: "note" | "call" }>
export function streamRows(messages: WireConversation["messages"], busy: boolean, now = new Date()): readonly StreamEntry[] {
  const results = new Map(messages.flatMap(message => message.role === "tool" ? [[message.call, message] as const] : []))
  const rows: StreamEntry[] = []
  let day: string | undefined
  for (const message of messages) {
    const shown = stands(message)
    const update = message.origin?.via === "computation" && message.role === "user" && "source" in message && message.source === "machine"
    const calls = message.role === "assistant" && !message.session ? message.calls ?? [] : []
    if (!shown && !update && calls.length === 0 && !(message.role === "assistant" && message.working)) continue
    const time = entryTime(message)
    if (time !== undefined) {
      const date = new Date(time), key = dayKey(date)
      if (key !== day) { day = key; rows.push({ kind: "day", id: key, label: dayLabel(date, now) }) }
    }
    if (shown) rows.push({ kind: "message", id: message.id, message, ...(time === undefined ? {} : { time }) })
    else {
      const note = message.content.flatMap(part => part.kind === "text" ? [part.text] : []).join("").replace(/\s+/g, " ").trim()
      if (note !== "") rows.push({ kind: "note", id: `${message.at ?? message.id}:note`, text: update ? `Update: ${note}` : note.length > 600 ? `${note.slice(0, 599)}…` : note })
    }
    for (const [slot, call] of calls.entries()) {
      const result = results.get(call.id)
      const state = callState(call, result, busy)
      // A call its generation still writes says how much of it has come; the line and its spinner are any running call's.
      const detail = call.forming !== undefined && result === undefined ? `Preparing… ${size(call.forming)}` : callDetail(result, state)
      rows.push({ kind: "call", id: message.at === undefined ? call.id : `${message.at}:${slot}`, text: callWords(call.tool, call.args), ...(detail === undefined ? {} : { detail }), state })
    }
  }
  return rows
}

export function callState(call: ToolCall, result: ToolResult | undefined, busy: boolean): CallState {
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

/** How a session stands, in a word a person reads: what it is at while it is open, and once it has ended which of
 * the three ways it ended, the machine's one fact on the wire, with how long it ran. Every list reads it here, the
 * chip, the card, the session's pane. A failed task never reads as one that ended with a result (phone tape
 * 2026-09-20T00:22-00:25Z: a task whose generation had failed stood as "Ended · 2:59", as a success does). */
export const sessionStanding = (session: Readonly<{ status: string; busy: boolean; doing?: string; cancelled?: true; failed?: true }>, ran?: string): string =>
  session.status !== "terminal" ? doingWords(session) : session.cancelled === true ? "Stopped" : `${session.failed === true ? "Failed" : "Ended"}${ran === undefined ? "" : ` · ${ran}`}`

/** What a session is at, in the words a person expects: the machine says `calling web_search`, a person reads
 * "Searching the web…"; a session that waits says so. */
export const doingWords = (session: Readonly<{ busy: boolean; doing?: string; status?: string }>): string => {
  if (!session.busy) return session.status === "ready" ? "Paused" : "Waiting for you"
  if (session.doing === "finishing") return "Finishing up…"
  const tool = /^calling ([a-z0-9_.-]+)/i.exec(session.doing ?? "")?.[1]
  if (tool !== undefined) return ACTIVITY.find(([pattern]) => pattern.test(tool))?.[1] ?? "Working…"
  return session.busy ? "Working…" : "Waiting for you"
}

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
