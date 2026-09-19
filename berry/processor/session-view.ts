import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { contextDescriptorAt } from "./context-descriptor.ts"
import { decodeContent, isInvocation, readEvent, requestId, type Event, type EventReader } from "./record.ts"
import { decodeJson, isJsonObject } from "../utils/json.ts"

/** How much of a session's request and of its newest words a view carries: enough to tell sessions apart and to
 * say what each is at, never a transcript. */
export const REQUEST_GLIMPSE = 300
export const DOING_GLIMPSE = 160
/** How far back a session's line is read for its newest words: a bound, so a view costs the same at any length. */
const DOING_REACH = 96

const glimpse = (text: string, bound: number): string => {
  const flat = text.replace(/\s+/g, " ").trim()
  return flat.length <= bound ? flat : `${flat.slice(0, bound - 1)}…`
}

/** What a session was asked, in the words of its argument: a task's request, a summary's source, or nothing. */
export const sessionRequest = (memory: Pick<Memory, "get">, argument: Address): string | undefined => {
  try {
    const value = decodeJson(memory.get(argument)!.data())
    if (!isJsonObject(value)) return undefined
    for (const key of ["request", "source"]) { const held = value[key]; if (typeof held === "string" && held.trim() !== "") return glimpse(held, REQUEST_GLIMPSE) }
    return undefined
  } catch { return undefined }
}

/** The ending of a session the person, or a line on their word, interrupted: the machine's own value, so every reader
 * of the record tells a cancelled session from one that ended with a result. */
export type Cancellation = Readonly<{ cancelled: true; by: string; reason?: string }>
export const CANCELLED_BY_PERSON = "person"

/** Whether a line ended cancelled, read from its return: the machine's cancellation value, or nothing. */
export const sessionCancelled = (memory: Pick<Memory, "get">, head: Address, read: EventReader | ((address: Address) => Event) = address => readEvent(memory, address)): Cancellation | undefined => {
  try {
    let cursor: Address | undefined = head
    for (let steps = 0; cursor !== undefined && steps < 16; steps++) {
      const event: Event = read(cursor)
      if (event.kind === "origin" || event.kind === "frame") return undefined
      if (event.kind !== "return") { cursor = event.predecessor; continue }
      const parts = decodeContent(memory.get(event.value)!)
      if (parts.length !== 1 || parts[0]!.kind !== "data") return undefined
      const value = decodeJson(memory.get(parts[0]!.address)!.data())
      if (!isJsonObject(value) || value["cancelled"] !== true || typeof value["by"] !== "string") return undefined
      return { cancelled: true, by: value["by"], ...(typeof value["reason"] === "string" ? { reason: value["reason"] } : {}) }
    }
    return undefined
  } catch { return undefined }
}

/** A tool's name from the block an invocation names: a context descriptor's or a definition's. */
const toolNameOf = (memory: Pick<Memory, "get">, tool: Address): string => {
  const descriptor = contextDescriptorAt(memory, tool)
  if (descriptor !== undefined) return descriptor.name
  try { const value = decodeJson(memory.get(tool)!.data()); return isJsonObject(value) && typeof value["name"] === "string" ? value["name"] : "?" } catch { return "?" }
}

/** How much of what a session holds and heard a view carries: a few things, each a line. */
export const HOLDS_ITEMS = 5
export const HOLDS_GLIMPSE = 110
export const HEARD_ITEMS = 3
const HOLDS_REACH = 256
/** The arguments that say what a call was about: the search, the page, the file, the command, the ask of a skill. */
const SUBJECT_KEYS = ["query", "url", "path", "file", "title", "command", "request", "site", "name"] as const

/** What a call was about: the first of the subject keys its argument names, or nothing. */
const subjectOf = (memory: Pick<Memory, "get">, argument: Address): string | undefined => {
  try {
    const value = decodeJson(memory.get(argument)!.data())
    if (isJsonObject(value)) for (const key of SUBJECT_KEYS) { const found = value[key]; if (typeof found === "string" && found.trim() !== "") return found }
  } catch { /* An argument that is no JSON object names no subject. */ }
  return undefined
}

/** What a session holds, read from its own line newest first: what its calls were about, the searches it ran, the
 * pages it opened, the files it touched, the asks it gave its skills, each as `tool: subject`. A request that goes
 * on with a page or a file is told from one about another by this, never by the session's first words alone. */
