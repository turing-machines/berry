export type LogLevel = 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'fatal'
export type LogFields = Readonly<Record<string, string | number | boolean | undefined>>
export type LogRecord = Readonly<{
  schemaVersion: 1
  timestamp: string
  severityText: LogLevel
  severityNumber: number
  scope: string
  name: string
  sequence: number
  attributes: LogFields
}>

export interface LogSink { write(record: LogRecord): void }

// Only fixed public endpoint categories cross the diagnostic boundary.
export function logRoute(path: string): string {
  const resource = path.split(/[/?]/, 3)[1]
  return ['machine', 'observations', 'targets', 'files', 'resources', 'agents', 'instances', 'executions', 'bundles', 'values', 'ports',
    'reset', 'calls', 'preparations', 'installations', 'account-signin'].includes(resource ?? '') ? resource! : 'unknown'
}

const severity = {trace: 1, debug: 5, info: 9, warn: 13, error: 17, fatal: 21, off: Infinity}
const label = /^[a-z][a-z0-9_.-]{0,79}$/
const numeric = new Set(['durationMs', 'queueMs', 'delayMs', 'count', 'bytes', 'values', 'events', 'revision', 'generation',
  'pending', 'active', 'capacity', 'attempt', 'statusCode', 'processId', 'exitCode', 'uptimeMs', 'rssBytes',
  'heapBytes', 'cpuUserMs', 'cpuSystemMs', 'eventLoopDelayMs', 'inputTokens', 'outputTokens', 'cachedTokens',
  'dropped', 'written', 'submitted', 'failures', 'filtered', 'invalid', 'queuedBytes', 'sequence', 'port', 'cacheBytes',
  'meanMs', 'maximumMs', 'p50UpperMs', 'p95UpperMs', 'p99UpperMs', 'overflow', 'unmeasured', 'sourceLine', 'sourceColumn'])
const identifiers = new Set(['machineId', 'executionId', 'callId', 'rootId', 'parentCallId', 'requestId', 'runId', 'targetId', 'artifactId', 'valueId', 'sourceId'])
const words = new Set(['operation', 'outcome', 'phase', 'reason', 'route', 'method', 'service', 'category', 'errorType', 'errorCode', 'mode'])
const booleans = new Set(['observed', 'recovering', 'cached', 'replayed', 'complete'])

// This is metadata admission, not redaction of arbitrary payloads. Producers
// select known fields; messages, stacks, paths and nested objects have no form.
function fields(input: LogFields): LogFields {
  const result: Record<string, string | number | boolean> = {}
  for (const key of Object.keys(input)) {
    const value = input[key]
    if (value === undefined) continue
    if (numeric.has(key) && typeof value === 'number' && Number.isFinite(value) && value >= 0
      || booleans.has(key) && typeof value === 'boolean'
      || words.has(key) && typeof value === 'string' && /^[a-zA-Z][a-zA-Z0-9_.-]{0,79}$/.test(value)
      || identifiers.has(key) && typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_:/.-]{0,255}$/.test(value)) result[key] = value
  }
  return Object.freeze(result)
}

export function parseLog(line: string): LogRecord | undefined {
  try {
    const value = JSON.parse(line) as LogRecord
    if (!value || typeof value !== 'object' || value.schemaVersion !== 1
      || Object.keys(value).length !== 8 || typeof value.timestamp !== 'string'
      || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value.timestamp)
      || !Object.hasOwn(severity, value.severityText) || value.severityNumber !== severity[value.severityText]
      || !Number.isSafeInteger(value.sequence) || value.sequence < 1
      || typeof value.scope !== 'string' || !label.test(value.scope) || typeof value.name !== 'string' || !label.test(value.name)
      || !value.attributes || typeof value.attributes !== 'object' || Array.isArray(value.attributes)
      || JSON.stringify(fields(value.attributes)) !== JSON.stringify(value.attributes)) return undefined
    return value
  } catch {return undefined}
}

export function logError(error: unknown): LogFields {
  // Even Error.name/code may come from a provider. Only known classifications
  // cross this boundary; never serialize the object or its message/cause text.
  try {
    if (!(error instanceof Error)) return {errorType: 'UnknownError'}
    const errorType = ['Error', 'TypeError', 'RangeError', 'SyntaxError', 'AbortError', 'TimeoutError', 'AggregateError'].includes(error.name)
      ? error.name : 'Error'
    const code = 'code' in error ? error.code : undefined
    const errorCode = typeof code === 'string' && ['EACCES', 'EPERM', 'ENOSPC', 'EIO', 'ENOENT', 'EPIPE', 'ECONNRESET',
      'ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT',
      'UND_ERR_BODY_TIMEOUT', 'UND_ERR_SOCKET', 'BERRY_BINDING_UNAVAILABLE', 'BERRY_PERMISSION_REVOKED'].includes(code) ? code : undefined
    const status = 'status' in error ? error.status : undefined
    return {errorType, errorCode, ...(typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599 ? {statusCode: status} : {})}
  } catch { return {errorType: 'UnknownError'} }
}

type Options = Readonly<{
  sink: LogSink
  level?: string
  timestamp: () => string
  monotonic: () => number
}>
type State = {
  sink: LogSink; timestamp: () => string; monotonic: () => number
  base: number; levels: ReadonlyMap<string, number>
  submitted: number; filtered: number; invalid: number; failures: number; sequence: number; unmeasured: number
  timings: Map<string, Timing>
}

