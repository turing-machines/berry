import {
  SEVERITY,
  normalizeFields,
  type Fields,
  type LazyFields,
  type Level,
  type Log,
  type LogRecord,
  type Logger,
  type Sink,
} from "../../ports/log.ts"

/**
 * The diagnostic hub: a per-channel level registry and a fan-out to
 * sinks. It hides one decision — WHO gets to speak and how loudly — and
 * holds no medium of its own, so what a line looks like and where it goes
 * stay the sinks' business.
 *
 * THE GATE IS THE FIRST INSTRUCTION. A disabled call evaluates no thunk,
 * builds no record and touches no sink; that is what makes it honest to
 * leave trace calls in the hot path instead of deleting them after every
 * hunt and adding them back for the next one.
 *
 * Time is INJECTED. A hub that read the clock itself would make its own
 * records untestable, and this plane is where a machine explains itself —
 * it does not get to be the one part nobody can pin down.
 */
export type LogHubDeps = Readonly<{
  now: () => number
  sinks: readonly Sink[]
  /** The level for any channel without an entry of its own. */
  level?: Level
  /** Per-channel overrides: the chattiness dial, never one global knob. */
  levels?: Readonly<{ [channel: string]: Level }>
}>

export class LogHub implements Log {
  private readonly now: () => number
  private readonly sinks: readonly Sink[]
  private readonly fallback: Level
  private readonly levels: ReadonlyMap<string, Level>

  constructor(deps: LogHubDeps) {
    this.now = deps.now
    this.sinks = deps.sinks
    this.fallback = deps.level ?? "info"
    this.levels = new Map(Object.entries(deps.levels ?? {}))
  }

  channel(name: string): Logger {
    // Levels are fixed at construction, so a channel's threshold is a
    // CONSTANT: resolved once here, never re-walked per call. The gate a
    // hot loop pays is one compare against a captured integer — a stream
    // once paid a prefix walk per chunk for its own disabled trace guard.
    return this.logger(name, {}, SEVERITY[this.levelOf(name)])
  }

  /** A channel inherits the nearest configured prefix: `machine=debug`
   * lifts `machine.step` and `machine.scheduler` with it, so an operator
   * dials a SUBSYSTEM without naming each of its parts. */
  private levelOf(channel: string): Level {
    let name = channel
    for (;;) {
      const set = this.levels.get(name)
      if (set !== undefined) return set
      const dot = name.lastIndexOf(".")
      if (dot === -1) return this.fallback
      name = name.slice(0, dot)
    }
  }

  private emit(channel: string, level: Level, threshold: number, bound: Fields, msg: string, fields?: LazyFields): void {
    try {
      if (SEVERITY[level] < threshold) return
      const supplied = typeof fields === "function" ? fields() : fields
      const record: LogRecord = {
        ts: this.now(),
        level,
        channel,
        msg,
        fields: supplied === undefined ? bound : { ...bound, ...normalizeFields(supplied) },
      }
      for (const sink of this.sinks) {
        try {
          sink.handle(record)
        } catch {
          // A sink never fails the caller: this plane may lose a record,
          // never the work it was describing.
        }
      }
    } catch {
      // Nor does a bad field thunk: a lost line, not a crash.
    }
  }

  private logger(name: string, bound: Fields, threshold: number): Logger {
    const at =
      (level: Level) =>
      (msg: string, fields?: LazyFields): void =>
        this.emit(name, level, threshold, bound, msg, fields)
    return {
      error: at("error"),
      warn: at("warn"),
      info: at("info"),
      debug: at("debug"),
      trace: at("trace"),
      enabled: (level: Level) => SEVERITY[level] >= threshold,
      child: (bindings: Fields) => this.logger(name, { ...bound, ...normalizeFields(bindings) }, threshold),
    }
  }
}

/**
 * `LOG=info,machine.step=debug,llm=trace` — the shape every operator
 * already knows from RUST_LOG. A bare token is the default level; the
 * rest are per-channel dials, and a prefix lifts everything under it.
 */
export const parseLogDirective = (
  directive: string | undefined,
): Readonly<{ level?: Level; levels: Readonly<{ [channel: string]: Level }> }> => {
  const isLevel = (word: string): word is Level =>
    word === "error" || word === "warn" || word === "info" || word === "debug" || word === "trace"
  const levels: { [channel: string]: Level } = {}
  let level: Level | undefined
  for (const part of (directive ?? "").split(",").map((one) => one.trim()).filter((one) => one !== "")) {
    const at = part.indexOf("=")
    if (at < 0) {
      if (isLevel(part)) level = part
      continue
    }
    const channel = part.slice(0, at).trim()
    const named = part.slice(at + 1).trim()
    if (channel !== "" && isLevel(named)) levels[channel] = named
  }
  return { ...(level !== undefined ? { level } : {}), levels }
}
