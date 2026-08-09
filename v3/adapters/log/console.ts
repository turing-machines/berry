import type { Level, LogRecord, Sink } from "../../ports/log.ts"

/**
 * Two renders of ONE record, never two logging APIs: a line a person
 * reads while the machine runs, and a line a machine reads afterwards.
 *
 * The console render puts the fields a reader scans for FIRST — the
 * channel and the constant message — and lets the rest trail. Time is
 * formatted from the record's own stamp, never read here: a sink that
 * asked the clock would print a different moment than the record it is
 * rendering.
 *
 * EVERY LINE PASSES THE COMPOSITION REDACTOR. The record plane scrubs
 * credentials on the way to the tape (§10); a diagnostic plane that did
 * not would be the one door where a live key reaches a terminal, a scroll
 * buffer and a screenshot. Masking by key name catches `apiKey`; only the
 * redactor catches the value itself pasted into a message.
 */
export type ConsoleSinkDeps = Readonly<{
  write?: (line: string) => void
  /** Composition's credential scrubber, applied to the whole line. */
  redact?: (text: string) => string
  /** Machine-readable NDJSON instead of the developer's line. */
  json?: boolean
}>

/** ONE RECORD IS ONE LINE. A field holding the model's own text carries
 * its newlines, and a line that breaks in the middle stops being greppable
 * — the first thing anyone does with a terminal full of these is grep it. */
const shown = (value: unknown): string => {
  if (typeof value === "string") return /[\u0000-\u001f]/.test(value) ? JSON.stringify(value) : value
  try {
    return JSON.stringify(value) ?? String(value)
  } catch {
    return String(value)
  }
}

export class ConsoleSink implements Sink {
  private readonly write: (line: string) => void
  private readonly redact: (text: string) => string
  private readonly json: boolean

  constructor(deps: ConsoleSinkDeps = {}) {
    this.write = deps.write ?? ((line) => void process.stderr.write(line))
    this.redact = deps.redact ?? ((text) => text)
    this.json = deps.json === true
  }

  handle(record: LogRecord): void {
    this.write(this.redact(this.json ? this.asJson(record) : this.asLine(record)))
  }

  private asJson(record: LogRecord): string {
    return `${JSON.stringify({ ts: record.ts, level: record.level, channel: record.channel, msg: record.msg, ...record.fields })}\n`
  }

  private asLine(record: LogRecord): string {
    const time = new Date(record.ts).toISOString().slice(11, 23)
    const level = record.level.toUpperCase().padEnd(5)
    const fields = Object.entries(record.fields)
      .map(([key, value]) => `${key}=${shown(value)}`)
      .join(" ")
    return `${time} ${level} ${record.channel} ${record.msg}${fields.length > 0 ? `  ${fields}` : ""}\n`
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
