import { isJsonRecord } from "../tape/hash.ts"
import type { Content } from "../tape/block.ts"
import type { Handler, ToolDefinition } from "../processor/instructions.ts"

/**
 * THE CLOCK — a device of the world (§8), never a part of the processor.
 * The processor is timeless: compile is a function of the tape and the
 * registers (§12.3), the register file is configuration and never a
 * clock (§5), and a reading in the constant prefix would churn every
 * cached cycle (§9). So the time of day enters the machine the one way
 * the world enters — as CONTENT: the timestamp a world's message carries (the
 * event's second coordinate, beside the predecessor it leads with), the result of the
 * `date` tool call, an alarm's fire. The device stands beside the tape,
 * configured by the composition — SET CLOCK was the operator's act on the
 * 370, and the operator typed the date at IPL on the 360: time is TOLD
 * to a machine, never assigned by it; a test passes a fixed reading; an
 * unwired clock is a lawful machine with no time sense — it timestamps
 * nothing and reads nothing. One reading (the epoch instant and the
 * host's UTC offset at that instant, so DST follows the host) and ONE
 * notation, pure over the reading.
 */
export type OffsetDateTime = Readonly<{ epochMs: number; offsetMinutes: number }>

export type Clock = () => OffsetDateTime

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const

const two = (n: number): string => String(n).padStart(2, "0")

/** The reading as the host's own local instant: UTC getters over the
 * shifted instant, never the host's time zone, so the same reading
 * writes the same text on any machine. */
const shiftedOf = (at: OffsetDateTime): Date => new Date(at.epochMs + at.offsetMinutes * 60_000)

/** THE ONE NOTATION of a reading — RFC 3339 with the offset, sortable
 * and readable to the model and to a program alike:
 * `2026-08-21T06:15:03+03:00`. */
export const rfc3339 = (at: OffsetDateTime): string => {
  const shifted = shiftedOf(at)
  const sign = at.offsetMinutes < 0 ? "-" : "+"
  const abs = Math.abs(at.offsetMinutes)
  const date = `${shifted.getUTCFullYear()}-${two(shifted.getUTCMonth() + 1)}-${two(shifted.getUTCDate())}`
  const time = `${two(shifted.getUTCHours())}:${two(shifted.getUTCMinutes())}:${two(shifted.getUTCSeconds())}`
  return `${date}T${time}${sign}${two(Math.trunc(abs / 60))}:${two(abs % 60)}`
}

/** The weekday of a reading, the host's own — the tool call's result writes
 * it beside the instant, where a model would otherwise have to count. */
export const weekdayOf = (at: OffsetDateTime): string => WEEKDAYS[shiftedOf(at).getUTCDay()] as string

/**
 * THE TIMESTAMP — the event's second coordinate (§2.1). A message leads with
 * the predecessor it arrived after; the same hand writes the clock's
 * reading into the message's LEADING json record — `{ at }` beside
 * `{ peer }`, `{ process, stream }`, `{ attachments }`, or as the one
 * record when none leads. The hand nearest the event timestamps (the port
 * for the local world, the sender for a peer's message, the session manager
 * for a program's frames), once, when the message is COMPOSED — so a repeat
 * of the same record stays the same record — and a later hand never
 * overwrites a timestamp already there. No clock, no timestamp. Stored data is
 * never timestamped: time enters EVENTS alone, so two fresh boots of one seed
 * stay byte-identical and values keep collapsing.
 */
export const timestamped = (content: Content, clock: Clock | undefined): Content => {
  if (clock === undefined) return content
  const [head, ...rest] = content
  if (head?.kind === "json" && isJsonRecord(head.value)) {
    return "at" in head.value ? content : [{ kind: "json", value: { at: rfc3339(clock()), ...head.value } }, ...rest]
  }
  return [{ kind: "json", value: { at: rfc3339(clock()) } }, ...content]
}

/** The tool call's wire, resident with its handler — control rides the
 * code, never the partition. */
export const DATE_TOOL: ToolDefinition = {
  "name": "date",
  "description": "Read the clock — the time of day NOW, as the host keeps it: { now, weekday }, now written RFC 3339 with the host's offset. Your own words and results carry no clock; the world's messages lead with { at } — the moment each was spoken, by its sender's clock — so read those for WHEN things happened, and call this for now.",
  "parameters": {
    "type": "object",
    "properties": {}
  }
}

/** THE READ — STORE CLOCK's road (S/370, 1970): the reading commits in
 * memory only when a program asks, as the tool call's own pair on the
 * tape; `run date` is the same road through a computer. */
export const dateRead = (deps: Readonly<{ clock: Clock }>): Handler => {
  return () => {
    const at = deps.clock()
    return { content: [{ kind: "json", value: { now: rfc3339(at), weekday: weekdayOf(at) } }] }
  }
}
