import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { decodeContent, isInvocation, readEvent, wakesInput, type ContentItem, type Event } from "../processor/record.ts"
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

/** A conversational event's passage, read from the event already decoded: an input's words, or the assistant's. */
const eventPassage = (memory: Memory, address: Address, event: Event, role?: string): Passage | undefined => {
  if (event.kind === "input") return { source: reference(address), role: role ?? (event.source === "machine" ? "machine" : "person"), ...excerpt(memory, event.content), via: event.origin?.via ?? "unspecified", from: event.origin?.from ?? "unspecified" }
  const parts = event.kind === "output" ? event.items.filter(item => !isInvocation(item)) : event.kind === "return" ? decodeContent(memory.get(event.value)!) : undefined
  return parts === undefined ? undefined : { source: reference(address), role: "assistant", ...excerpt(memory, parts), via: "conversation", from: "assistant" }
}

/** Only standing conversational events establish speaker attribution. Stored
 * summaries remain unattributed data; they cannot impersonate a person's input. */
export const passage = (memory: Memory, address: Address, role?: string): Passage => {
  const block = memory.get(address)
  if (block === undefined) throw new Error("reflection evidence does not stand")
  let event
  try { event = readEvent(memory, address) } catch { /* A source may be a document. */ }
  const held = event === undefined ? undefined : eventPassage(memory, address, event, role)
  if (held !== undefined) return held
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

const conversational = (memory: Memory, address: Address, event: Event, who: string | undefined, voice: boolean): Passage | undefined => {
  if ((event.kind !== "input" && event.kind !== "output" && event.kind !== "return") || event.source === "machine") return undefined
  const held = eventPassage(memory, address, event, event.kind === "input" ? voice && who !== "person" ? "heard" : "person" : undefined)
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

/** What a timeline scan brings back, oldest first: whether it met the head already read, and otherwise where it
 * stopped, at the latest instant at or before the watermark (`floor`), at the source's start (`whole`) or at its bound. */
type Scanned<Item> = Readonly<{ items: readonly Item[]; met: boolean; floor: number | undefined; whole: boolean }>
type Source<Head, Item> = Readonly<{
  key: (head: Head) => string
  scan: (head: Head, known: string | undefined, after: number) => Scanned<Item>
  /** The instant an item stands at, where it is a clock: a line's admission, a recording's utterance. */
  instant: (item: Item) => number | undefined
  /** The timed passages of the items after `floor`, all of them newer than `after`'s latest instant. */
  passages: (items: readonly Item[], floor: number | undefined, after: number) => readonly Timed[]
}>

/** One source's passages newer than a watermark, kept as the source grows. A source is append-only and its heads are
 * content addresses, so a newer head is read back only to the head already read and each event is read once; what
 * the reader has settled is let go. A scan back to the watermark per event made every commit of a long task cost the
 * whole line since the last word of the chat, and a long task quadratic (staging 2026-09-23, a 150-step task beside a
 * silent chat). A watermark below the one kept reads the source again. */
export class Timeline<Head, Item> {
  readonly #source: Source<Head, Item>
  #head: string | undefined
  /** The watermark the kept items answer: they are everything after the latest instant at or before it (`floor`). */
  #base = Number.NEGATIVE_INFINITY
  #floor: number | undefined
  #items: Item[] = []
  #version = 0
  #read: Readonly<{ after: number; version: number; passages: readonly Timed[] }> | undefined

  constructor(source: Source<Head, Item>) { this.#source = source }

  /** The passages newer than `after` at `head`; `skipped` when this read met the bound before the watermark. */
  read(head: Head, after: number): Readonly<{ passages: readonly Timed[]; skipped: boolean }> {
    const key = this.#source.key(head)
    let skipped = false
    if (this.#head === undefined || after < this.#base) skipped = this.#keep(this.#source.scan(head, undefined, after), key, after)
    else if (key !== this.#head) {
      const scanned = this.#source.scan(head, this.#head, this.#base)
      if (!scanned.met) skipped = this.#keep(scanned, key, this.#base)
      else {
        this.#head = key
        if (scanned.items.length) { this.#items.push(...scanned.items); this.#version++ }
      }
    }
    if (this.#read?.after === after && this.#read.version === this.#version) return { passages: this.#read.passages, skipped }
    const { start, floor } = this.#since(after)
    const passages = this.#source.passages(this.#items.slice(start), floor, after)
    this.#read = { after, version: this.#version, passages }
    return { passages, skipped }
  }

  /** The reader has settled everything through `through`: what stands at or before it is let go. */
  settle(through: number): void {
    if (this.#head === undefined || through <= this.#base) return
    const { start, floor } = this.#since(through)
    if (start > 0) { this.#items = this.#items.slice(start); this.#floor = floor; this.#version++ }
    this.#base = through
  }

  #keep(scanned: Scanned<Item>, key: string, base: number): boolean {
    this.#head = key
    this.#base = base
    this.#floor = scanned.floor
    this.#items = [...scanned.items]
    this.#version++
    return !scanned.whole && scanned.floor === undefined
  }

  /** Where the items newer than `after` begin: after the latest instant at or before it, or the kept floor. */
  #since(after: number): Readonly<{ start: number; floor: number | undefined }> {
    for (let index = this.#items.length - 1; index >= 0; index--) {
      const at = this.#source.instant(this.#items[index]!)
      if (at !== undefined && at <= after) return { start: index + 1, floor: at }
    }
    return { start: 0, floor: this.#floor }
  }
}

/** What a conversation line keeps for its timeline: an admission's clock, or a passage with what its instant and its
 * speaker are read from; a reply on a call that said nothing is kept for the speaker alone. */
type Kept =
  | Readonly<{ clock: number | undefined }>
  | Readonly<{ input: true; passage: Passage; wakes: boolean }>
  | Readonly<{ input: false; passage: Passage | undefined; replied: boolean | undefined }>

/** A conversation line's passages on the machine's clock. A scan stops at the first admission at or before the
 * watermark, at the head already read, or at `bound` events. An input takes the admission that answered it, a
 * response the admission that produced it; on a call, an input the reply after it did not answer is heard. */
export type LineTimeline = Timeline<Address, Kept>
export const lineTimeline = (memory: Memory, voice: boolean, bound = 65_536): LineTimeline => new Timeline<Address, Kept>({
  key: head => head.toString(),
  scan: (head, known, after) => {
    const reversed: Kept[] = []
    let cursor = head, floor: number | undefined, whole = false, met = false
    for (let steps = 0; ; steps++) {
      if (known !== undefined && cursor.toString() === known) { met = true; break }
      if (steps >= bound) break
      const event = readEvent(memory, cursor)
      if (event.kind === "origin" || event.kind === "frame") { whole = true; break }
      if (event.kind === "observation") {
        const at = observedAt(memory, event.value)
        if (at !== undefined && at <= after) { floor = at; break }
        reversed.push({ clock: at })
      } else if ((event.kind === "input" || event.kind === "output" || event.kind === "return") && event.source !== "machine") {
        const held = eventPassage(memory, cursor, event, event.kind === "input" ? "person" : undefined)
        const said = held?.text.trim() ? held : undefined
        if (event.kind === "input") { if (said !== undefined) reversed.push({ input: true, passage: said, wakes: wakesInput(event) }) }
        else {
          const replied = voice && event.kind === "output" ? event.items.length > 0 : undefined
          if (said !== undefined || replied !== undefined) reversed.push({ input: false, passage: said, replied })
        }
      }
      cursor = event.predecessor
    }
    return { items: reversed.reverse(), met, floor, whole }
  },
  instant: item => "clock" in item ? item.clock : undefined,
  passages: (items, floor, after) => {
    const next: (number | undefined)[] = new Array(items.length), heard: boolean[] = new Array(items.length)
    let seen: number | undefined, unanswered = false
    for (let index = items.length - 1; index >= 0; index--) {
      const item = items[index]!
      next[index] = seen
      if ("clock" in item) { if (item.clock !== undefined) seen = item.clock }
      else if (item.input) heard[index] = voice && (!item.wakes || unanswered)
      else if (item.replied !== undefined) unanswered = !item.replied
    }
    const passages: Timed[] = []
    let previous = floor
    items.forEach((item, index) => {
      if ("clock" in item) { if (item.clock !== undefined) previous = item.clock; return }
      if (item.passage === undefined) return
      const at = item.input ? next[index] ?? previous : previous ?? next[index]
      if (at === undefined || at > after) passages.push({ passage: item.input && heard[index] ? { ...item.passage, role: "heard" } : item.passage, at })
    })
    return passages
  },
})

type Uttered = Readonly<{ at: number; passage: Passage | undefined }>

/** A captured recording's words on the machine's clock, its start plus their offset, by its manifest's tail. The
 * person's own voice, as the speech stream attributed it, is the person; another voice or what the computer played is
 * heard, never the person's statement. Nothing for a recording whose start or rate the record does not show. */
export type RecordingTimeline = Timeline<string, Uttered>
export const recordingTimeline = (memory: Memory, metadata: Json | undefined, bound = 100_000): RecordingTimeline | undefined => {
  const began = isJsonObject(metadata) && typeof metadata["began"] === "string" ? Date.parse(metadata["began"]) : Number.NaN
  const rate = isJsonObject(metadata) && typeof metadata["rate"] === "number" && metadata["rate"] > 0 ? metadata["rate"] : undefined
  if (!Number.isFinite(began) || rate === undefined) return undefined
  return new Timeline<string, Uttered>({
    key: tail => tail,
    scan: (tail, known, after) => {
      const reversed: Uttered[] = []
      let cursor: Json | undefined = tail, floor: number | undefined, met = false
      for (let count = 0; typeof cursor === "string"; count++) {
        if (cursor === known) { met = true; break }
        if (count >= bound) return { items: reversed.reverse(), met, floor, whole: false }
        const chunk = decodeJson(memory.get(parseReference(cursor, "recording tail"))!.data())
        if (!isJsonObject(chunk) || typeof chunk["value"] !== "string") break
        const value = decodeJson(memory.get(parseReference(chunk["value"], "recording chunk value"))!.data())
        if (isJsonObject(value) && value["kind"] === "utterance" && typeof value["text"] === "string" && typeof value["start"] === "number") {
          const at = began + Math.round(value["start"] / rate * 1000)
          if (at <= after) { floor = at; break }
          const label = value["played"] === true ? "computer" : isJsonObject(value["owner"]) && typeof value["owner"]["label"] === "string" ? value["owner"]["label"] : "unknown voice"
          const text = value["text"].slice(0, 8000)
          reversed.push({ at, passage: text.trim() ? { source: cursor, role: label === "owner" ? "person" : "heard", text, complete: value["text"].length <= 8000, via: "recording", from: label } : undefined })
        }
        cursor = chunk["previous"]
      }
      return { items: reversed.reverse(), met, floor, whole: true }
    },
    instant: item => item.at,
    passages: items => items.flatMap(item => item.passage === undefined ? [] : [{ passage: item.passage, at: item.at }]),
  })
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
