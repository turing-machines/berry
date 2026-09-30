import type {Clock} from '../../machine/control/clock.ts'
import {validateValue} from '../../machine/control/tool-definition.ts'
import {streamTimeoutSchema} from './settings.ts'

export type StreamTimeouts = Readonly<{first_data_ms: number; idle_ms: number}>

export function streamTimeouts(value: unknown): StreamTimeouts {
  validateValue(value, streamTimeoutSchema)
  return value as StreamTimeouts
}

export class StreamTimeoutError extends Error {
  constructor(phase: 'first_data' | 'idle', milliseconds: number) {
    super(`OpenRouter stream ${phase} timeout after ${milliseconds}ms without model data`)
    this.name = 'StreamTimeoutError'
  }
}

// One clock covers HTTP startup and meaningful SSE data. Heartbeats and role-only
// frames cannot renew it. Local decoding/publication backpressure is not provider
// inactivity. This owner cancels one attempt; it never issues a retry.
export class StreamTimeout {
  readonly #clock: Clock
  readonly #limits: StreamTimeouts
  readonly #abort = new AbortController()
  readonly signal: AbortSignal
  #phase: 'first_data' | 'idle' = 'first_data'
  #remaining: number

  constructor(limits: StreamTimeouts, clock: Clock, signal: AbortSignal) {
    this.#limits = streamTimeouts(limits)
    this.#clock = clock
    this.#remaining = limits.first_data_ms
    this.signal = AbortSignal.any([signal, this.#abort.signal])
  }

  progress(): void { this.#phase = 'idle'; this.#remaining = this.#limits.idle_ms }

  async wait<T>(operation: () => Promise<T>): Promise<T> {
    this.signal.throwIfAborted()
    const start = this.#clock.now(), timer = new AbortController()
    const signal = AbortSignal.any([this.signal, timer.signal])
    const pending = operation()
    const timeout = this.#clock.wait(Math.max(0, this.#remaining), signal).then(() => {
      signal.throwIfAborted()
      const error = new StreamTimeoutError(this.#phase, this.#limits[this.#phase === 'first_data' ? 'first_data_ms' : 'idle_ms'])
      this.#abort.abort(error)
      throw error
    })
    try {
      const result = await Promise.race([pending, timeout])
      this.signal.throwIfAborted()
      return result
    } catch (error) {
      this.signal.throwIfAborted()
      throw error
    } finally {
      timer.abort()
      this.#remaining -= Math.max(0, this.#clock.now() - start)
    }
  }
}
