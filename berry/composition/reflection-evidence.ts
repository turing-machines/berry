import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { decodeContent, isInvocation, readEvent, type ContentItem } from "../processor/record.ts"
import { reference } from "../processor/references.ts"
import { decodeUtf8 } from "../utils/utf8.ts"
import { decodeJson, isJsonObject, type Json } from "../utils/json.ts"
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

/** The latest passages of a conversation, including responses so outcomes can be distinguished from proposals. No
 * hidden reasoning or internal tool output becomes user speech. */
export const episodes = (memory: Memory, head: Address, voice: boolean): Readonly<{ passages: readonly Passage[]; inputs: readonly string[] }> => {
  const passages: Passage[] = []
  const speaker = callSpeakers()
  let cursor = head
  for (let steps = 0; steps < 4096 && passages.length < 16; steps++) {
    const event = readEvent(memory, cursor)
    if (event.kind === "origin" || event.kind === "frame") break
    const held = conversational(memory, cursor, event, voice ? speaker(event) : undefined, voice)
    if (held !== undefined) passages.push(held)
    cursor = event.predecessor
  }
  passages.reverse()
  return { passages, inputs: passages.filter(held => held.role === "person").map(held => held.source) }
}

const conversational = (memory: Memory, address: Address, event: ReturnType<typeof readEvent>, who: string | undefined, voice: boolean): Passage | undefined => {
  let held: Passage | undefined
  if (event.kind === "input" && event.source !== "machine") held = passage(memory, address, voice && who !== "person" ? "heard" : "person")
  else if ((event.kind === "output" || event.kind === "return") && event.source !== "machine") held = passage(memory, address)
  return held?.text.trim() ? held : undefined
}

/** A passage with the machine's instant, where the line shows one. The record keeps no clock of its own: each
 * admission's observation carries the instant the machine saw (`utc`). An input takes the admission that answered
 * it, a response the admission that produced it. */
export type Timed = Readonly<{ passage: Passage; at: number | undefined }>

/** One stretch of a conversation, closed off by quiet on the machine's clock. `end` is its last input of the person,
 * the cursor a review of it acknowledges. */
export type Episode = Readonly<{ passages: readonly Timed[]; end: string; last: number | undefined }>

const observedAt = (memory: Memory, value: Address): number | undefined => {
  try {
    const held = decodeJson(memory.get(value)!.data())
    const at = isJsonObject(held) && typeof held["utc"] === "string" ? Date.parse(held["utc"]) : Number.NaN
    return Number.isFinite(at) ? at : undefined
  } catch { return undefined }
}

/** A conversation's passages after a cursor, oldest first, each with its instant. The scan is bounded; `whole` says
 * whether it reached the cursor (or the line's start). */
export const timeline = (memory: Memory, head: Address, voice: boolean, after: string | null, bound = 65_536): Readonly<{ passages: readonly Timed[]; whole: boolean }> => {
  const reversed: ({ passage: Passage; input: boolean } | { at: number | undefined })[] = []
  const speaker = callSpeakers()
  let cursor = head, whole = false
  for (let steps = 0; steps < bound; steps++) {
    if (after !== null && reference(cursor) === after) { whole = true; break }
    const event = readEvent(memory, cursor)
    if (event.kind === "origin" || event.kind === "frame") { whole = after === null; break }
    if (event.kind === "observation") reversed.push({ at: observedAt(memory, event.value) })
    else {
      const held = conversational(memory, cursor, event, voice ? speaker(event) : undefined, voice)
      if (held !== undefined) reversed.push({ passage: held, input: event.kind === "input" })
    }
    cursor = event.predecessor
  }
  const forward = reversed.reverse()
  const following: (number | undefined)[] = new Array(forward.length)
  let seen: number | undefined
  for (let index = forward.length - 1; index >= 0; index--) {
    following[index] = seen
    const item = forward[index]!
    if ("at" in item && item.at !== undefined) seen = item.at
  }
  const passages: Timed[] = []
  let previous: number | undefined
  forward.forEach((item, index) => {
    if (!("passage" in item)) { if (item.at !== undefined) previous = item.at; return }
    const next = following[index]
    passages.push({ passage: item.passage, at: item.input ? next ?? previous : previous ?? next })
  })
  return { passages, whole }
}

/** Episodes split where the person spoke again after more than `quietMs` of quiet. Passages before the first input of
 * the person join the first episode; a stretch with no input of the person has no cursor and joins the next. */
export const segment = (passages: readonly Timed[], quietMs: number): readonly Episode[] => {
  const episodes: Episode[] = []
  let current: Timed[] = [], last: number | undefined, end: string | undefined
  for (const timed of passages) {
    const person = timed.passage.role === "person"
    if (person && end !== undefined && timed.at !== undefined && last !== undefined && timed.at - last > quietMs) {
      episodes.push({ passages: current, end, last })
      current = []; end = undefined
    }
    current.push(timed)
    if (timed.at !== undefined) last = Math.max(last ?? timed.at, timed.at)
    if (person) end = timed.passage.source
  }
  if (end !== undefined) episodes.push({ passages: current, end, last })
  return episodes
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
