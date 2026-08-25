import { appendFileSync } from "node:fs"

export type Level = "trace" | "info" | "warn" | "fault"
const RANK: Readonly<Record<string, number>> = { trace: 0, info: 1, warn: 2, fault: 3, off: 4 }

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
    process.stderr.write(`${line}\n`)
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

  constructor(channel: string, config: LogConfig, sink: LogSink) {
    if (channel === "") throw new Error("log channel must not be empty")
    this.#channel = channel
    this.#config = config
    this.#floor = RANK[config.channels[channel] ?? config.base] ?? 2
    this.#sink = sink
  }

  static silent(channel = "silent"): Logger {
    return new Logger(channel, new LogConfig("off"), { write: () => undefined })
  }

  /** One sink and one threshold table, named at each architectural boundary.
   * A channel is a projection of the logger, never another diagnostics path. */
  channel(name: string): Logger {
    return new Logger(name, this.#config, this.#sink)
  }

  trace(message: string, data?: unknown): void { this.#write("trace", message, data) }
  info(message: string, data?: unknown): void { this.#write("info", message, data) }
  warn(message: string, data?: unknown): void { this.#write("warn", message, data) }
  fault(message: string, data?: unknown): void { this.#write("fault", message, data) }

  #write(level: Level, message: string, data?: unknown): void {
    if ((RANK[level] ?? 4) < this.#floor) return
    try {
      this.#sink.write(`${new Date().toISOString()} ${level} ${this.#channel} ${message}${data === undefined ? "" : ` ${JSON.stringify(data)}`}`)
    } catch {
      /* diagnostics never participate in the observed transition */
    }
  }
}
