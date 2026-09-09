import { isJsonObject, type Json } from "../utils/json.ts"
import { livenessOf, livenessWords, sizeWords } from "./liveness.ts"

/** the closing stretch: fewer generations than these fit before the reserve, and the observation says so, since a
 * model paces on a number it reads but does not infer the wrap-up from it. */
export const CLOSING_GENERATIONS = 4

/** the gauge speaks: the machine's sample of its own state rides the window as words in the model's units, seconds,
 * generations, tokens and bytes, never a field name or a millisecond; the record keeps the sample as data at the
 * observation address, so a later reader folds the same numbers the model read. A sample the gauge cannot speak
 * rides as data, as any value does. */
export const spokenGauge = (sample: Json): string | undefined => {
  if (!isJsonObject(sample)) return undefined
  const run = object(sample["run"])
  const computation = object(sample["computation"])
  const context = object(sample["context"])
  const processes = Array.isArray(sample["processes"]) ? sample["processes"] : []
  const lines: string[] = []
  const wall = object(run?.["wallClock"])
  const remaining = number(wall?.["remainingMilliseconds"])
  const reserve = number(wall?.["reserveMilliseconds"])
  const elapsed = number(run?.["elapsedMilliseconds"] ?? sample["elapsedMilliseconds"])
  if (remaining !== undefined) {
    lines.push(`Wall clock: ${span(remaining)} remain${reserve === undefined ? "" : `, the last ${span(reserve)} of them reserved for the return`}${elapsed === undefined ? "" : `; this run, begun by the last input, has spent ${span(elapsed)}`}.`)
  } else if (elapsed !== undefined) lines.push(`This run, begun by the last input, has spent ${span(elapsed)}.`)
  const pace = object(run?.["pace"])
  const median = number(pace?.["medianMs"])
  const longest = number(pace?.["longestMs"])
  const generations = number(pace?.["generations"])
  if (median !== undefined && longest !== undefined && generations !== undefined) {
    const fit = remaining === undefined || median <= 0 ? undefined : Math.max(0, Math.floor((remaining - (reserve ?? 0)) / median))
    lines.push(`A generation of this machine has cost ${span(median)} on median and ${span(longest)} at most over ${count(generations)} so far${fit === undefined ? "" : `, so about ${count(fit)} more fit before the reserve${fit < CLOSING_GENERATIONS ? ", the closing stretch" : ""}`}.`)
  }
  const frame = steps(object(computation?.["modelSteps"]))
  const shared = steps(object(run?.["modelSteps"]))
  const counts = [
    frame === undefined ? undefined : `this one is the frame's ${ordinal(frame.admitted)}${frame.limit === undefined ? "" : ` of ${count(frame.limit)}, ${count(frame.remaining ?? frame.limit - frame.admitted)} more after it`}`,
    shared === undefined ? undefined : `the run's ${ordinal(shared.admitted)}${shared.limit === undefined ? "" : ` of ${count(shared.limit)}, ${count(shared.remaining ?? shared.limit - shared.admitted)} more after it`}${shared.shared ? ", shared by every frame" : ""}`,
  ].filter((part): part is string => part !== undefined)
  if (counts.length > 0) lines.push(`Generations: ${counts.join("; ")}.`)
  const inputTokens = number(context?.["inputTokens"])
  const outputTokens = number(context?.["outputTokens"])
  const contextTokens = number(context?.["contextTokens"])
  const fill = number(context?.["fill"])
  const projectionBytes = number(context?.["projectionBytes"])
  const limitBytes = number(context?.["limitBytes"])
  const window = [
    // One occupancy estimate, its operands spelled: the last generation's input and output tokens over the context
    // length, as the provider counted them; the percentage is of that sum, never of the input alone.
    inputTokens === undefined || contextTokens === undefined ? undefined : `the last generation's ${count(inputTokens)} input${outputTokens === undefined ? "" : ` and ${count(outputTokens)} output`} tokens of the model's ${count(contextTokens)}${fill === undefined ? "" : `, ${Math.round(fill * 100)}% full`}`,
    projectionBytes === undefined || limitBytes === undefined ? undefined : `its text ${sizeWords(projectionBytes)} of the ${sizeWords(limitBytes)} bound`,
  ].filter((part): part is string => part !== undefined)
  // The window's fill against both bounds, and what the bound does: the compaction is the road the seed explains.
  if (window.length > 0) lines.push(`Window: ${window.join("; ")}; past a bound the window is compacted and what the record holds stays reachable by address.`)
  // What lives and what ended: a process is spoken short, by the twelve characters and the slot that resolve it,
  // with the head of its line, its age and what it said; a live one with its liveness since the last look, an ended
  // one with its exit, once, so a death is a fact at the tail and never an absence to infer.
  const named = (process: Readonly<Record<string, Json>>): string => {
    const identity = String(process["process"] ?? "?")
    const [request = "", slot] = identity.split(":")
    const short = /^[0-9a-f]{64}$/.test(request) ? `${request.slice(0, 12)}${slot === undefined ? "" : `:${slot}`}` : identity
    const command = typeof process["command"] === "string" ? process["command"].split("\n")[0]!.trim() : undefined
    return command === undefined || command.length === 0 ? short : `${short} (${command.length > 72 ? `${command.slice(0, 72)}…` : command})`
  }
  const entries = processes.map(object).filter((process): process is Readonly<Record<string, Json>> => process !== undefined)
  const alive = entries.filter((process) => process["state"] !== "exited").map((process) => {
    const ms = number(process["ms"])
    const said = number(process["outputBytes"])
    const liveness = livenessOf(process["liveness"])
    return `${named(process)} running${ms === undefined ? "" : ` for ${span(ms)}`}${said === undefined ? "" : `, ${count(said)} bytes said`}${liveness === undefined ? "" : `, ${livenessWords(liveness)}`}${process["stdin"] === "not held" ? ", stdin not held" : ""}`
  })
  if (alive.length > 0) lines.push(`Processes this machine holds, still running (bytes said are their stdout and stderr; stdin {process} reads on, stop ends): ${alive.join("; ")}.`)
  const ended = entries.filter((process) => process["state"] === "exited").map((process) => {
    const ms = number(process["ms"])
    const said = number(process["outputBytes"])
    const code = number(process["code"])
    const signal = process["signal"]
    const end = code !== undefined ? `exited ${count(code)}` : typeof signal === "string" ? `ended by ${signal}` : "ended without an exit code"
    const journal = typeof process["journal"] === "string" ? `, its journal at ${process["journal"]}` : ""
    return `${named(process)} ${end}${ms === undefined ? "" : ` after ${span(ms)}`}${said === undefined ? "" : `, ${count(said)} bytes said`}${journal}`
  })
  if (ended.length > 0) lines.push(`Processes this machine held that ended since the last observation: ${ended.join("; ")}; an ended process takes no stdin and needs no stop, its journal on the computer keeps what it said.`)
  return lines.length === 0 ? undefined : lines.join("\n")
}