export const sessionHolds = (memory: Pick<Memory, "get">, head: Address, read: EventReader | ((address: Address) => Event) = address => readEvent(memory, address)): readonly string[] => {
  const held: string[] = []
  let cursor: Address | undefined = head
  for (let steps = 0; cursor !== undefined && steps < HOLDS_REACH && held.length < HOLDS_ITEMS; steps++) {
    let event: Event
    try { event = read(cursor) } catch { break }
    if (event.kind === "origin" || event.kind === "frame") break
    if (event.kind === "output") {
      for (const item of [...event.items].reverse()) {
        if (!("tool" in item) || held.length >= HOLDS_ITEMS) continue
        const subject = subjectOf(memory, item.argument)
        if (subject === undefined) continue
        const line = glimpse(`${toolNameOf(memory, item.tool)}: ${subject}`, HOLDS_GLIMPSE)
        if (!held.includes(line)) held.push(line)
      }
    }
    cursor = event.predecessor
  }
  return held
}

/** How many of the things a session made a view carries, newest first. */
export const MADE_ITEMS = 6
const FILE_WRITERS: readonly string[] = ["write_file", "edit_file"]

/** What a session made, read from its own line newest first: the files its writes put in place, each by its path,
 * and the screens it stored, each as `screen: title`. Read from the receipts, so a write that was refused made
 * nothing, and kept apart from `holds`, which rolls: five newer searches pushed a site's file out of the view, and
 * nothing in it said the file stood (phone call 2026-09-19). */
export const sessionMade = (memory: Pick<Memory, "get">, head: Address, read: EventReader | ((address: Address) => Event) = address => readEvent(memory, address), bounds: Readonly<{ reach?: number }> = {}): readonly string[] => {
  const made: string[] = []
  const receipts = new Map<string, Address>()
  let cursor: Address | undefined = head
  for (let steps = 0; cursor !== undefined && steps < (bounds.reach ?? HOLDS_REACH) && made.length < MADE_ITEMS; steps++) {
    let event: Event
    try { event = read(cursor) } catch { break }
    if (event.kind === "origin" || event.kind === "frame") break
    if (event.kind === "result") receipts.set(requestId(event.request, event.slot), event.value)
    if (event.kind === "output") {
      const calls = event.items.filter(isInvocation)
      for (let slot = calls.length - 1; slot >= 0 && made.length < MADE_ITEMS; slot--) {
        const receipt = receipts.get(requestId(cursor, slot))
        if (receipt === undefined) continue
        let thing: string | undefined
        try {
          const name = toolNameOf(memory, calls[slot]!.tool), value = decodeJson(memory.get(receipt)!.data())
          if (!isJsonObject(value)) continue
          if (FILE_WRITERS.includes(name) && typeof value["file"] === "string") { const argument = decodeJson(memory.get(calls[slot]!.argument)!.data()); if (isJsonObject(argument) && typeof argument["path"] === "string") thing = argument["path"] }
          else if (name === "store" && typeof value["title"] === "string" && (typeof value["content"] === "string" || typeof value["url"] === "string")) thing = `screen: ${value["title"]}`
        } catch { /* A receipt or an argument that does not read names nothing made. */ }
        if (thing === undefined) continue
        const line = glimpse(thing, HOLDS_GLIMPSE)
        if (!made.includes(line)) made.push(line)
      }
    }
    cursor = event.predecessor
  }
  return made
}

/** The words a session heard after it was launched, newest first: refinements routed into it, answers to its
 * questions. A task's subject moves with them, so a view that shows only the first request shows a stale one. */
export const sessionHeard = (memory: Pick<Memory, "get">, head: Address, read: EventReader | ((address: Address) => Event) = address => readEvent(memory, address), bounds: Readonly<{ items?: number; glimpse?: number; reach?: number }> = {}): readonly string[] => {
  const heard: string[] = []
  const items = bounds.items ?? HEARD_ITEMS, reach = bounds.reach ?? HOLDS_REACH
  let cursor: Address | undefined = head
  for (let steps = 0; cursor !== undefined && steps < reach && heard.length < items; steps++) {
    let event: Event
    try { event = read(cursor) } catch { break }
    if (event.kind === "origin" || event.kind === "frame") break
    if (event.kind === "input" && event.source !== "machine") {
      const words = event.content.flatMap(part => part.kind === "text" ? [part.text] : []).join(" ").trim()
      if (words !== "") heard.push(glimpse(words, bounds.glimpse ?? DOING_GLIMPSE))
    }
    cursor = event.predecessor
  }
  return heard
}

