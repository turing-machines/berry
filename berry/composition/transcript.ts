import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { readEvent, wakesInput, type Event } from "../processor/record.ts"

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

/** Whose words an event of a call's line is, decided here alone for every reader of the line, so the summary's
 * transcript and the next call's history cannot disagree. The input's own recorded fact comes first: one that does
 * not wake the line (`wake: false`, written by the call's onInput for a passage of a hearing still going on) is
 * `heard` wherever it stands, answered or not, and what followed it says nothing of it (phone 2026-09-20: passages
 * of 447 and 1 241 characters of a cast stood at a call's tail with no output after them, and the label, read off
 * the output that followed, made them `you` in the summary). A waking input the voice answered with nothing is
 * `heard` too: the room's sound, the people's own talk, or a question whose answer the person cut, and the record
 * cannot tell which, so the line is kept under its own name and the reader weighs it (phone 2026-09-19: a cast
 * playing in the room was summarized as what the person said). Fed a line's events newest first, the output met
 * last being the one that followed; the machine's own events are nobody's speech. */
export const callSpeakers = (): (event: Event) => "person" | "heard" | "voice" | undefined => {
  let unanswered = false
  return event => {
    if (event.kind === "output" && event.source !== "machine") { unanswered = event.items.length === 0; return "voice" }
    return event.kind !== "input" || event.source === "machine" ? undefined : !wakesInput(event) || unanswered ? "heard" : "person"
  }
}

/** A finished voice call's line as transcript lines, oldest first: the person's own inputs, what was heard and was
 * no turn of theirs, and Berry's spoken replies, each named by callSpeakers. The setup argument at the origin is
 * quoted earlier conversation, and the machine's own events are not speech. */
export const lineTranscript = (memory: Memory, head: Address, who: Readonly<{ user: string; assistant: string }> = { user: "you", assistant: "Berry" }): string[] => {
  const lines: string[] = []
  const speaker = callSpeakers()
  let cursor: Address | undefined = head
  for (let steps = 0; cursor !== undefined && steps < 16_384; steps++) {
    const event = readEvent(memory, cursor)
    if (event.kind === "origin" || event.kind === "frame") break
    const from = speaker(event)
    const parts = from === undefined ? [] : event.kind === "input" ? event.content : event.kind === "output" ? event.items : []
    const text = parts.flatMap(part => part.kind === "text" ? [part.text] : []).join(" ")
    if (text.trim() !== "") lines.push(spokenLine(from === "voice" ? who.assistant : from === "heard" ? "heard" : who.user, text))
    cursor = "predecessor" in event ? event.predecessor : undefined
  }
  return lines.reverse()
}
