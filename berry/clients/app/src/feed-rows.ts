import type { WireConversation, WireMessage } from "../../../server/wire.ts"
import { displayParts } from "./message-parts.ts"
import { parseJson } from "../../../utils/parse-json.cjs"

export type ToolCall = NonNullable<Extract<WireMessage, { role: "assistant" }>["calls"]>[number]
export type ToolResult = Extract<WireMessage, { role: "tool" }>
export type FeedEntry = Readonly<{ kind: "message"; id: string; message: WireMessage }>
  | Readonly<{ kind: "calls"; id: string; calls: readonly ToolCall[] }>

/** Group adjacent work across receipts, but never move calls across visible content. */
export function feedRows(messages: WireConversation["messages"]): readonly FeedEntry[] {
  const rows: FeedEntry[] = []
  let calls: ToolCall[] = []
  const flush = () => {
    if (calls.length) rows.push({ kind: "calls", id: calls[0]!.id, calls })
    calls = []
  }
  for (const message of messages) {
    if (message.session) { flush(); rows.push({ kind: "message", id: message.id, message }); continue }
    if (message.role === "tool" || ("source" in message && message.source === "machine")) continue
    const visible = message.role === "user" || displayParts(message).some(part => part.kind === "data" || part.text.trim() !== "")
    if (visible) { flush(); rows.push({ kind: "message", id: message.id, message }) }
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
