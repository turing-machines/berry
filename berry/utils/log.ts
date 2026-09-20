import { appendFileSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { inspect } from "node:util"
import { parseJson } from "./parse-json.cjs"
import { record } from "./objects.ts"

export type LogLevel = "trace" | "debug" | "info" | "warn" | "fault"
const RANK: Readonly<Record<string, number>> = { trace: 0, debug: 1, info: 2, warn: 3, fault: 4, off: 5 }
type Fields = Readonly<Record<string, unknown>>

export interface LogSink {
  write(line: string): void
}

// This is a terminal projection only. Stored records retain complete values.
const displayed = (value: unknown): unknown => {
  if (typeof value === "string") return value.replace(/\b[0-9a-f]{64}\b/g, (address) => `${address.slice(0, 12)}…`)
  if (Array.isArray(value)) return value.map(displayed)
  const object = record(value)
  return object === undefined ? value : Object.fromEntries(Object.entries(object).map(([key, held]) => [key, displayed(held)]))
}

export const terminalLog = (line: string): string => {
  const held = record(parseJson(line))
  if (held === undefined || typeof held.time !== "string" || typeof held.level !== "string" || typeof held.channel !== "string" || typeof held.event !== "string") return line
  const date = new Date(held.time)
  const time = `${date.toTimeString().slice(0, 8)}.${String(date.getMilliseconds()).padStart(3, "0")}`
  const event = held.event.startsWith(`${held.channel}.`) ? held.event : `${held.channel}.${held.event}`
  const fields = Object.entries(held).filter(([key]) => !["time", "level", "channel", "event", "data"].includes(key))
  const data = record(held.data)
  if (data !== undefined) fields.push(...Object.entries(data).filter(([key, value]) => key !== "kind" || value !== held.event))
  else if (held.data !== undefined) fields.push(["data", held.data])
  const details = fields.map(([key, value]) => {
    const shown = displayed(value)
    const text = typeof shown === "string" && /^[\w./:…-]+$/u.test(shown) ? shown : inspect(shown, { colors: false, depth: 4, compact: true, breakLength: Infinity, maxArrayLength: 12, maxStringLength: 300 })
    return `${key}=${text}`
  })
  return [`${time} ${held.level.toUpperCase().padEnd(5)} ${event}`, ...details].join("  ")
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

/** The bound of a log kept on disk: past `bytes` the file becomes `.1`, and the oldest of `kept` generations goes. */
export type LogRotation = Readonly<{ bytes: number; kept: number }>
export const LOG_ROTATION: LogRotation = { bytes: 32 * 1024 * 1024, kept: 3 }

/** A log file is append-only and bounded by rotation, never by truncation or deletion: what explains a failure is
 * the lines before it, and a file that starts over at every reset explains nothing (2026-09-20: a hosted machine
 * that had run for hours held 38 lines, its log removed by the reset before the run the owner asked about). Appends
 * are synchronous, since the lines that matter are the last before a crash. The size is the file's own at every
 * append, never a count kept here: a machine before and after its reset are two writers of one file, and an append
 * opens the file anyway, so the reading costs nothing beside it. */
export class RotatingFile {
  readonly file: string
  readonly #rotation: LogRotation

  constructor(file: string, rotation: LogRotation = LOG_ROTATION) {
    this.file = file
    this.#rotation = rotation
  }

  /** Throws what the file system throws: whether a log that cannot be written stops anything is the caller's law. */
  append(text: string): void {
    let size = 0
    try { size = statSync(this.file).size } catch { /* no file yet */ }
    if (size > 0 && size + Buffer.byteLength(text) > this.#rotation.bytes) this.#rotate()
    appendFileSync(this.file, text, "utf8")
  }

  #rotate(): void {
    rmSync(`${this.file}.${this.#rotation.kept}`, { force: true })
    for (let at = this.#rotation.kept - 1; at >= 1; at--) try { renameSync(`${this.file}.${at}`, `${this.file}.${at + 1}`) } catch { /* no such generation yet */ }
    renameSync(this.file, `${this.file}.1`)
  }
}

/** The names a rotated log stands under: the file and its generations, for an owner that erases around them. */
export const logFileNames = (name: string, rotation: LogRotation = LOG_ROTATION): readonly string[] => [name, ...Array.from({ length: rotation.kept }, (_, at) => `${name}.${at + 1}`)]

export class StderrSink implements LogSink {
  readonly #file: RotatingFile | string | undefined
  readonly #terminal: Readonly<{ isTTY?: boolean; write(text: string): unknown }>

  /** With a rotation the file is a standing log, bounded by generations; without one it is a run's own artifact,
   * appended whole, as an evaluation's trace is read afterwards from its first line. */
  constructor(file?: string, terminal: Readonly<{ isTTY?: boolean; write(text: string): unknown }> = process.stderr, rotation?: LogRotation) {
    this.#file = file === undefined || file === "" ? undefined : rotation === undefined ? file : new RotatingFile(file, rotation)
    this.#terminal = terminal
  }

  write(line: string): void {
    try { this.#terminal.write(`${this.#terminal.isTTY ? terminalLog(line) : line}\n`) } catch { /* the file sink remains independent */ }
    if (this.#file === undefined) return
    try {
      if (typeof this.#file === "string") appendFileSync(this.#file, `${line}\n`, "utf8")
      else this.#file.append(`${line}\n`)
    } catch {
      /* diagnostics never stop the machine */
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

/** One provider exchange exactly as it crossed the wire. Diagnostics never carry
 * payloads; this record exists only for an explicitly named capture sink. */
export type WireRecord = Readonly<{
  provider: string
  model: string
  request: string
  turn: number
  attempt: number
  requestBody: string
  status?: number
  responseBody?: string
  error?: string
}>

export interface WireSink {
  capture(record: WireRecord): void
}

/** Writes every exchange as one JSON file. The operator names the directory and
 * thereby accepts that provider error bodies may echo credentials or input. */
export class WireDirectory implements WireSink {
  readonly #directory: string
  #sequence = 0

  constructor(directory: string) {
    mkdirSync(directory, { recursive: true })
    this.#directory = directory
  }

  static fromEnvironment(environment: Readonly<Record<string, string | undefined>>): WireDirectory | undefined {
    const directory = environment["BERRY_WIRE_DIR"]
    return directory === undefined || directory === "" ? undefined : new WireDirectory(directory)
  }

  capture(record: WireRecord): void {
    const name = `${String(++this.#sequence).padStart(6, "0")}-${record.request.replace(/[^\w.-]/g, "_")}-${record.turn}-${record.attempt}.json`
    try {
      writeFileSync(`${this.#directory}/${name}`, `${JSON.stringify(record)}\n`, "utf8")
    } catch {
      /* capture never stops the machine */
    }
  }
}
