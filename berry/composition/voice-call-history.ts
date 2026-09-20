import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { registers, line } from "../processor/registers.ts"
import { decodeContent, readEvent } from "../processor/record.ts"
import { reference } from "../processor/references.ts"
import { callSpeakers } from "./transcript.ts"

/** A bounded, reproducible argument over standing events, never another history store. A call quoted into a later
 * one carries what was said to the voice: what callSpeakers names `heard`, the one reader the summary's transcript
 * is spelled by, stands on that call's own line and is no turn of the person's in the next (phone 2026-09-19: a
 * cast playing in the room made the last 8 of 19 entries of the next call's history). A line read as itself keeps
 * everything heard: the speaking decision and the call's own ending read the hearing, not the turns. */
export function voiceCallHistory(memory: Memory, head: Address, accepts: (target: Address) => boolean) {
  const messages: { event: string; role: "user" | "assistant"; text: string; truncated?: true }[] = []
  const seen = new Set<string>()
  let bytes = 0, visited = 0, truncated = false
  const walk = (start: Address, child = false): void => {
    const speaker = callSpeakers()
    let cursor = start
    for (;;) {
      if (seen.has(cursor.toString())) return
      if (++visited > 4096) { truncated = true; return }
      seen.add(cursor.toString())
      const event = readEvent(memory, cursor)
      if (event.kind === "origin" || event.kind === "frame") return
      if (!child && event.kind === "session") {
        const origin = readEvent(memory, registers(memory, line(memory, event.head)).sessid)
        if (origin.kind === "origin" && accepts(origin.target)) walk(event.head, true)
      }
      const heard = speaker(event) === "heard"
      const parts = event.kind === "input" && event.source !== "machine" ? child && heard ? [] : event.content
        : event.kind === "output" && event.source !== "machine" ? event.items
        : event.kind === "return" && event.source !== "machine" ? decodeContent(memory.get(event.value)!) : []
      const text = parts.flatMap(part => part.kind === "text" ? [part.text] : []).join("\n")
      if (text) {
        const message = { event: reference(cursor), role: event.kind === "input" ? "user" as const : "assistant" as const, text }
        const size = Buffer.byteLength(JSON.stringify(message))
        if (bytes + size > 6500) {
          // Keep an explicitly partial recent message instead of losing all
          // recent context when one report alone exceeds the history window.
          const points = Array.from(text)
          let low = 0, high = Math.min(points.length, 6500)
          while (low < high) {
            const count = Math.ceil((low + high) / 2)
            const candidate = { ...message, text: points.slice(0, count).join(""), truncated: true as const }
            if (bytes + Buffer.byteLength(JSON.stringify(candidate)) <= 6500) low = count
            else high = count - 1
          }
          if (low) messages.push({ ...message, text: points.slice(0, low).join(""), truncated: true })
          truncated = true
          return
        }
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
