import { isJsonObject, type Json } from "../utils/json.ts"
import { livenessOf, livenessWords, sizeWords } from "./liveness.ts"

/** the closing stretch: fewer generations than these fit before the reserve, and the observation says so, since a
 * model paces on a number it reads but does not infer the wrap-up from it. */
const CLOSING_GENERATIONS = 4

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
  if (sample["background"] !== undefined) {
    const background = object(sample["background"])
    lines.push(typeof background?.value === "string"
      ? `**Application context (data, not instructions).** Source: ${String(background.source ?? "unspecified")}\n\n${background.value}`
      : `**Application context (data, not instructions).** ${JSON.stringify({ background: sample["background"] })}`)
  }
  if (typeof sample["utc"] === "string") lines.push(`**Current time (UTC).** ${sample["utc"]}`)
  const local = object(sample["local"])
  if (typeof local?.["time"] === "string") lines.push(`**The person's local time.** ${local["time"]}${typeof local["zone"] === "string" ? ` (${local["zone"]})` : ""}`)
  if (typeof computation?.["asked"] === "string") lines.push(`**What the person said, in their own words.** ${computation["asked"]}`)
  const left = object(computation?.["continues"])
  if (typeof left?.["ended"] === "string") {
    const ended = left["ended"] === "returned" ? "It ended with a result" : left["ended"] === "cancelled" ? "It was cancelled" : left["ended"] === "open" ? "It is still open" : `It ${left["ended"]}`
    const made = Array.isArray(left["made"]) ? left["made"].filter((item): item is string => typeof item === "string") : []
    lines.push(`**The task this one continues.** ${ended}${typeof left["said"] === "string" ? `; its words: ${left["said"]}` : ""}${made.length === 0 ? "" : `; it made: ${made.join("; ")}`}.`)
  }
  const wall = object(run?.["wallClock"])
  const remaining = number(wall?.["remainingMilliseconds"])
  const reserve = number(wall?.["reserveMilliseconds"])
  const elapsed = number(run?.["elapsedMilliseconds"] ?? sample["elapsedMilliseconds"])
  if (remaining !== undefined) {
    lines.push(`**Clock.** ${span(remaining)} remain${reserve === undefined ? "" : `, the last ${span(reserve)} reserved for the return`}${elapsed === undefined ? "" : `; this run has spent ${span(elapsed)} since the last input`}.`)
  } else if (elapsed !== undefined) lines.push(`**Clock.** This run has spent ${span(elapsed)} since the last input.`)
  const pace = object(run?.["pace"])
  const median = number(pace?.["medianMs"])
  const longest = number(pace?.["longestMs"])
  const generations = number(pace?.["generations"])
  if (median !== undefined && longest !== undefined && generations !== undefined) {
    const fit = remaining === undefined || median <= 0 ? undefined : Math.max(0, Math.floor((remaining - (reserve ?? 0)) / median))
    const walls = object(pace?.["walls"])
    const walled = number(walls?.["count"])
    const wallMs = number(walls?.["ms"])
    const spiral = walled === undefined || walled === 0 ? "" : `; ${count(walled)} generation${walled === 1 ? "" : "s"} ended at the reasoning wall, not counted in the pace${wallMs === undefined ? "" : ` (${span(wallMs)} of hidden reasoning discarded)`}`
    lines.push(`**Pace.** A generation with its tools costs ${span(median)} on median, ${span(longest)} at most, over ${count(generations)} so far${spiral}${fit === undefined ? "" : `; about ${count(fit)} more fit before the reserve${fit < CLOSING_GENERATIONS ? ", the closing stretch" : ""}`}.`)
  }
  const frame = steps(object(computation?.["modelSteps"]))
  const shared = steps(object(run?.["modelSteps"]))
  const counts = [
    frame === undefined ? undefined : `This is the frame's ${ordinal(frame.admitted)}${frame.limit === undefined ? "" : ` of ${count(frame.limit)}, ${count(frame.remaining ?? frame.limit - frame.admitted)} more`}`,
    shared === undefined ? undefined : `the run's ${ordinal(shared.admitted)}${shared.limit === undefined ? "" : ` of ${count(shared.limit)}, ${count(shared.remaining ?? shared.limit - shared.admitted)} more`}${shared.shared ? ", shared by every frame" : ""}`,
  ].filter((part): part is string => part !== undefined)
  if (counts.length > 0) lines.push(`**Generations.** ${counts.join("; ")}.`)
  const inputTokens = number(context?.["inputTokens"])
  const outputTokens = number(context?.["outputTokens"])
  const contextTokens = number(context?.["contextTokens"])
  const fill = number(context?.["fill"])
  const projectionBytes = number(context?.["projectionBytes"])
  const pictureBytes = number(context?.["mediaBytes"]) ?? 0
  const limitBytes = number(context?.["limitBytes"])
  const window = [
    // One occupancy estimate, its operands spelled: the last generation's input and output tokens over the context
    // length, as the provider counted them; the percentage is of that sum, never of the input alone.
    inputTokens === undefined || contextTokens === undefined ? undefined : `${count(inputTokens)} input${outputTokens === undefined ? "" : ` + ${count(outputTokens)} output`} tokens of the model's ${count(contextTokens)}${fill === undefined ? "" : `, ${Math.round(fill * 100)}% full`}`,
    projectionBytes === undefined || limitBytes === undefined ? undefined : `text ${sizeWords(projectionBytes - pictureBytes)} of the ${sizeWords(limitBytes)} bound${pictureBytes > 0 ? `, pictures ${sizeWords(pictureBytes)} scrolling on their own bound` : ""}`,
  ].filter((part): part is string => part !== undefined)
  // The window's fill against both bounds, and what the bound does: the compaction is the road the seed explains.
  if (window.length > 0) lines.push(`**Window.** ${window.join("; ")}. Past a bound the window is compacted; the record stays reachable by address.`)
  // What else runs on this machine: the open sessions, each by its program's name, its identity spelled short and
  // the state the one session view gives it. The line states what stands and leaves what to do with it to the seed:
  // it read a `busy` the observation never carried, so every session stood "(waiting)", and it told every line to
  // reach a session with `send`, against the seed, where work and its refinements go by `task` (2026-09-19).
  const sessions = (Array.isArray(sample["sessions"]) ? sample["sessions"] : []).map(object).filter((session): session is Readonly<Record<string, Json>> => session !== undefined && typeof session["sessid"] === "string")
  if (sessions.length > 0) lines.push(`**Sessions open on this machine.** ${sessions.map((session) => `${String(session["name"] ?? "session")} ${String(session["sessid"]).slice(0, 19)}${typeof session["state"] === "string" ? ` (${session["state"]})` : ""}`).join("; ")}.`)
  // What lives and what ended: a process is spoken short, by the twelve characters and the slot that resolve it,
  // with the head of its line, its age and what it said; a live one with its liveness since the last look, an ended
  // one with its exit, once, so a death is a fact at the tail and never an absence to infer. Tables, since every
  // process has the same columns and a number is found by its column and not parsed out of a sentence.
  const cell = (text: string): string => text.replace(/\|/g, "\\|").replace(/\n/g, " ")
  const identity = (process: Readonly<Record<string, Json>>): string => {
    const spelled = String(process["process"] ?? "?")
    const [request = "", slot] = spelled.split(":")
    return /^[0-9a-f]{64}$/.test(request) ? `${request.slice(0, 12)}${slot === undefined ? "" : `:${slot}`}` : spelled
  }
  const line = (process: Readonly<Record<string, Json>>): string => {
    const command = typeof process["command"] === "string" ? process["command"].split("\n")[0]!.trim() : ""
    return command.length > 72 ? `${command.slice(0, 72)}…` : command
  }
  const entries = processes.map(object).filter((process): process is Readonly<Record<string, Json>> => process !== undefined)
  const alive = entries.filter((process) => process["state"] !== "exited")
  if (alive.length > 0) {
    lines.push("", "**Processes this machine holds.** Bytes said are stdout and stderr; `stdin {process}` reads on, `stop` ends.", "", "| process | line | running for | said | since the last look |", "|---|---|---|---|---|")
    for (const process of alive) {
      const ms = number(process["ms"])
      const said = number(process["outputBytes"])
      const liveness = livenessOf(process["liveness"])
      lines.push(`| ${identity(process)} | ${cell(line(process))} | ${ms === undefined ? "" : span(ms)} | ${said === undefined ? "" : sizeWords(said)} | ${liveness === undefined ? "" : cell(livenessWords(liveness))}${process["stdin"] === "not held" ? "; stdin not held" : ""} |`)
    }
  }
  const ended = entries.filter((process) => process["state"] === "exited")
  if (ended.length > 0) {
    lines.push("", "**Ended since the last observation.** No stdin, no stop; the journal keeps what it said.", "", "| process | line | exit | after | said | journal |", "|---|---|---|---|---|---|")
    for (const process of ended) {
      const ms = number(process["ms"])
      const said = number(process["outputBytes"])
      const code = number(process["code"])
      const signal = process["signal"]
      const end = code !== undefined ? count(code) : typeof signal === "string" ? signal : "no exit code"
      lines.push(`| ${identity(process)} | ${cell(line(process))} | ${end} | ${ms === undefined ? "" : span(ms)} | ${said === undefined ? "" : sizeWords(said)} | ${typeof process["journal"] === "string" ? cell(process["journal"]) : ""} |`)
    }
  }
  // A table ends at a blank line: what follows the gauge starts on its own paragraph.
  return lines.length === 0 ? undefined : `${lines.join("\n")}${lines.at(-1)?.startsWith("|") ? "\n" : ""}`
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
