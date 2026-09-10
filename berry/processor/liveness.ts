import { isJsonObject, type Json } from "../utils/json.ts"

/** The look at a live process: the CPU time its group used and the bytes it wrote to files since the previous look,
 * since the launch at the first, over how many milliseconds, and its youngest process as the computer sees it: the one
 * doing the work now, with its command, its state as the kernel spells it, the kernel function it sleeps in and what
 * its stdin is. */
export type Liveness = Readonly<{ cpuMs: number; writtenBytes: number; sinceMs: number; since: "launch" | "look"; youngest?: Readonly<{ command: string; state: string; wchan?: string; stdin?: string }> }>

/** The kernel's process states as words. */
const STATE_WORDS: Readonly<Record<string, string>> = { R: "running", S: "sleeping", D: "waiting on disk or a device", T: "stopped", t: "stopped under a tracer", Z: "a zombie", I: "idle" }

/** A size in the model's units: bytes, kB and MB. One speller for receipts and the gauge, so a number read in one
 * place is the number read in the other. */
export const sizeWords = (bytes: number): string => bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} kB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`

/** The liveness words: the kernel's numbers and names spoken, so a silent process is read from what it does and not
 * guessed from its silence (caffe 2026-09-09: 13 minutes on a tzdata prompt read as a build). No verdict rides. */
export const livenessWords = (liveness: Liveness): string => {
  // The interval rides with the time: 4.2 s of CPU time is a busy process in a 4.3 s interval and an idle one in two
  // minutes (feal-linear-cryptanalysis 2026-09-10: a brute force read as idle and killed).
  const interval = liveness.sinceMs < 1000 ? `${Math.max(0, Math.round(liveness.sinceMs))} ms` : `${(liveness.sinceMs / 1000).toFixed(1)} s`
  const since = `in the ${interval} since ${liveness.since === "launch" ? "the launch" : "the last look"}`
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

/** A liveness read back from the record's data, as the gauge reads the observation; anything else is no liveness. */
export const livenessOf = (value: Json | undefined): Liveness | undefined => {
  if (!isJsonObject(value)) return undefined
  const cpuMs = value["cpuMs"]
  const writtenBytes = value["writtenBytes"]
  const sinceMs = value["sinceMs"]
  const since = value["since"]
  if (typeof cpuMs !== "number" || typeof writtenBytes !== "number" || typeof sinceMs !== "number" || (since !== "launch" && since !== "look")) return undefined
  const young = value["youngest"]
  const youngest = isJsonObject(young) && typeof young["command"] === "string" && typeof young["state"] === "string"
    ? { command: young["command"], state: young["state"], ...(typeof young["wchan"] === "string" ? { wchan: young["wchan"] } : {}), ...(typeof young["stdin"] === "string" ? { stdin: young["stdin"] } : {}) }
    : undefined
  return { cpuMs, writtenBytes, sinceMs, since, ...(youngest === undefined ? {} : { youngest }) }
}
