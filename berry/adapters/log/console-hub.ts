import type { Log, LogFields, LogLevel } from "../../ports/log.ts"
import { Secret } from "../../ports/log.ts"

/**
 * The log hub (§18): one place composition builds, handing each part its
 * channel. The level gate is one integer compare and comes first; a log
 * call never throws — a broken sink loses a line, never the work; the
 * message is a constant and everything variable is a field; records
 * normalize at construction — credential-shaped keys masked, `Secret`
 * values unloggable, errors shaped, cycles cut — and every rendered line
 * passes the composition redactor, the one door where a live key could
 * otherwise reach a terminal (§18.2).
 */

const LEVEL_RANK: Readonly<{ [level in LogLevel]: number }> = { error: 50, warn: 40, info: 30, debug: 20, trace: 10 }

const CREDENTIAL_KEY = /key|token|secret|password|authorization|credential/i

export type LogHubConfig = Readonly<{
  /** §18.4: the LOG dial — `debug`, or `info,llm.openrouter=trace`; a
   * prefix lifts everything under it. Absent means `info`. */
  levels?: string
  /** §18.4: `json` renders the same records as NDJSON; default text. */
  format?: "text" | "json"
  /** §18.2: the composition redactor every rendered line passes. */
  redact?: (line: string) => string
  sink?: (line: string) => void
  clock?: () => string
}>

type Spec = Readonly<{ base: number; prefixes: readonly Readonly<{ prefix: string; rank: number }>[] }>

/** §18.4: `LOG=debug` or `LOG=info,llm.openrouter=trace`; the longest
 * matching prefix wins, so `machine=debug` lifts `machine.step`. */
const parseSpec = (levels: string | undefined): Spec => {
  let base = LEVEL_RANK.info
  const prefixes: { prefix: string; rank: number }[] = []
  for (const entry of (levels ?? "").split(",")) {
    const text = entry.trim()
    if (text.length === 0) continue
    const at = text.indexOf("=")
    if (at === -1) {
      base = LEVEL_RANK[text as LogLevel] ?? base
      continue
    }
    const rank = LEVEL_RANK[text.slice(at + 1) as LogLevel]
    if (rank !== undefined) prefixes.push({ prefix: text.slice(0, at), rank })
  }
  prefixes.sort((a, b) => b.prefix.length - a.prefix.length)
  return { base, prefixes }
}

const rankFor = (spec: Spec, channel: string): number => {
  for (const { prefix, rank } of spec.prefixes) {
    if (channel === prefix || channel.startsWith(`${prefix}.`)) return rank
  }
  return spec.base
}

/** §18.2: normalization at construction — masked, shaped, cut. */
const normalize = (value: unknown, seen: WeakSet<object>, key?: string): unknown => {
  if (value instanceof Secret) return "•••"
  if (key !== undefined && CREDENTIAL_KEY.test(key)) return "•••"
  if (value instanceof Error) return { name: value.name, message: value.message }
  if (typeof value === "function") return undefined
  if (value === null || typeof value !== "object") return value
  if (seen.has(value)) return "[cycle]"
  seen.add(value)
  if (Array.isArray(value)) return value.map((item) => normalize(item, seen))
  const out: { [k: string]: unknown } = {}
  for (const [k, v] of Object.entries(value)) out[k] = normalize(v, seen, k)
  return out
}

export class LogHub {
  private readonly spec: Spec
  private readonly format: "text" | "json"
  private readonly redact: (line: string) => string
  private readonly sink: (line: string) => void
  private readonly clock: () => string

  constructor(config: LogHubConfig = {}) {
    this.spec = parseSpec(config.levels)
    this.format = config.format ?? "text"
    this.redact = config.redact ?? ((line) => line)
    this.sink = config.sink ?? ((line) => console.error(line))
    this.clock = config.clock ?? (() => new Date().toISOString())
  }

  /** Levels are fixed at construction (§18.4). */
  channel(name: string): Log {
    const threshold = rankFor(this.spec, name)
    const emit = (level: LogLevel, message: string, fields?: LogFields): void => {
      if (LEVEL_RANK[level] < threshold) return // the gate comes first — a disabled thunk is never called
      try {
        const resolved = typeof fields === "function" ? fields() : fields
        const record = normalize(resolved ?? {}, new WeakSet()) as Readonly<{ [k: string]: unknown }>
        const line =
          this.format === "json"
            ? JSON.stringify({ ts: this.clock(), level, channel: name, message, ...record })
            : `${this.clock()} ${level.toUpperCase().padEnd(5)} ${name} ${message}${Object.keys(record).length > 0 ? ` ${JSON.stringify(record)}` : ""}`
        this.sink(this.redact(line))
      } catch {
        // §18.2: a log call never throws — the line is lost, never the work
      }
    }
    return {
      enabled: (level) => LEVEL_RANK[level] >= threshold,
      error: (message, fields) => emit("error", message, fields),
      warn: (message, fields) => emit("warn", message, fields),
      info: (message, fields) => emit("info", message, fields),
      debug: (message, fields) => emit("debug", message, fields),
      trace: (message, fields) => emit("trace", message, fields),
    }
  }
}