/** One call of a session's line as its receipt shows it: its identity, `<request>:<slot>`, which a process it started
 * carries too, the tool, what the call was about, and how it came out, `failed` with the head of the fault when the
 * receipt is the machine's failure value or a command's exit other than zero, `pending` while no receipt stands. */
export type SessionCall = Readonly<{ id: string; tool: string; subject?: string; outcome: "ok" | "failed" | "pending"; error?: string }>

/** A session's calls, newest first, each with its outcome read from its receipt: what `holds` says a call was about,
 * this says of how it ended, so a return that speaks of a step can be read against the step (phone 2026-09-19: a
 * task returned that its page was published, and no call of its line had made one). */
export const sessionCalls = (memory: Pick<Memory, "get">, head: Address, read: EventReader | ((address: Address) => Event) = address => readEvent(memory, address), bounds: Readonly<{ items?: number; reach?: number }> = {}): readonly SessionCall[] => {
  const calls: SessionCall[] = []
  const receipts = new Map<string, Address>()
  const items = bounds.items ?? HOLDS_ITEMS, reach = bounds.reach ?? HOLDS_REACH
  let cursor: Address | undefined = head
  for (let steps = 0; cursor !== undefined && steps < reach && calls.length < items; steps++) {
    let event: Event
    try { event = read(cursor) } catch { break }
    if (event.kind === "origin" || event.kind === "frame") break
    if (event.kind === "result") receipts.set(requestId(event.request, event.slot), event.value)
    if (event.kind === "output") {
      const invoked = event.items.filter(isInvocation)
      for (let slot = invoked.length - 1; slot >= 0 && calls.length < items; slot--) {
        const id = requestId(cursor, slot), receipt = receipts.get(id), subject = subjectOf(memory, invoked[slot]!.argument)
        let outcome: SessionCall["outcome"] = receipt === undefined ? "pending" : "ok", error: string | undefined
        try {
          const value = receipt === undefined ? undefined : decodeJson(memory.get(receipt)!.data())
          if (isJsonObject(value) && typeof value["error"] === "string") { outcome = "failed"; error = glimpse(value["error"], DOING_GLIMPSE) }
          else if (isJsonObject(value) && typeof value["exitCode"] === "number" && value["exitCode"] !== 0) { outcome = "failed"; error = glimpse(`exit ${value["exitCode"]}${typeof value["stderr"] === "string" && value["stderr"].trim() !== "" ? `: ${value["stderr"]}` : ""}`, DOING_GLIMPSE) }
        } catch { /* A receipt that is no JSON value says nothing of a failure. */ }
        calls.push({ id, tool: toolNameOf(memory, invoked[slot]!.tool), ...(subject === undefined ? {} : { subject: glimpse(subject, HOLDS_GLIMPSE) }), outcome, ...(error === undefined ? {} : { error }) })
      }
    }
    cursor = event.predecessor
  }
  return calls
}

/** What a session is at now, read from its line newest first: its newest words, or the tools its newest step
 * called, or the newest words it heard; the first of these that stands within reach. */
export const sessionDoing = (memory: Pick<Memory, "get">, head: Address, read: EventReader | ((address: Address) => Event) = address => readEvent(memory, address)): string | undefined => {
  let cursor: Address | undefined = head
  for (let steps = 0; cursor !== undefined && steps < DOING_REACH; steps++) {
    let event: Event
    try { event = read(cursor) } catch { return undefined }
    if (event.kind === "origin" || event.kind === "frame") return undefined
    if (event.kind === "output") {
      const words = event.items.flatMap(item => item.kind === "text" ? [item.text] : []).join(" ").trim()
      if (words !== "") return glimpse(words, DOING_GLIMPSE)
      const calls = event.items.flatMap(item => "tool" in item ? [toolNameOf(memory, item.tool)] : [])
      if (calls.length > 0) return glimpse(`calling ${[...new Set(calls)].join(", ")}`, DOING_GLIMPSE)
    }
    if (event.kind === "return") {
      try { const words = decodeContent(memory.get(event.value)!).flatMap(part => part.kind === "text" ? [part.text] : []).join(" ").trim(); if (words !== "") return glimpse(`ended: ${words}`, DOING_GLIMPSE) } catch { /* a return without words says nothing */ }
    }
    if (event.kind === "input" && event.source !== "machine") {
      const words = event.content.flatMap(part => part.kind === "text" ? [part.text] : []).join(" ").trim()
      if (words !== "") return glimpse(`heard: ${words}`, DOING_GLIMPSE)
    }
    cursor = event.predecessor
  }
  return undefined
}
