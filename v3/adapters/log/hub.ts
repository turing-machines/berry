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
    return this.logger(name, {})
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

  private emit(channel: string, level: Level, bound: Fields, msg: string, fields?: LazyFields): void {
    try {
      if (SEVERITY[level] < SEVERITY[this.levelOf(channel)]) return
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

  private logger(name: string, bound: Fields): Logger {
    const at =
      (level: Level) =>
      (msg: string, fields?: LazyFields): void =>
        this.emit(name, level, bound, msg, fields)
    return {
      error: at("error"),
      warn: at("warn"),
      info: at("info"),
      debug: at("debug"),
      trace: at("trace"),
      enabled: (level: Level) => SEVERITY[level] >= SEVERITY[this.levelOf(name)],
      child: (bindings: Fields) => this.logger(name, { ...bound, ...normalizeFields(bindings) }),
    }
  }
}
