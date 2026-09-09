import { decodeUtf8 } from "../utils/utf8.ts"
import { encodeHex } from "../utils/hex.ts"
import { encodeJson, type Json } from "../utils/json.ts"
import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { reference } from "../processor/references.ts"
import type { ComputerEvent, ProcessStatus } from "./computer.ts"

/** A stream within this bound rests in the receipt; a longer one rests once as its own Block the receipt names. */
export const INLINE_BYTES = 8_192
const HEAD_CHARS = 1_024
export const STILL_RUNNING = "still running: stdin {process, waitMs} returns further output or the exit, stdin {process, until: \"exit\", waitMs} waits through pauses to the end; stop ends the process"

/** The look at a live process an observation carries: the CPU time its group used and the bytes it wrote to files
 * since the previous look, since the launch at the first, over how many milliseconds, and its youngest process as
 * the computer sees it. */
export type Liveness = Readonly<{ cpuMs: number; writtenBytes: number; sinceMs: number; since: "launch" | "look"; youngest?: ProcessStatus["youngest"] }>

/** What one observation of a process delivered: its state, the events since the last observation, whether output
 * past the bound was dropped, the journal cursor, the bytes of each stream delivered so far, and, while the process
 * lives and the computer can see it, its liveness. */
export type Observation = Readonly<{ state: "running" | "exited"; events: readonly ComputerEvent[]; truncated: boolean; delivered: Readonly<{ stdout: number; stderr: number }>; liveness?: Liveness }>

/** The kernel's process states as words. */
const STATE_WORDS: Readonly<Record<string, string>> = { R: "running", S: "sleeping", D: "waiting on disk or a device", T: "stopped", t: "stopped under a tracer", Z: "a zombie", I: "idle" }

/** The liveness words: the kernel's numbers and names spoken, so a silent process is read from what it does and not
 * guessed from its silence (caffe 2026-09-09: 13 minutes on a tzdata prompt read as a build). No verdict rides. */
export const livenessWords = (liveness: Liveness): string => {
  const since = liveness.since === "launch" ? "since the launch" : "since the last look"
  const cpu = liveness.cpuMs === 0 ? `no CPU time ${since}` : liveness.cpuMs < 1000 ? `${liveness.cpuMs} ms of CPU time ${since}` : `${(liveness.cpuMs / 1000).toFixed(1)} s of CPU time ${since}`
  // A download says nothing on its streams while it writes a file: the bytes written and their rate are the fact
  // that separates a working line from a stuck one (caffe-cifar-10 2026-09-09: "0 bytes said" read as stuck, killed).
  const rate = liveness.sinceMs > 0 ? liveness.writtenBytes * 1000 / liveness.sinceMs : 0
  const written = liveness.writtenBytes === 0 ? "nothing written to files" : `${sizeWords(liveness.writtenBytes)} written to files${rate > 0 ? ` (${sizeWords(Math.round(rate))}/s)` : ""}`
  const youngest = liveness.youngest
  if (youngest === undefined) return `${cpu}, ${written}`
  const state = STATE_WORDS[youngest.state] ?? `in state ${youngest.state}`
  return `${cpu}, ${written}; the youngest process, ${youngest.command}, is ${state}${youngest.wchan === undefined ? "" : ` in ${youngest.wchan}`}${youngest.stdin === undefined ? "" : `, its stdin ${youngest.stdin}`}`
}

/** Bytes in the model's units. */
export const sizeWords = (bytes: number): string => bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} kB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`

export const concat = (left: Uint8Array, right: Uint8Array): Uint8Array => {
  const out = new Uint8Array(left.length + right.length)
  out.set(left)
  out.set(right, left.length)
  return out
}

/** Output is text when its bytes are UTF-8 and {hex} otherwise: the law every projected Block obeys. */
export const textOrHex = (bytes: Uint8Array): Json => {
  try { return meterRepeats(decodeUtf8(bytes)) } catch { return { hex: encodeHex(bytes) } }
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
  try {
    const text = decodeUtf8(bytes)
    const head = text.slice(0, HEAD_CHARS)
    return { address, bytes: bytes.length, shown: `the first ${head.length} characters of ${bytes.length} bytes; the rest stands at the address: load reads it by line, write_file {from} places it whole`, head }
  } catch {
    return { address, bytes: bytes.length, shown: `nothing: the bytes are not UTF-8; the whole stands at the address` }
  }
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
