import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { contextDescriptorAt } from "./context-descriptor.ts"
import { decodeContent, readEvent, type Event, type EventReader } from "./record.ts"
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
