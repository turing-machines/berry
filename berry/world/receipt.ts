import { decodeUtf8 } from "../utils/utf8.ts"
import { encodeHex } from "../utils/hex.ts"
import { encodeJson, type Json } from "../utils/json.ts"
import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { reference } from "../processor/references.ts"
import type { ComputerEvent } from "./computer.ts"
import { livenessWords, type Liveness } from "../processor/liveness.ts"

/** A stream within this bound rests in the receipt; a longer one rests once as its own Block the receipt names. */
export const INLINE_BYTES = 8_192
export const STILL_RUNNING = "still running: stdin {process, until: \"exit\"} reads it to its end in one call, the wait bounded by the run's remaining clock; stdin {process, waitMs} returns at the next pause in its output or after waitMs; stop ends the process"

/** What one observation of a process delivered: its state, the events since the last observation, whether output
 * past the bound was dropped, the journal cursor, the bytes of each stream delivered so far, and, while the process
 * lives and the computer can see it, its liveness. */
export type Observation = Readonly<{ state: "running" | "exited"; events: readonly ComputerEvent[]; truncated: boolean; delivered: Readonly<{ stdout: number; stderr: number }>; liveness?: Liveness }>


export const concat = (left: Uint8Array, right: Uint8Array): Uint8Array => {
  const out = new Uint8Array(left.length + right.length)
  out.set(left)
  out.set(right, left.length)
  return out
}

/** The text of a stream: its bytes decoded as UTF-8, and, when a few of them decode as nothing (a tool's raw CRC,
 * a stray byte in a log), the text with those bytes replaced, since a hex dump of a mostly-text stream hides its
 * words (password-recovery 2026-09-09: "bad CRC 4e5bfc80 (should be b0725dc4)" behind hex); a stream that is not
 * mostly text, more than a tenth of its bytes replaced, is no text. One decision for the inline stream and the head
 * of a stored one. */
const mostlyText = (bytes: Uint8Array): string | undefined => {
  try { return decodeUtf8(bytes) } catch {
    const lossy = new TextDecoder("utf-8", { fatal: false }).decode(bytes)
    const replaced = (lossy.match(/\uFFFD/g) ?? []).length
    return replaced * 10 <= bytes.length ? lossy : undefined
  }
}

/** Output is text when its bytes are text and {hex} otherwise: the law every projected Block obeys. */
export const textOrHex = (bytes: Uint8Array): Json => {
  const text = mostlyText(bytes)
  return text === undefined ? { hex: encodeHex(bytes) } : meterRepeats(text)
}

/** The meter: a line repeated three times or more in a row is written once and counted, so a progress loop, a
 * poll's refrain or a retry's chorus costs the window one line. Whole-line equality only; a blank run stays. The
 * byte counts on the receipt remain the bytes that came. */
export const meterRepeats = (text: string): string => {
  const lines = text.split("\n")
  const out: string[] = []
  let at = 0
  while (at < lines.length) {
    const line = lines[at]!
    let run = 1
    while (line !== "" && lines[at + run] === line) run += 1
    if (run >= 3) out.push(line, `[the same line ${run - 1} more times]`)
    else for (let each = 0; each < run; each += 1) out.push(line)
    at += run
  }
  return out.join("\n")
}

/** An event's stream obeys the receipt's law: within the inline bound it rests in the receipt, past it as a Block
 * the receipt names, so a long burst of output never hides the exit behind a clipped view (build-pmars 2026-09-08). */
export const eventJson = (memory: Memory, event: ComputerEvent, inline = INLINE_BYTES): Json => event.kind === "exit"
  ? { exit: { code: event.code, signal: event.signal, ...(event.left === undefined ? {} : { left: [...event.left] }), ...(event.overflow === undefined ? {} : { overflow: event.overflow }), ...(event.unknown === undefined ? {} : { unknown: true, note: "the process ended while no machine held it; its exit code was not seen, its output is the journal's" }) } }
  : { [event.kind]: streamJson(memory, event.bytes, inline) }

/** The observation road: a stream within the inline bound rests in the receipt; a longer one rests once as an
 * addressed Block the receipt names with its size, the part shown and the head, so the model pages it with load or
 * places it with write_file {from} without retyping a character. The part shown is named, never mistaken for the
 * whole (db-wal-recovery 2026-09-08: bytes past the head retyped from memory, 176 typed and 624 omitted). */
export const streamJson = (memory: Memory, bytes: Uint8Array, inline = INLINE_BYTES): Json => {
  if (bytes.length === 0) return ""
  if (bytes.length <= inline) return textOrHex(bytes)
  const address = reference(memory.append(bytes, []))
  const text = mostlyText(bytes)
  if (text === undefined) return { address, bytes: bytes.length, shown: `nothing: the bytes are not text; the whole stands at the address` }
  // The part shown is the bound's worth, one bound for a stream within it and past it: a 9 kB dump showed 1 kB where an
  // 8 kB one showed all (financial-document-processor 2026-09-10: four OCR dumps of 10 kB re-run three times, read by their 1 kB).
  const head = text.slice(0, inline)
  return { address, bytes: bytes.length, shown: `the first ${head.length} characters of ${bytes.length} bytes; the rest stands at the address: load reads it by line, write_file {from} places it whole`, head }
}

/** The receipt of a live process states what stands: the output so far, the cursor, and the road to the rest. */
export const observed = (memory: Memory, process: string, observation: Observation, extra: Readonly<Record<string, Json>> = {}): Address => memory.append(encodeJson({
  process,
  state: observation.state,
  events: observation.events.map((event) => eventJson(memory, event)),
  delivered: { stdout: observation.delivered.stdout, stderr: observation.delivered.stderr },
  ...(observation.truncated ? { truncated: true } : {}),
  ...(observation.state === "running" ? { note: STILL_RUNNING } : {}),
  ...(observation.liveness === undefined ? {} : { liveness: livenessWords(observation.liveness) }),
  ...extra,
}), [])
