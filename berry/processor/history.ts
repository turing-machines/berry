import type { Json } from "../utils/json.ts"
import { decodeJson, isJsonObject, jsonObject } from "../utils/json.ts"
import { decodeUtf8 } from "../utils/utf8.ts"
import { binaryMediaType } from "../utils/media.ts"
import { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { decodeContent, invocationAt, isInvocation, readEvent, type Content } from "./record.ts"
import { reference } from "./references.ts"

/** The events of one line from `end` back to its origin or frame, or to `begin`, oldest first: what the continuation
 * language's `history(head)` reads and what the machine's own routines are handed of a finished call. Each event
 * carries its address; an origin's or a frame's argument; an input's content; an output's items, with invocations
 * named; a result's, return's or rejection's value. `retain` sees every address the reading touched, for a
 * continuation's bindings; `toolName` names an invocation's tool, or its address stands. */
/** A record value lowered to JSON: every Address spelled as a reference and seen by `retain`, undefined fields dropped. */
export const plainJson = (item: unknown, retain: (address: Address) => void): Json => {
  if (item instanceof Address) { retain(item); return reference(item) }
  if (Array.isArray(item)) return item.map(held => plainJson(held, retain))
  if (item !== null && typeof item === "object") return Object.fromEntries(Object.entries(item).filter(([, value]) => value !== undefined).map(([key, value]) => [key, plainJson(value, retain)]))
  return item as Json
}

export function historyEvents(memory: Pick<Memory, "get">, end: Address, begin: Address | undefined,
  options: Readonly<{ retain?: (address: Address) => void; toolName?: (tool: Address) => string | undefined }> = {}): Json[] {
  const retain = options.retain ?? (() => {})
  const plain = (item: unknown): Json => plainJson(item, retain)
  const content = (items: Content): Json => items.map(item => item.kind === "text" ? { kind: "text", text: item.text } : {
    kind: "data", address: plain(item.address), mediaType: item.mediaType,
    ...(item.mediaType === "application/json" ? { value: decodeJson(memory.get(item.address)!.data()) } : {}),
  })
  const payload = (address: Address): Json => {
    retain(address)
    const block = memory.get(address)!
    let parts: Content
    try { parts = decodeContent(block) } catch {
      // A tool result is an arbitrary Block, not necessarily Content or JSON.
      const bytes = block.data()
      try {
        const text = decodeUtf8(bytes)
        try { return decodeJson(bytes) } catch { /* Raw text need not be JSON. */ }
        if (!/[\u0000-\u0008\u000b\u000e-\u001f\u007f]/.test(text)) return text
      } catch { /* Arbitrary bytes have no implied UTF-8 contract. */ }
      return { kind: "data", address: reference(address), mediaType: binaryMediaType(bytes) ?? "application/octet-stream" }
    }
    return content(parts)
  }
  const events: Json[] = []
  let reached = begin === undefined
  for (let cursor: Address | undefined = end; cursor !== undefined;) {
    const event = readEvent(memory, cursor)
    const value = jsonObject(plain(event), "history event")
    const own: Record<string, Json> = { ...value, address: reference(cursor) }
    retain(cursor)
    if (event.kind === "origin") own["argument"] = payload(event.argument)
    if (event.kind === "frame") {
      const called = invocationAt(memory, event.request, event.slot)
      own["argument"] = payload(called.argument)
      own["target"] = reference(called.tool)
    }
    if (event.kind === "input") own["content"] = content(event.content)
    if (event.kind === "output") own["items"] = event.items.map(item => isInvocation(item)
      ? { kind: "invoke", tool: reference(item.tool), name: options.toolName?.(item.tool) ?? reference(item.tool), argument: event.source === "machine" ? plain(item.argument) : payload(item.argument) }
      : (content([item]) as Json[])[0]!)
    if (event.kind === "result" || event.kind === "return" || event.kind === "rejection" && event.value !== undefined) own["value"] = payload(event.value!)
    events.push(own)
    if (begin?.equals(cursor)) { reached = true; break }
    if (event.kind === "origin" || event.kind === "frame") break
    cursor = event.predecessor
  }
  if (!reached) throw new Error("history.from is not on the selected invocation's predecessor line")
  return events.reverse()
}

/** Whether a line's history holds a person's own words: an input from outside the machine with content. */
export const spokenIn = (history: readonly Json[]): boolean => history.some(event =>
  isJsonObject(event) && event["kind"] === "input" && event["source"] !== "machine" && Array.isArray(event["content"]) && event["content"].length > 0)
