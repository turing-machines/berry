import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { line } from "../processor/registers.ts"
import { decodeContent, invocationAt, readEvent } from "../processor/record.ts"
import { reference } from "../processor/references.ts"

/** A bounded, reproducible argument over standing events, never another history store. */
export function callHistory(memory: Memory, head: Address, accepts: (target: Address) => boolean) {
  const messages: { event: string; role: "user" | "assistant"; text: string }[] = []
  const seen = new Set<string>()
  let bytes = 0, visited = 0, truncated = false
  const walk = (start: Address, child = false): void => {
    let cursor = start
    for (;;) {
      if (seen.has(cursor.toString())) return
      if (++visited > 4096) { truncated = true; return }
      seen.add(cursor.toString())
      const event = readEvent(memory, cursor)
      if (event.kind === "origin" || event.kind === "frame") return
      if (!child && event.kind === "selection") {
        const frame = line(memory, event.head, undefined, "computation")[0]!.event
        if (frame.kind === "frame") {
          const request = readEvent(memory, frame.request)
          if (request.kind === "output" && request.source === "machine" && accepts(invocationAt(memory, frame.request, frame.slot).tool)) walk(event.head, true)
        }
      }
      const parts = event.kind === "input" && event.source !== "machine" ? event.content
        : event.kind === "output" && event.source !== "machine" ? event.items
        : event.kind === "return" && event.source !== "machine" ? decodeContent(memory.get(event.value)!) : []
      const text = parts.flatMap(part => part.kind === "text" ? [part.text] : []).join("\n")
      if (text) {
        const message = { event: reference(cursor), role: event.kind === "input" ? "user" as const : "assistant" as const, text }
        const size = Buffer.byteLength(JSON.stringify(message))
        if (bytes + size > 6500) { truncated = true; return }
        messages.push(message)
        bytes += size
      }
      if (truncated) return
      cursor = event.predecessor
    }
  }
  walk(head)
  return { head: reference(head), truncated, messages: messages.reverse() }
}
