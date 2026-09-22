import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { decodeContent, isInvocation, readEvent, type ContentItem } from "../processor/record.ts"
import { reference } from "../processor/references.ts"
import { decodeUtf8 } from "../utils/utf8.ts"
import type { Json } from "../utils/json.ts"
import { callSpeakers } from "./transcript.ts"

export type Passage = Readonly<{ source: string; role: string; text: string; complete: boolean; via: string; from: string }>

const excerpt = (memory: Memory, parts: readonly ContentItem[]): Readonly<{ text: string; complete: boolean }> => {
  let text = "", complete = true
  for (const part of parts) {
    if (part.kind === "text") text += part.text + "\n"
    else if (/^(text\/|application\/json$)/.test(part.mediaType)) {
      const bytes = memory.get(part.address)!.data()
      text += decodeUtf8(bytes.subarray(0, 16000), false) + "\n"
      if (bytes.length > 16000) complete = false
    } else complete = false
    if (text.length > 8000) { complete = false; break }
  }
  return { text: text.slice(0, 8000), complete }
}

/** Only standing conversational events establish speaker attribution. Stored
 * summaries remain unattributed data; they cannot impersonate a person's input. */
export const passage = (memory: Memory, address: Address, role?: string): Passage => {
  const block = memory.get(address)
  if (block === undefined) throw new Error("reflection evidence does not stand")
  let event
  try { event = readEvent(memory, address) } catch { /* A source may be a document. */ }
  if (event?.kind === "input") return { source: reference(address), role: role ?? (event.source === "machine" ? "machine" : "person"), ...excerpt(memory, event.content), via: event.origin?.via ?? "unspecified", from: event.origin?.from ?? "unspecified" }
  const parts = event?.kind === "output" ? event.items.filter(item => !isInvocation(item)) : event?.kind === "return" ? decodeContent(memory.get(event.value)!) : undefined
  if (parts !== undefined) return { source: reference(address), role: "assistant", ...excerpt(memory, parts), via: "conversation", from: "assistant" }
  return { source: reference(address), role: "unattributed", text: decodeUtf8(block.data().subarray(0, 16000), false).slice(0, 8000), complete: block.data().length <= 8000, via: "document", from: "unknown" }
}

/** Bounded recent episodes, including responses so outcomes can be distinguished
 * from proposals. No hidden reasoning or internal tool output becomes user speech. */
export const episodes = (memory: Memory, head: Address, voice: boolean, pending?: Readonly<{ after: string | null; limit: number }>): Readonly<{ passages: readonly Passage[]; inputs: readonly string[] }> => {
  if (pending !== undefined && (!Number.isSafeInteger(pending.limit) || pending.limit < 1 || pending.limit > 16)) throw new Error("reflection passage limit must be between 1 and 16")
  const passages: Passage[] = []
  const speaker = callSpeakers()
  let cursor = head
  let boundary = false, context = 0
  for (let steps = 0; steps < 4096; steps++) {
    const event = readEvent(memory, cursor)
    if (event.kind === "origin" || event.kind === "frame") { boundary = true; break }
    const who = voice ? speaker(event) : undefined
    if (event.kind === "input" && event.source !== "machine") {
      const held = passage(memory, cursor, voice && who !== "person" ? "heard" : "person")
      if (held.text.trim()) passages.push(held)
    } else if ((event.kind === "output" || event.kind === "return") && event.source !== "machine") {
      const held = passage(memory, cursor)
      if (held.text.trim()) passages.push(held)
    }
    if (pending === undefined && passages.length >= 16) break
    if (pending?.after === reference(cursor)) { boundary = true; context = passages.length }
    if (pending !== undefined && boundary && passages.length - context >= pending.limit) break
    cursor = event.predecessor
  }
  passages.reverse()
  let selected = passages
  if (pending !== undefined) {
    const at = pending.after === null ? -1 : passages.findIndex(held => held.source === pending.after)
    if (!boundary || pending.after !== null && at < 0) throw new Error("reflection cursor is outside the bounded conversation scan")
    // Drain the oldest unacknowledged portion. Filling remaining space with
    // prior context preserves weak signals without skipping a busy conversation.
    let end = Math.min(passages.length, at + 1 + pending.limit)
    const next = passages.findIndex((held, index) => index > at && held.role === "person")
    // Passive audio and assistant-only passages have no review cursor of their
    // own. Keep context near the next person input instead of parking forever
    // on a page that contains nothing the observer can acknowledge.
    if (next >= end) end = next + 1
    selected = passages.slice(Math.max(0, end - pending.limit), end)
  }
  return { passages: selected, inputs: selected.filter(held => held.role === "person").map(held => held.source) }
}

export const passagesJson = (passages: readonly Passage[]): Json => passages.map(held => ({ ...held }))

/** Context may expose the input's Content address rather than its event address.
 * Resolve that spelling through the actual line before assigning a speaker. */
export const attributedSources = (memory: Memory, heads: readonly Readonly<{ head: Address; voice: boolean }>[], addresses: readonly Address[]): readonly Passage[] => {
  const wanted = new Map(addresses.map(address => [address.toString(), address]))
  const found = new Map<string, Passage>()
  for (const { head, voice } of heads) {
    let cursor = head
    const speaker = callSpeakers()
    for (let steps = 0; steps < 4096 && found.size < wanted.size; steps++) {
      const event = readEvent(memory, cursor)
      if (event.kind === "origin" || event.kind === "frame") break
      const who = voice ? speaker(event) : undefined
      if (event.kind === "input" || event.kind === "output" || event.kind === "return") {
        const content = event.kind === "return" ? event.value : event.contentAddress
        for (const address of [cursor, ...(content === undefined ? [] : [content])]) if (wanted.has(address.toString())) {
          found.set(address.toString(), passage(memory, cursor, event.kind === "input" && voice && who !== "person" ? "heard" : undefined))
        }
      }
      cursor = event.predecessor
    }
  }
  return [...new Map(addresses.map(address => {
    const held = found.get(address.toString()) ?? passage(memory, address)
    return [held.source, held] as const
  })).values()]
}
