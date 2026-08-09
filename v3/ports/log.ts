/**
 * THE DIAGNOSTIC PLANE (§10) — what the machine says about itself, to
 * whoever is watching it run.
 *
 * It is not the record. The tape is the only durable truth and the
 * observation channel is what surfaces mirror; this plane is for the
 * OPERATOR, it is lossy by design, and nothing in it ever becomes a
 * block. A live tape lost words for days with every layer telling the
 * truth as it knew it and nobody able to name the hop that ate them —
 * that is the cost of a machine that cannot say what it is doing.
 *
 * Three shapes: the `Logger` a part is HANDED (never a global — logging
 * is composition policy, and a part that reached for a global would log
 * in tests too), the `Sink` a driver implements, and the `Log` hub the
 * composition root holds.
 *
 * THE LAWS:
 * - A log call NEVER throws and never blocks. A diagnostic that can fail
 *   the work it describes is worse than no diagnostic.
 * - THE GATE IS FIRST: one integer compare, before the fields are even
 *   built. That is why fields may arrive as a thunk — a disabled trace
 *   call costs the compare and nothing else.
 * - The message is a CONSTANT: greppable, dedupable. Everything variable
 *   is a field, so one line can be found and counted across a run.
 * - Records are normalized at CONSTRUCTION, not at the sink: masked,
 *   error-shaped, cycle-cut. A sink that had to remember to mask would
 *   eventually be a sink that forgot.
 */

export type Level = "error" | "warn" | "info" | "debug" | "trace"

/** OTel severity numbers: one integer compare gates a call. */
export const SEVERITY: Readonly<Record<Level, number>> = { error: 17, warn: 13, info: 9, debug: 5, trace: 1 }

export type Fields = Readonly<{ [key: string]: unknown }>

/** Fields, or a thunk deferring their construction PAST the gate. */
export type LazyFields = Fields | (() => Fields)

export type LogRecord = Readonly<{
  /** Milliseconds, from the injected clock — never read here. */
  ts: number
  level: Level
  channel: string
  /** The CONSTANT template; all variability lives in `fields`. */
  msg: string
  fields: Fields
}>

export interface Logger {
  /** A human should act. Expected, handled conditions are not errors. */
  error(msg: string, fields?: LazyFields): void
  /** Degraded but self-healing. */
  warn(msg: string, fields?: LazyFields): void
  /** State changes an operator wants on by default. */
  info(msg: string, fields?: LazyFields): void
  /** Off by default; surgical, per channel. */
  debug(msg: string, fields?: LazyFields): void
  /** The finest plane — per-chunk progress, per-frame delivery. */
  trace(msg: string, fields?: LazyFields): void
  /** One integer compare, for call-site work a thunk cannot defer. */
  enabled(level: Level): boolean
  /** Context bound once and carried: a head name, a call id. */
  child(bindings: Fields): Logger
}

export interface Sink {
  handle(record: LogRecord): void
}

/**
 * What a part is handed: the right to name its own channel, and nothing
 * else. Levels are fixed at construction — logging is composition policy,
 * and a machine that could re-dial a channel would eventually silence the
 * one an operator was reading.
 */
export interface Log {
  channel(name: string): Logger
}

const RESERVED = new Set(["ts", "level", "channel", "msg"])

/** A field whose KEY names a credential is masked wherever it came from,
 * so an accidental `{ headers }` never carries one onto a console. */
const SENSITIVE = /(authorization|x-api-key|api[-_]?key|apikey|password|passphrase|secret|token|cookie|credential)/i

const normalize = (value: unknown, seen: WeakSet<object>): unknown => {
  if (value instanceof Error) {
    return { type: value.name, message: value.message, ...(value.stack !== undefined ? { stack: value.stack } : {}) }
  }
  if (typeof value === "bigint") return value.toString()
  if (typeof value !== "object" || value === null) return value
  if (seen.has(value)) return "[circular]"
  seen.add(value)
  if (Array.isArray(value)) return value.map((entry) => normalize(entry, seen))
  const out: { [key: string]: unknown } = {}
  for (const [key, entry] of Object.entries(value as { [key: string]: unknown })) {
    if (entry === undefined) continue
    out[key] = SENSITIVE.test(key) ? "[redacted]" : normalize(entry, seen)
  }
  return out
}

/** Normalize caller fields ONCE, at construction: reserved names moved
 * aside, credential-shaped keys masked, errors shaped into a field
 * (never extra lines), cycles cut, bigints made printable. */
export const normalizeFields = (raw: Fields): Fields => {
  const out: { [key: string]: unknown } = {}
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined) continue
    const name = RESERVED.has(key) ? `caller_${key}` : key
    out[name] = SENSITIVE.test(key) ? "[redacted]" : normalize(value, new WeakSet())
  }
  return out
}

/**
 * The logger a part gets when composition handed it none. Logging is
 * composition policy: a machine under test says nothing, and no part has
 * to guard every call with a null check.
 */
const nullLogger: Logger = {
  error: () => undefined,
  warn: () => undefined,
  info: () => undefined,
  debug: () => undefined,
  trace: () => undefined,
  enabled: () => false,
  child: () => nullLogger,
}

/** The log a part gets when composition wired it none: a machine under
 * test says nothing, and no part guards its calls with a null check. */
export const nullLog: Log = { channel: () => nullLogger }
