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
