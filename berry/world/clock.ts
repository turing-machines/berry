import { isJsonRecord } from "../tape/hash.ts"
import type { Content } from "../tape/block.ts"
import type { Handler, ToolWire } from "../processor/instructions.ts"

/**
 * THE CLOCK — a device of the world (§8), never a part of the processor.
 * The processor is timeless: compile is a function of the tape and the
 * registers (§12.3), the register file is configuration and never a
 * clock (§5), and a reading in the standing prefix would churn every
 * cached cycle (§9). So the time of day enters the machine the one way
 * the world enters — as CONTENT: the stamp a world's word carries (the
 * moment's second face, beside the edge it leads with), the pair of the
 * `clock` gesture, an alarm's fire. The device stands beside the tape,
 * seated by the composition — SET CLOCK was the operator's act on the
 * 370, and the operator typed the date at IPL on the 360: time is TOLD
 * to a machine, never minted by it; a witness passes a fixed reading; an
 * unwired clock is a lawful machine with no time sense — it stamps
 * nothing and reads nothing. One reading (the epoch instant and the
 * host's UTC offset at that instant, so DST follows the host) and ONE
 * spelling, pure over the reading.
 */
export type ClockReading = Readonly<{ epochMs: number; offsetMinutes: number }>

export type Clock = () => ClockReading

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const

const two = (n: number): string => String(n).padStart(2, "0")

/** The reading as the host's own civil instant: UTC getters over the
 * shifted instant, never the host's time zone, so the same reading
 * spells the same text on any machine. */
const shiftedOf = (at: ClockReading): Date => new Date(at.epochMs + at.offsetMinutes * 60_000)

/** THE ONE SPELLING of a reading — RFC 3339 with the offset, sortable
 * and readable to the model and to a program alike:
 * `2026-08-21T06:15:03+03:00`. */
export const civil = (at: ClockReading): string => {
  const shifted = shiftedOf(at)
  const sign = at.offsetMinutes < 0 ? "-" : "+"
  const abs = Math.abs(at.offsetMinutes)
  const date = `${shifted.getUTCFullYear()}-${two(shifted.getUTCMonth() + 1)}-${two(shifted.getUTCDate())}`
  const time = `${two(shifted.getUTCHours())}:${two(shifted.getUTCMinutes())}:${two(shifted.getUTCSeconds())}`
  return `${date}T${time}${sign}${two(Math.trunc(abs / 60))}:${two(abs % 60)}`
}

/** The weekday of a reading, the host's own — the gesture's pair spells
 * it beside the instant, where a seat would otherwise have to count. */
export const weekdayOf = (at: ClockReading): string => WEEKDAYS[shiftedOf(at).getUTCDay()] as string

/**
 * THE STAMP — the moment's second face (§2.1). A word leads with the
 * edge of the moment it arrived at; the same hand spells the clock's
 * reading into the word's LEADING json record — `{ at }` beside
 * `{ peer }`, `{ process, stream }`, `{ attachments }`, or as the one
 * record when none leads. The hand nearest the event stamps (the port
 * for the local world, the sender for a peer's word, the session manager
 * for a program's frames), once, when the word is COMPOSED — so a repeat
 * of the same record stays the same record — and a later hand never
 * overwrites a stamp already there. No clock, no stamp. Standing data is
 * never stamped: time enters EVENTS alone, so two fresh boots of one seed
 * stay byte-identical and values keep collapsing.
 */
export const stamped = (content: Content, clock: Clock | undefined): Content => {
  if (clock === undefined) return content
  const [head, ...rest] = content
  if (head?.kind === "json" && isJsonRecord(head.value)) {
    return "at" in head.value ? content : [{ kind: "json", value: { at: civil(clock()), ...head.value } }, ...rest]
  }
  return [{ kind: "json", value: { at: civil(clock()) } }, ...content]
}

/** The gesture's wire, resident with its handler — control rides the
 * code, never the partition. */
export const CLOCK_WIRE: ToolWire = {
  "name": "clock",
  "description": "Read the clock — the time of day NOW, as the host keeps it: { now, weekday }, now spelled RFC 3339 with the host's offset. Your own words and results carry no clock; the world's words lead with { at } — the moment each was spoken, by its speaker's clock — so read those for WHEN things happened, and call this for now.",
  "parameters": {
    "type": "object",
    "properties": {}
  }
}

/** THE READ — STORE CLOCK's road (S/370, 1970): the reading lands in
 * memory only when a program asks, as the gesture's own pair on the
 * tape; `run date` is the same road through a computer. */
export const clockRead = (seat: Readonly<{ clock: Clock }>): Handler => {
  return () => {
    const at = seat.clock()
    return { content: [{ kind: "json", value: { now: civil(at), weekday: weekdayOf(at) } }] }
  }
}
