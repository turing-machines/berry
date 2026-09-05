import { appendFileSync } from "node:fs"

export type LogLevel = "trace" | "debug" | "info" | "warn" | "fault"
const RANK: Readonly<Record<string, number>> = { trace: 0, debug: 1, info: 2, warn: 3, fault: 4, off: 5 }
type Fields = Readonly<Record<string, unknown>>

export interface LogSink {
  write(line: string): void
}

export class LogConfig {
  readonly base: string
  readonly channels: Readonly<Record<string, string>>

  constructor(text?: string) {
    const channels: Record<string, string> = {}
    let base = "warn"
    for (const held of (text ?? "").split(",")) {
      const word = held.trim()
      if (word === "") continue
      const at = word.indexOf("=")
      if (at < 0 && RANK[word] !== undefined) base = word
      else if (at >= 0) {
        const channel = word.slice(0, at).trim()
        const level = word.slice(at + 1).trim()
        if (channel !== "" && RANK[level] !== undefined) channels[channel] = level
      }
    }
    this.base = base
    this.channels = Object.freeze(channels)
  }
}

export class StderrSink implements LogSink {
  readonly #file: string | undefined

  constructor(file?: string) {
    this.#file = file
  }

  write(line: string): void {
    try { process.stderr.write(`${line}\n`) } catch { /* the file sink remains independent */ }
    if (this.#file !== undefined && this.#file !== "") {
      try {
        appendFileSync(this.#file, `${line}\n`, "utf8")
      } catch {
        /* diagnostics never stop the machine */
      }
    }
  }
}

export class Logger {
  readonly #channel: string
  readonly #config: LogConfig
  readonly #floor: number
  readonly #sink: LogSink
  readonly #fields: Fields
  readonly #now: () => number

  constructor(channel: string, config: LogConfig, sink: LogSink, now: () => number = Date.now, fields: Fields = {}) {
    if (channel === "") throw new Error("log channel must not be empty")
    this.#channel = channel
    this.#config = config
    this.#floor = RANK[config.channels[channel] ?? config.base] ?? RANK["warn"]!
    this.#sink = sink
    this.#now = now
    this.#fields = Object.freeze({ ...fields })
  }

  static silent(channel = "silent"): Logger {
    return new Logger(channel, new LogConfig("off"), { write: () => undefined })
  }

  /** One sink and one threshold table, named at each architectural boundary.
   * A channel is a projection of the logger, never another diagnostics path. */
  channel(name: string): Logger {
    return new Logger(name, this.#config, this.#sink, this.#now, this.#fields)
  }

  with(fields: Fields): Logger {
    return new Logger(this.#channel, this.#config, this.#sink, this.#now, { ...this.#fields, ...fields })
  }

  enabled(level: LogLevel): boolean { return RANK[level]! >= this.#floor }

  trace(message: string, data?: unknown): void { this.#write("trace", message, data) }
  debug(message: string, data?: unknown): void { this.#write("debug", message, data) }
  info(message: string, data?: unknown): void { this.#write("info", message, data) }
  warn(message: string, data?: unknown): void { this.#write("warn", message, data) }
  fault(message: string, data?: unknown): void { this.#write("fault", message, data) }

  #write(level: LogLevel, message: string, data?: unknown): void {
    if (!this.enabled(level)) return
    try {
      const value = typeof data === "function" ? (data as () => unknown)() : data
      this.#sink.write(JSON.stringify({ ...this.#fields, time: new Date(this.#now()).toISOString(), level, channel: this.#channel, event: message, ...(value === undefined ? {} : { data: value }) }))
    } catch {
      /* diagnostics never participate in the observed transition */
    }
  }
}
