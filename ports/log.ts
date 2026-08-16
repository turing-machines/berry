/**
 * The log port (§18): a window out of the machine, not a world it acts
 * on — the record stays the truth, the diagnostic plane is lossy by
 * design and never a block. Composition builds the hub and hands each
 * part its channel; an unwired part says nothing, so tests are silent by
 * construction (§18.1).
 */

export type LogLevel = "error" | "warn" | "info" | "debug" | "trace"

/** Fields may be a thunk so a disabled trace costs nothing (§18.2). */
export type LogFields = Readonly<{ [key: string]: unknown }> | (() => Readonly<{ [key: string]: unknown }>)

export interface Log {
  /** The one integer compare, exposed so a caller can skip building work. */
  enabled(level: LogLevel): boolean
  error(message: string, fields?: LogFields): void
  warn(message: string, fields?: LogFields): void
  info(message: string, fields?: LogFields): void
  debug(message: string, fields?: LogFields): void
  trace(message: string, fields?: LogFields): void
}

/** §18.1: the unwired part's voice — nothing. */
export const SILENT: Log = {
  enabled: () => false,
  error: () => undefined,
  warn: () => undefined,
  info: () => undefined,
  debug: () => undefined,
  trace: () => undefined,
}

/** §18.2: the one credential shape — field keys mask by it, the
 * composition redactor collects environment values by it. A key NAMES
 * a credential when its LAST word is one: a substring match once
 * masked every vendor token COUNT ("promptTokenCount" → "•••") and
 * collected BERRY_TOKEN_BUDGET's number as a "secret" that then
 * scarred every log line carrying it — a fanatic redactor blinds the
 * reader it exists to protect. */
const CREDENTIAL_WORDS = new Set(["key", "token", "secret", "password", "passphrase", "authorization", "credential", "apikey"])
export const credentialKey = (name: string): boolean => {
  const last = name
    .split(/[_\-\s.:]+|(?<=[a-z0-9])(?=[A-Z])/)
    .at(-1)
    ?.toLowerCase()
  if (last === undefined || last === "") return false
  return CREDENTIAL_WORDS.has(last) || CREDENTIAL_WORDS.has(last.replace(/s$/, ""))
}

/** §18.2/§11.16: the composition redactor — one object composition
 * builds from the secrets it holds and hands to every door a live value
 * could cross: rendered log lines, process frames entering the record,
 * the composed ModelContext leaving for a provider. The replacement is an
 * evidence mark naming the variable and counting the scrubbed
 * characters — proof a value flowed, never a silent absence. */
export type Redactor = Readonly<{
  /** True only when neither exact values nor shape quarantine is active. */
  empty: boolean
  text(value: string): string
  bytes(value: Uint8Array): Uint8Array
}>

/** §11.16: pure JSON scrubs structurally — string values through the
 * text scrub, a number whose canonical decimal text carries a needle
 * replaced whole by the scrub of that text; an untouched value keeps
 * its composed identity. Every JSON-carrying door uses this one walk,
 * so no door can invent a partial one — and none may serialize then
 * reparse, which a numeric secret inside a longer JSON number turns
 * into a SyntaxError on content that faults every retry. */
export const redactJson = <T>(redact: Redactor | undefined, value: T): T => {
  if (redact === undefined || redact.empty) return value
  return redactValue(redact, value) as T
}

const redactValue = (redact: Redactor, value: unknown): unknown => {
  if (typeof value === "string") return redact.text(value)
  if (typeof value === "number") {
    const text = String(value)
    const scrubbed = redact.text(text)
    return scrubbed === text ? value : scrubbed
  }
  if (Array.isArray(value)) {
    let out: unknown[] | undefined
    for (let i = 0; i < value.length; i += 1) {
      const next = redactValue(redact, value[i])
      if (next !== value[i]) (out ??= [...value])[i] = next
    }
    return out ?? value
  }
  if (typeof value === "object" && value !== null) {
    let out: { [key: string]: unknown } | undefined
    for (const [key, entry] of Object.entries(value)) {
      const next = redactValue(redact, entry)
      if (next !== entry) (out ??= { ...(value as { [key: string]: unknown }) })[key] = next
    }
    return out ?? value
  }
  return value
}

/** §18.2: a composition secret a log record can hold but never render —
 * normalization replaces it before any sink sees it. */
export class Secret {
  readonly reveal: () => string

  constructor(value: string) {
    this.reveal = () => value
    Object.freeze(this)
  }

  toJSON(): string {
    return "•••"
  }

  toString(): string {
    return "•••"
  }
}

export const secret = (value: string): Secret => new Secret(value)
