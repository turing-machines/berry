import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { decodeContent, isInvocation, readEvent, type ContentItem } from "../processor/record.ts"
import { parseReference, reference } from "../processor/references.ts"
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

/** A passage with the machine's instant (milliseconds), where the record shows one. The record keeps no clock of its
 * own: each admission's observation carries the instant the machine saw (`utc`); an input takes the admission that
 * answered it, a response the admission that produced it. A recording's words take its start plus their offset. */
export type Timed = Readonly<{ passage: Passage; at: number | undefined }>

const observedAt = (memory: Memory, value: Address): number | undefined => {
  try {
    const held = decodeJson(memory.get(value)!.data())
    const at = isJsonObject(held) && typeof held["utc"] === "string" ? Date.parse(held["utc"]) : Number.NaN
    return Number.isFinite(at) ? at : undefined
  } catch { return undefined }
}

/** A conversation line's passages newer than `after`, oldest first. The scan stops at the first admission at or
 * before `after`, and at `bound` events; `whole` says whether it reached that admission or the line's start. */
export const lineTimeline = (memory: Memory, head: Address, voice: boolean, after: number, bound = 65_536): Readonly<{ passages: readonly Timed[]; whole: boolean }> => {
  const reversed: ({ passage: Passage; input: boolean } | { at: number | undefined })[] = []
  const speaker = callSpeakers()
  let cursor = head, whole = false, floor: number | undefined
  for (let steps = 0; steps < bound; steps++) {
    const event = readEvent(memory, cursor)
    if (event.kind === "origin" || event.kind === "frame") { whole = true; break }
    if (event.kind === "observation") {
      const at = observedAt(memory, event.value)
      if (at !== undefined && at <= after) { whole = true; floor = at; break }
      reversed.push({ at })
    } else {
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
  let previous = floor
  forward.forEach((item, index) => {
    if (!("passage" in item)) { if (item.at !== undefined) previous = item.at; return }
    const next = following[index]
    const at = item.input ? next ?? previous : previous ?? next
    if (at === undefined || at > after) passages.push({ passage: item.passage, at })
  })
  return { passages, whole }
}

/** A captured recording's words newer than `after`, oldest first. The person's own voice, as the speech stream
 * attributed it, is the person; another voice or what the computer played is heard, never the person's statement. */
export const recordingTimeline = (memory: Memory, manifest: Readonly<Record<string, Json>>, after: number): readonly Timed[] => {
  const metadata = typeof manifest["metadata"] === "string" ? decodeJson(memory.get(parseReference(manifest["metadata"], "recording metadata"))!.data()) : undefined
  const began = isJsonObject(metadata) && typeof metadata["began"] === "string" ? Date.parse(metadata["began"]) : Number.NaN
  const rate = isJsonObject(metadata) && typeof metadata["rate"] === "number" && metadata["rate"] > 0 ? metadata["rate"] : undefined
  if (!Number.isFinite(began) || rate === undefined) return []
  const passages: Timed[] = []
  let tail = manifest["tail"]
  for (let count = 0; typeof tail === "string" && count < 100_000; count++) {
    const chunk = decodeJson(memory.get(parseReference(tail, "recording tail"))!.data())
    if (!isJsonObject(chunk) || typeof chunk["value"] !== "string") break
    const value = decodeJson(memory.get(parseReference(chunk["value"], "recording chunk value"))!.data())
    if (isJsonObject(value) && value["kind"] === "utterance" && typeof value["text"] === "string" && typeof value["start"] === "number") {
      const at = began + Math.round(value["start"] / rate * 1000)
      if (at <= after) break
      const label = value["played"] === true ? "computer" : isJsonObject(value["owner"]) && typeof value["owner"]["label"] === "string" ? value["owner"]["label"] : "unknown voice"
      const text = value["text"].slice(0, 8000)
      if (text.trim()) passages.push({ passage: { source: tail, role: label === "owner" ? "person" : "heard", text, complete: value["text"].length <= 8000, via: "recording", from: label }, at })
    }
    tail = chunk["previous"]
  }
  return passages.reverse()
}

/** One stretch of the person's interaction with the machine, on any channel, closed off by quiet. */
export type Episode = Readonly<{ passages: readonly Timed[]; from: number; to: number }>

/** Episodes of an ordered timeline, split wherever nothing happened on any channel for more than `quietMs`. */
export const segment = (passages: readonly (Timed & { at: number })[], quietMs: number): readonly Episode[] => {
  const episodes: Episode[] = []
  let current: (Timed & { at: number })[] = []
  for (const timed of passages) {
    const last = current.at(-1)
    if (last !== undefined && timed.at - last.at > quietMs) { episodes.push({ passages: current, from: current[0]!.at, to: last.at }); current = [] }
    current.push(timed)
  }
  if (current.length) episodes.push({ passages: current, from: current[0]!.at, to: current.at(-1)!.at })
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
