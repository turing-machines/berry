import { appendFileSync } from "node:fs"

/**
 * The system's operational diary: everything that happens OUTSIDE the tape
 * — door traffic, wire calls, refusals that never landed, composition. A
 * tape record is never mirrored here (the tape is the one truth); the
 * diary holds what the tape cannot see.
 *
 * LOG spells levels: `LOG=info` sets the default, `LOG=info,wire=trace`
 * narrows one channel, `LOG=off` silences. Default is warn — dev runs
 * loud by setting info. BERRY_LOG_FILE appends the same lines to a file.
 */

export type Level = "trace" | "info" | "warn" | "fault"

const RANK: Readonly<{ [key: string]: number }> = { trace: 0, info: 1, warn: 2, fault: 3, off: 4 }

export type LogSpec = Readonly<{ base: string; channels: Readonly<{ [channel: string]: string }> }>

/** Parse a LOG spelling: `level[,channel=level]*`; unknown words read as
 * the default — a typo silences nothing. */
export const readLogSpec = (text: string | undefined): LogSpec => {
  const channels: { [channel: string]: string } = {}
  let base = "warn"
  for (const held of (text ?? "").split(",")) {
    const word = held.trim()
    if (word === "") continue
    const at = word.indexOf("=")
    if (at < 0) {
      if (RANK[word] !== undefined) base = word
    } else {
      const channel = word.slice(0, at).trim()
      const level = word.slice(at + 1).trim()
      if (channel !== "" && RANK[level] !== undefined) channels[channel] = level
    }
  }
  return { base, channels }
}

export type Log = Readonly<{ [L in Level]: (message: string, data?: unknown) => void }>

export type Sink = (line: string) => void

/** The pure factory — witnesses inject their own sink and spec. */
export const makeLog = (channel: string, spec: LogSpec, sink: Sink): Log => {
  const floor = RANK[spec.channels[channel] ?? spec.base] ?? RANK["warn"] ?? 2
  const say = (level: Level, message: string, data?: unknown): void => {
    if ((RANK[level] ?? 4) < floor) return
    const held = data === undefined ? "" : ` ${JSON.stringify(data)}`
    sink(`${new Date().toISOString()} ${level} ${channel} ${message}${held}`)
  }
  return {
    trace: (message, data) => say("trace", message, data),
    info: (message, data) => say("info", message, data),
    warn: (message, data) => say("warn", message, data),
    fault: (message, data) => say("fault", message, data),
  }
}

const stderrSink: Sink = (line) => {
  process.stderr.write(`${line}\n`)
  const file = process.env["BERRY_LOG_FILE"]
  if (file !== undefined && file !== "") {
    try {
      appendFileSync(file, `${line}\n`, "utf8")
    } catch {
      // the diary never takes the system down
    }
  }
}

/** The one door for production code: channel in, env-configured log out. */
export const logOf = (channel: string): Log => makeLog(channel, readLogSpec(process.env["LOG"]), stderrSink)
