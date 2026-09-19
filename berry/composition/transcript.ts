import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { readEvent } from "../processor/record.ts"

/** How much transcript a summary's argument carries. A longer one is cut, and the argument names where the unread
 * part begins; the timer's retained value bounds the whole action above this. */
export const TRANSCRIPT_BYTES = 48 * 1024

const clock = (seconds: number): string => {
  const whole = Math.max(0, Math.round(seconds))
  const hours = Math.floor(whole / 3600), minutes = Math.floor(whole % 3600 / 60), rest = whole % 60
  return `${hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}` : minutes}:${String(rest).padStart(2, "0")}`
}

/** One transcript line the way every media session spells it and the summaries read it: an offset from the start
 * when the capture has a clock, who spoke, their words on one line. */
export const spokenLine = (who: string, text: string, offsetSeconds?: number): string =>
  `${offsetSeconds === undefined ? "" : `${clock(offsetSeconds)} `}${who}: ${text.replace(/\s+/g, " ").trim()}`

/** A span the machine heard but could not transcribe, with its reason. */
export const unheardLine = (reason: string, fromSeconds: number, toSeconds: number): string =>
  `${clock(Math.floor(fromSeconds))}–${clock(Math.ceil(toSeconds))} [not heard: ${reason}]`

/** The transcript the argument carries: the first lines up to the budget, and where the unread part begins. */
export const clipTranscript = (lines: readonly string[], bytes = TRANSCRIPT_BYTES): Readonly<{ transcript: readonly string[]; unread?: string }> => {
  let used = 0
  for (const [at, line] of lines.entries()) {
    used += Buffer.byteLength(line) + 4
    if (used > bytes) return { transcript: lines.slice(0, at), unread: `line ${at + 1} of ${lines.length}, ${line.slice(0, 48)}` }
  }
  return { transcript: lines }
}

/** A finished voice call's line as transcript lines, oldest first: the person's own inputs and Berry's spoken
 * replies. The setup argument at the origin is quoted earlier conversation, and the machine's own events are not
 * speech. A heard line the voice answered with nothing stands as `heard`, never as the person's: it is the room's
 * sound, the people's own talk, or a question whose answer the person cut, and the record cannot tell which, so the
 * line is kept under its own name and the reader weighs it (phone 2026-09-19: a cast playing in the room was
 * summarized as what the person said). */
export const lineTranscript = (memory: Memory, head: Address, who: Readonly<{ user: string; assistant: string }> = { user: "you", assistant: "Berry" }): string[] => {
  const lines: string[] = []
  let cursor: Address | undefined = head, unanswered = false
  for (let steps = 0; cursor !== undefined && steps < 16_384; steps++) {
    const event = readEvent(memory, cursor)
    if (event.kind === "origin" || event.kind === "frame") break
    // Read backwards, the output met last is the one that followed: a passage shares its hearing's answer.
    if (event.kind === "output" && event.source !== "machine") unanswered = event.items.length === 0
    const parts = event.kind === "input" && event.source !== "machine" ? event.content : event.kind === "output" && event.source !== "machine" ? event.items : []
    const text = parts.flatMap(part => part.kind === "text" ? [part.text] : []).join(" ")
    if (text.trim() !== "") lines.push(spokenLine(event.kind !== "input" ? who.assistant : unanswered ? "heard" : who.user, text))
    cursor = "predecessor" in event ? event.predecessor : undefined
  }
  return lines.reverse()
}