const object = (value: Json | undefined): Readonly<Record<string, Json>> | undefined => isJsonObject(value) ? value : undefined
const number = (value: Json | undefined): number | undefined => typeof value === "number" && Number.isFinite(value) ? value : undefined
const steps = (value: Readonly<Record<string, Json>> | undefined): Readonly<{ admitted: number; limit?: number; remaining?: number; shared: boolean }> | undefined => {
  const admitted = number(value?.["admitted"])
  if (admitted === undefined) return undefined
  const limit = number(value?.["limit"])
  const remaining = number(value?.["remaining"])
  return { admitted, ...(limit === undefined ? {} : { limit }), ...(remaining === undefined ? {} : { remaining }), shared: value?.["shared"] === true }
}

/** A span in the model's unit: seconds, minutes and hours, never milliseconds. */
export const span = (ms: number): string => {
  const whole = Math.max(0, ms)
  if (whole < 10_000) return `${(whole / 1000).toFixed(1)} s`
  const seconds = Math.round(whole / 1000)
  if (seconds < 60) return `${seconds} s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return seconds % 60 === 0 ? `${minutes} min` : `${minutes} min ${seconds % 60} s`
  const hours = Math.floor(minutes / 60)
  return minutes % 60 === 0 ? `${hours} h` : `${hours} h ${minutes % 60} min`
}

const count = (value: number): string => Math.round(value).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",")
const ordinal = (value: number): string => {
  const n = Math.round(value)
  const suffix = n % 100 >= 11 && n % 100 <= 13 ? "th" : n % 10 === 1 ? "st" : n % 10 === 2 ? "nd" : n % 10 === 3 ? "rd" : "th"
  return `${count(n)}${suffix}`
}
