import {randomUUID} from 'node:crypto'
import {State} from '../runtime/history/state.ts'
import type {History} from '../runtime/history/history.ts'
import {CommitRefused} from '../runtime/history/store.ts'
import {admissionLimits, type SessionLimits} from '../runtime/control/session/checkpoint.ts'
import type {Value} from '../runtime/memory/value.ts'
import {readRuntimeConfig, type RuntimeConfig, type ConfigSnapshot} from '../runtime/config.ts'
import {isObject, mergeConfiguration, sameValue} from '../utils/object.ts'
import type {Logger} from '../utils/log.ts'

const key = 'config'

function configOverrides(value: Value, defaults: Value): Value | undefined {
  if (sameValue(value, defaults)) return undefined
  if (!isObject(value) || !isObject(defaults)) return value
  const diff: Record<string, Value> = {}
  for (const [k, v] of Object.entries(value)) {
    const sub = configOverrides(v, k in defaults ? defaults[k]! : null)
    if (sub !== undefined) diff[k] = sub
  }
  return Object.keys(diff).length ? diff : undefined
}

// State assigns the revision and persists only explicit operator overrides so
// runtime defaults never drift behind future code updates.
export class RuntimeConfiguration {
  readonly #state: State
  readonly #maximum: SessionLimits
  readonly #seed: RuntimeConfig
  readonly #log: Logger | undefined
  #current: ConfigSnapshot
  #wake = new AbortController()

  private constructor(history: History, maximum: SessionLimits, seed: RuntimeConfig, log?: Logger) {
    this.#state = new State(history, 'host:runtime-config')
    this.#maximum = maximum
    this.#seed = readRuntimeConfig({...seed, portBytes: seed.portBytes ?? maximum.valueBytes})
    this.#current = Object.freeze({revision: 0, config: this.#seed})
    this.#log = log
  }

  static observe(history: History, maximum: SessionLimits, seed: RuntimeConfig, signal: AbortSignal) {
    return new RuntimeConfiguration(history, maximum, seed).read(signal)
  }

  static async open(history: History, maximum: SessionLimits, seed: RuntimeConfig, signal: AbortSignal, log?: Logger) {
    const policy = new RuntimeConfiguration(history, maximum, seed, log)
    if (!(await policy.read(signal)).revision) {
      try {await policy.update(0, {}, signal)}
      catch (error) {
        if (!(error instanceof CommitRefused) || !(await policy.read(signal)).revision) throw error
      }
    }
    return policy
  }

  get current() {return this.#current}
  get changed() {return this.#wake.signal}

  #publish(revision: number, config: RuntimeConfig) {
    if (revision > this.#current.revision) {
      const wake = this.#wake
      this.#current = Object.freeze({revision, config})
      this.#wake = new AbortController()
      wake.abort()
      this.#log?.emit('debug', 'runtime.config.applied', {revision})
    }
    return this.#current
  }

  async read(signal: AbortSignal) {
    const {entries} = await this.#state.read([key], signal)
    const entry = entries[0]!
    if (entry.version > this.#current.revision) {
      let saved = entry.value
      if (isObject(saved) && ('processes' in saved || 'schedule' in saved)) {
        const {processes: _p, schedule: _s, ...rest} = saved
        saved = rest
      }
      const config = readRuntimeConfig(mergeConfiguration<Value>(this.#seed as unknown as Value, saved))
      admissionLimits(this.#maximum, config)
      this.#publish(entry.version, config)
    }
    return this.#current
  }

  async update(expected: number, patch: Value, signal: AbortSignal) {
    if (!Number.isSafeInteger(expected) || expected < 0 || !isObject(patch)) throw new TypeError('Expected a config object and a nonnegative revision')
    const current = await this.read(signal)
    if (current.revision !== expected) throw new CommitRefused('Runtime config revision changed')
    let config: RuntimeConfig
    try {
      config = readRuntimeConfig(mergeConfiguration<Value>(current.config, patch))
      admissionLimits(this.#maximum, config)
    } catch (error) {throw new TypeError(error instanceof Error ? error.message : 'Invalid runtime config')}
    signal.throwIfAborted()
    if (expected && sameValue(config, current.config)) return current
    const persisted = configOverrides(config as unknown as Value, this.#seed as unknown as Value) ?? {}
    await this.#state.write({request: randomUUID(), expected, changes: [{key, version: expected, value: persisted}]})
    return this.#publish(expected + 1, config)
  }
}