const bounds = [1, 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 15000, 60000]
class Timing {
  #count = 0
  #failures = 0
  #total = 0
  #maximum = 0
  readonly #buckets = Array<number>(bounds.length + 1).fill(0)
  add(duration: number, failed: boolean): void {
    const index = bounds.findIndex(bound => duration <= bound)
    this.#buckets[index < 0 ? bounds.length : index]!++
    this.#count++; this.#failures += Number(failed); this.#total += duration; this.#maximum = Math.max(this.#maximum, duration)
  }
  #percentile(fraction: number): number | undefined {
    let count = 0
    const target = Math.ceil(this.#count * fraction)
    for (let index = 0; index < this.#buckets.length; index++) {
      count += this.#buckets[index]!
      if (count >= target) return bounds[index]
    }
    return undefined
  }
  get snapshot(): LogFields {return {count: this.#count, failures: this.#failures, meanMs: this.#total / this.#count,
    maximumMs: this.#maximum, p50UpperMs: this.#percentile(0.5), p95UpperMs: this.#percentile(0.95), p99UpperMs: this.#percentile(0.99),
    overflow: this.#buckets.at(-1)!}}
}

export class Logger {
  readonly #state: State
  readonly #scope: string
  readonly #fields: LogFields

  constructor(options: Options, scope = 'platform', context: LogFields = {}, state?: State) {
    if (!label.test(scope)) throw new Error('Invalid logging scope')
    const levels = new Map<string, number>()
    let base = severity.info
    if (!state) for (const term of (options.level ?? 'info').split(',')) {
      const [name, value, extra] = term.trim().split('=')
      const level = value ?? name
      if (!level || !Object.hasOwn(severity, level) || extra !== undefined || value !== undefined && (!name || !label.test(name))
        || levels.size >= 64) throw new Error('Invalid logging threshold configuration')
      if (value === undefined) base = severity[level as keyof typeof severity]
      else levels.set(name!, severity[level as keyof typeof severity])
    }
    this.#state = state ?? {sink: options.sink, timestamp: options.timestamp, monotonic: options.monotonic,
      base, levels, submitted: 0, filtered: 0, invalid: 0, failures: 0, sequence: 0, unmeasured: 0, timings: new Map()}
    this.#scope = scope
    this.#fields = fields(context)
  }

  static silent(): Logger { return new Logger({sink: {write() {}}, level: 'off', timestamp: () => '', monotonic: () => 0}) }

  scope(name: string): Logger { return new Logger(this.#state, name, this.#fields, this.#state) }
  with(context: LogFields): Logger { return new Logger(this.#state, this.#scope, {...this.#fields, ...fields(context)}, this.#state) }
  enabled(level: LogLevel): boolean { return severity[level] >= (this.#state.levels.get(this.#scope) ?? this.#state.base) }
  get configuration(): string {
    const name = (value: number) => Object.entries(severity).find(([, number]) => number === value)![0]
    return [name(this.#state.base), ...[...this.#state.levels].map(([scope, level]) => scope + '=' + name(level))].join(',')
  }
  get statistics() {
    const {submitted, filtered, invalid, failures, unmeasured} = this.#state
    return {submitted, filtered, invalid, failures, unmeasured}
  }
  get measurements(): readonly LogFields[] {
    return [...this.#state.timings].map(([key, timing]) => {
      const [category, operation, phase, route] = key.split(':')
      return {category, operation, phase, ...(route ? {route} : {}), ...timing.snapshot}
    })
  }
  time(): number {
    try { const value = this.#state.monotonic(); return Number.isFinite(value) ? value : 0 } catch { return 0 }
  }
  elapsed(start: number): number { return Math.max(0, this.time() - start) }

  emit(level: LogLevel, name: string, attributes: LogFields | (() => LogFields) = {}): void {
    try {
      if (!label.test(name)) {this.#state.invalid++; return}
      const enabled = this.enabled(level)
      // Metadata already computed by an operation contributes to fixed-size
      // cumulative timing summaries even when its detailed event is filtered.
      // Lazy producers remain unevaluated when disabled; off disables sampling.
      if (!enabled && typeof attributes === 'function') {this.#state.filtered++; return}
      const input = typeof attributes === 'function' ? attributes() : attributes
      if ((this.#state.levels.get(this.#scope) ?? this.#state.base) !== Infinity && !['logging', 'process'].includes(this.#scope)) {
        for (const [phase, duration] of [['operation', input.durationMs], ['queue', input.queueMs]] as const) {
          if (typeof duration !== 'number' || !Number.isFinite(duration) || duration < 0) continue
          const route = typeof input.route === 'string' && label.test(input.route) ? input.route : ''
          const key = [this.#scope, name, phase, route].join(':')
          let timing = this.#state.timings.get(key)
          if (!timing && this.#state.timings.size < 128) {timing = new Timing(); this.#state.timings.set(key, timing)}
          if (timing) timing.add(duration, ['failed', 'unknown', 'deadline', 'refused', 'disconnected'].includes(String(input.outcome)))
          else this.#state.unmeasured++
        }
      }
      if (!enabled) {this.#state.filtered++; return}
      const accepted = fields(input)
      this.#state.invalid += Object.keys(input).filter(key => input[key] !== undefined && !Object.hasOwn(accepted, key)).length
      this.#state.sink.write(Object.freeze({schemaVersion: 1, timestamp: this.#state.timestamp(),
        severityText: level, severityNumber: severity[level], scope: this.#scope, name,
        sequence: ++this.#state.sequence,
        attributes: Object.freeze({...this.#fields, ...accepted})}))
      this.#state.submitted++
    } catch { this.#state.failures++ }
  }
}
