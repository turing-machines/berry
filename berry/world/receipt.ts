import { decodeUtf8, encodeUtf8 } from "../utils/utf8.ts"
import { encodeHex } from "../utils/hex.ts"
import { encodeJson, type Json } from "../utils/json.ts"
import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { reference } from "../processor/references.ts"
import type { ComputerEvent } from "./computer.ts"
import { livenessWords, type Liveness } from "../processor/liveness.ts"

/** A stream within this bound rests in the receipt; a longer one rests once as its own Block the receipt names.
 * The bound is the size of what one line usually says when the model needs all of it at once (WebArena 2026-09-15,
 * 240 page snapshots through the browser MCP: median 9 KB, 94 % within 48 KiB, the rest product grids of 160 KB and
 * more that no one reads whole; past the old 8 KiB every observation cost a second generation). Twice the MCP reply
 * bound, for the reply's own escaping on the receipt's road; under the result window. */
export const INLINE_BYTES = 512 * 1024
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
const eventJson = (event: ComputerEvent, stream: (bytes: Uint8Array) => Json): Json => event.kind === "exit"
  ? { exit: { code: event.code, signal: event.signal, ...(event.left === undefined ? {} : { left: [...event.left] }), ...(event.overflow === undefined ? {} : { overflow: event.overflow }), ...(event.unknown === undefined ? {} : { unknown: true, note: "the process ended while no machine held it; its exit code was not seen, its output is the journal's" }) } }
  : { [event.kind]: stream(event.bytes) }

/** The observation road: a stream within the inline bound rests in the receipt; a longer one rests once as an
 * addressed Block the receipt names with its size, the part shown and the head, so the model pages it with load or
 * places it with write_file {from} without retyping a character. The part shown is named, never mistaken for the
 * whole (db-wal-recovery 2026-09-08: bytes past the head retyped from memory, 176 typed and 624 omitted). */
export const appendReceipt = (memory: Memory, fields: (stream: (bytes: Uint8Array, inline?: number) => Json) => Json, references: readonly Address[] = []): Address => {
  const edges = [...references]
  let remaining = INLINE_BYTES
  const value = fields((bytes, inline = remaining) => {
    const allowance = Math.min(remaining, inline)
    if (bytes.length <= allowance) { remaining -= bytes.length; return textOrHex(bytes) }
    const address = memory.append(bytes, [])
    edges.push(address)
    const text = mostlyText(bytes)
    if (text === undefined) return { address: reference(address), bytes: bytes.length, shown: "nothing: the bytes are not text; the whole stands at the address" }
    let size = 0, end = 0
    for (const char of text) {
      const bytes = encodeUtf8(char).length
      if (size + bytes > allowance) break
      size += bytes
      end += char.length
    }
    remaining -= size
    return { address: reference(address), bytes: bytes.length, shown: `the first ${end} characters of ${bytes.length} bytes; the rest stands at the address: load reads it by line or byte, write_file {from} places it whole`, head: text.slice(0, end) }
  })
  // Outside output is literal data. Only references minted by this projection or supplied by its owner bind edges.
  return memory.append(encodeJson(value), edges)
}

/** The receipt of a live process states what stands: the output so far, the cursor, and the road to the rest. The road
 * is spelled once, on the spawn receipt: repeated on every later read beside a foreign program's own words it read as
 * someone else's instruction (WebArena 2026-09-15: "an injected instruction", three times, in one attempt). */
export const observed = (memory: Memory, process: string, observation: Observation, extra: Readonly<Record<string, Json>> = {}, references: readonly Address[] = []): Address => appendReceipt(memory, stream => ({
  process,
  state: observation.state,
  events: observation.events.map((event) => eventJson(event, stream)),
  delivered: { stdout: observation.delivered.stdout, stderr: observation.delivered.stderr },
  ...(observation.truncated ? { truncated: true } : {}),
  ...(observation.liveness === undefined ? {} : { liveness: livenessWords(observation.liveness) }),
  ...extra,
}), references)
