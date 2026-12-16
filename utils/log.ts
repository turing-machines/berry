import {errorDiagnostic, type ErrorDiagnostic} from './error.ts'

export type LogLevel = 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'fatal'
export type LogFields = Readonly<
  Partial<Record<typeof fields.numeric[number], number | undefined>> &
  Partial<Record<typeof fields.identifiers[number] | typeof fields.words[number] | typeof fields.trace[number] | typeof fields.context[number] | 'startedAt', string | undefined>> &
  Partial<Record<typeof fields.booleans[number], boolean | undefined>>>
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

/** Host-supplied standard trace context. It observes work; it never owns dispatch. */
export interface LogTracing {
  current(): LogFields
  start(scope: string, name: string, startedAt: string, fields: LogFields): LogSpan
}

export interface LogSpan {
  readonly fields: LogFields
  run<T>(work: () => T): T
  end(durationMs: number, fields: LogFields): void
}

export interface LogOperation {
  readonly durationMs: number
  run<T>(work: () => T): T
  end(level: LogLevel, fields?: LogFields): void
}

const severity = {trace: 1, debug: 5, info: 9, warn: 13, error: 17, fatal: 21, off: Infinity}
const label = /^[a-z][a-z0-9_.-]{0,79}$/
export const logFailed = (outcome: string | undefined): boolean => ['failed', 'unknown', 'deadline', 'refused', 'disconnected'].includes(outcome ?? '')
const fields = {
  numeric: ['durationMs', 'queueMs', 'delayMs', 'count', 'bytes', 'values', 'events', 'revision', 'generation', 'checkpointRevision',
  'pending', 'active', 'capacity', 'attempt', 'statusCode', 'processId', 'exitCode', 'uptimeMs', 'rssBytes',
  'heapBytes', 'cpuUserMs', 'cpuSystemMs', 'eventLoopDelayMs', 'inputTokens', 'outputTokens', 'cachedTokens',
  'dropped', 'written', 'submitted', 'failures', 'filtered', 'invalid', 'queuedBytes', 'sequence', 'port', 'cacheBytes',
  'meanMs', 'maximumMs', 'p50UpperMs', 'p95UpperMs', 'p99UpperMs', 'overflow', 'unmeasured', 'sourceLine', 'sourceColumn'],
  identifiers: ['runtimeId', 'executionId', 'callId', 'rootId', 'parentCallId', 'requestId', 'runId', 'targetId', 'artifactId', 'valueId', 'sourceId', 'viewId'],
  words: ['operation', 'outcome', 'phase', 'reason', 'route', 'method', 'service', 'category', 'errorType', 'errorCode', 'mode'],
  booleans: ['observed', 'recovering', 'cached', 'replayed', 'complete'],
  trace: ['exception.stacktrace'],
  context: ['traceId', 'spanId', 'parentSpanId'],
} as const
const numeric: ReadonlySet<string> = new Set(fields.numeric)
const identifiers: ReadonlySet<string> = new Set(fields.identifiers)
const words: ReadonlySet<string> = new Set(fields.words)
const booleans: ReadonlySet<string> = new Set(fields.booleans)
const wordPattern = /^[a-zA-Z][a-zA-Z0-9_.-]{0,79}$/
const errorTypes = new Set([
  'Error', 'TypeError', 'RangeError', 'SyntaxError', 'AbortError', 'TimeoutError', 'AggregateError', 'UnknownError',
  'InvalidCallInput', 'RetainedBindingUnavailable', 'PermissionDenied', 'CallBudgetExhausted',
  'PortClosed', 'PortFull', 'PortReadPending', 'SuspensionRefused', 'SessionRefused', 'ObservationRefused',
  'CommitRefused', 'HistoryExpired', 'CapacityExhausted', 'JournalClosed', 'GenerationResponseError',
  'MediaRepresentationError', 'ApiError', 'HTTPError', 'SessionError', 'UsageError', 'Refusal',
])
const errorCodes = new Set(['EACCES', 'EPERM', 'ENOSPC', 'EIO', 'ENOENT', 'EPIPE', 'ECONNRESET', 'EADDRINUSE',
  'ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT', 'UND_ERR_SOCKET', 'ERR_STREAM_PREMATURE_CLOSE', 'ERR_STREAM_DESTROYED',
  'ERR_HTTP2_STREAM_ERROR', 'ERR_HTTP2_ERROR', 'ERR_WORKER_INIT_FAILED', 'ERR_WORKER_OUT_OF_MEMORY',
  'BERRY_BINDING_UNAVAILABLE', 'BERRY_PERMISSION_REVOKED'])
const compiledSource = '[a-zA-Z0-9_/-]{1,180}-[A-Z0-9]{8}\\.js'
const releaseSource = '[a-f0-9]{64}/[a-zA-Z0-9_/-]{1,172}\\.(?:ts|mjs|js)'
const berrySource = '(?:runtime|host|adapters|server|cli|sdk|utils)/(?:[a-zA-Z0-9_-]+/)*[a-zA-Z0-9_-]+(?:\\.[a-zA-Z0-9_-]+){0,2}\\.(?:ts|mjs|js)'
const compiledLocation = new RegExp('(?:^|/)compiled/(' + compiledSource + ')$')
// Keep the release digest and source path without exposing its installation directory.
const releaseLocation = new RegExp('(?:^|/)(' + releaseSource + ')$')
const berryModule = new RegExp('^' + berrySource + '$')
const cliPackageLocation = new RegExp('/node_modules/@berry/cli/(' + berrySource + ')$')
const selfUrl = typeof import.meta?.url === 'string' ? import.meta.url.replaceAll('\\', '/') : ''
const selfRoot = /\/utils\/log\.(?:ts|js)$/.test(selfUrl) ? selfUrl.slice(0, selfUrl.lastIndexOf('/utils/log.') + 1) : ''
const rawSelfPath = selfRoot.startsWith('file://') ? decodeURIComponent(selfRoot.slice(7)) : ''
const selfPath = /^\/[A-Za-z]:\//.test(rawSelfPath) ? rawSelfPath.slice(1) : rawSelfPath
const frame = new RegExp('^ *at (compiled:' + compiledSource + '|release:' + releaseSource
  + '|berry:' + berrySource + '|renderer:[a-f0-9]{32}):[1-9][0-9]{0,8}:[1-9][0-9]{0,8}$')

function berryLocation(path: string | undefined): string | undefined {
  if (!path) return undefined
  const pkg = path.match(cliPackageLocation)
  if (pkg && pkg[1]!.length <= 200) return pkg[1]
  for (const prefix of [selfRoot, selfPath]) {
    if (!prefix) continue
    const at = path.lastIndexOf(prefix)
    if (at < 0) continue
    const rel = path.slice(at + prefix.length)
    if (rel.length <= 200 && berryModule.test(rel)) return rel
  }
  return undefined
}

// Only public build identities cross the log boundary. Absolute directories,
// origins, query strings and arbitrary filenames can contain private content.
export function logSource(filename: string | undefined, line?: number, column?: number): LogFields {
  const path = filename?.replaceAll('\\', '/'), compiled = path?.match(compiledLocation)
  const renderer = path?.match(/\/_expo\/static\/js\/web\/index-([a-f0-9]{32})\.js$/)
  const release = path?.match(releaseLocation)
  const berry = berryLocation(path)
  const sourceId = compiled ? 'compiled:' + compiled[1] : release ? 'release:' + release[1]
    : berry ? 'berry:' + berry : renderer ? 'renderer:' + renderer[1] : undefined
  return sourceId ? {sourceId, ...(Number.isSafeInteger(line) && line! > 0 ? {sourceLine: line} : {}),
    ...(Number.isSafeInteger(column) && column! > 0 ? {sourceColumn: column} : {})} : {}
}

function logStack(error: Error): string | undefined {
  try {
    if (typeof error.stack !== 'string') return
    const lines = error.stack.slice(0, 32768).split('\n').slice(1, 33).flatMap(line => {
      const match = line.match(/^(.*):([1-9][0-9]{0,8}):([1-9][0-9]{0,8})\)?$/)
      if (!match) return []
      const location = logSource(match[1], Number(match[2]), Number(match[3]))
      return location.sourceId ? [`    at ${location.sourceId}:${location.sourceLine}:${location.sourceColumn}`] : []
    }).slice(0, 8)
    return lines.length ? lines.join('\n') : undefined
  } catch {return undefined}
}

function logTrace(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 8192 && value.split('\n').every(line => {
    if (line === '...' || frame.test(line)) return true
    const heading = line.match(/^ *(?:(?:Caused by|Aggregate): )?([a-zA-Z]+)(?: \(([A-Z_]+)\))?$/)
    return !!heading && errorTypes.has(heading[1]!) && (heading[2] === undefined || errorCodes.has(heading[2]))
  })
}

// This is metadata admission, not redaction of arbitrary payloads. Producers
// select known fields; raw messages, stacks, paths and nested objects have no form.
export function logFields(input: Readonly<Record<string, unknown>>): LogFields {
  const result: Record<string, string | number | boolean> = {}
  for (const key of Object.keys(input)) {
    const value = input[key]
    if (value === undefined) continue
    if (numeric.has(key) && typeof value === 'number' && Number.isFinite(value) && value >= 0
      || booleans.has(key) && typeof value === 'boolean'
      || words.has(key) && typeof value === 'string' && wordPattern.test(value)
      || identifiers.has(key) && typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_:/+.-]{0,255}$/.test(value)
      || key === 'startedAt' && typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)
      || fields.context.includes(key as typeof fields.context[number]) && typeof value === 'string'
        && (key === 'traceId' ? /^[a-f0-9]{32}$/ : /^[a-f0-9]{16}$/).test(value) && /[1-9a-f]/.test(value)
      || key === fields.trace[0] && logTrace(value)) result[key] = value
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
      || JSON.stringify(logFields(value.attributes)) !== JSON.stringify(value.attributes)) return undefined
    return value
  } catch {return undefined}
}

export function logError(error: unknown): LogFields {
  // Even Error.name/code may come from a provider. Only known classifications
  // cross this boundary; never serialize the object or its message/cause text.
  try {
    if (!(error instanceof Error)) return {errorType: 'UnknownError'}
    // The shared diagnostic reader owns cause/aggregate bounds and cycles.
    // Logs project only classifications and public code locations from it.
    // Dropping every stack/cause once made streamed failures untraceable.
    const diagnostic = errorDiagnostic(error, logStack), lines: string[] = []
    const errorType = errorTypes.has(diagnostic.name) ? diagnostic.name : 'Error'
    const code = 'code' in error ? error.code : undefined
    let errorCode = typeof code === 'string' && errorCodes.has(code) ? code : undefined
    const status = 'status' in error ? error.status : undefined
    const rawReason = errorTypes.has(diagnostic.name)
      ? ('reason' in error && typeof error.reason === 'string' ? error.reason
        : 'problem' in error && typeof error.problem === 'object' && error.problem !== null && 'reason' in error.problem && typeof error.problem.reason === 'string'
          ? error.problem.reason : undefined)
      : undefined
    const reason = rawReason && wordPattern.test(rawReason) ? rawReason : undefined
    const append = (value: ErrorDiagnostic, prefix: string, depth = 0) => {
      const indent = '  '.repeat(depth)
      const knownCode = typeof value.code === 'string' && errorCodes.has(value.code) ? value.code : undefined
      if (!errorCode && knownCode) errorCode = knownCode
      lines.push(indent + prefix + (errorTypes.has(value.name) ? value.name : 'Error')
        + (knownCode ? ' (' + knownCode + ')' : ''))
      if (value.stack) lines.push(...value.stack.split('\n').map(line => indent + line))
      if (value.cause) append(value.cause, 'Caused by: ', depth + 1)
      for (const child of value.errors ?? []) append(child, 'Aggregate: ', depth + 1)
    }
    append(diagnostic, '')
    let trace = lines.join('\n')
    if (trace.length > 8192) trace = trace.slice(0, trace.lastIndexOf('\n', 8188)) + '\n...'
    return {errorType, errorCode, ...(reason ? {reason} : {}),
      ...(typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599 ? {statusCode: status} : {}),
      ...(lines.length > 1 ? {'exception.stacktrace': trace} : {})}
  } catch { return {errorType: 'UnknownError'} }
}

type Options = Readonly<{
  sink: LogSink
  level?: string
  timestamp: () => string
  monotonic: () => number
  tracing?: LogTracing
}>
type State = {
  sink: LogSink; timestamp: () => string; monotonic: () => number
  tracing?: LogTracing
  base: number; levels: ReadonlyMap<string, number>
  submitted: number; filtered: number; invalid: number; failures: number; sequence: number; unmeasured: number
  timings: Map<string, Timing>
  reportedProblems: number
}

/** One cumulative histogram for diagnostics and monitoring projections. */
export class Timing {
  static readonly bounds = Object.freeze([1, 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 15000, 60000,
    120000, 300000, 600000, 1800000, 3600000, 7200000])
  #count = 0
  #reported = 0
  #failures = 0
  #total = 0
  #maximum = 0
  readonly #bounds: readonly number[]
  readonly #buckets: number[]
  constructor(bounds: readonly number[] = Timing.bounds) {
    if (!bounds.length || bounds.length > 64 || bounds.some((bound, index) => !Number.isFinite(bound)
      || bound <= 0 || index > 0 && bound <= bounds[index - 1]!)) throw new Error('Invalid duration histogram bounds')
    this.#bounds = Object.freeze([...bounds]); this.#buckets = Array<number>(bounds.length + 1).fill(0)
  }
  record(duration: number, failed = false): void {
    if (!Number.isFinite(duration) || duration < 0) return
    const index = this.#bounds.findIndex(bound => duration <= bound)
    this.#buckets[index < 0 ? this.#bounds.length : index]!++
    this.#count++; this.#failures += Number(failed); this.#total += duration; this.#maximum = Math.max(this.#maximum, duration)
  }
  #percentile(fraction: number): number | undefined {
    if (!this.#count) return undefined
    let count = 0
    const target = Math.ceil(this.#count * fraction)
    for (let index = 0; index < this.#buckets.length; index++) {
      count += this.#buckets[index]!
      if (count >= target) return this.#bounds[index]
    }
    return undefined
  }
  get snapshot() {return {count: this.#count, failures: this.#failures, totalMs: this.#total,
    maximumMs: this.#maximum, boundsMs: this.#bounds, buckets: [...this.#buckets]}}
  get summary(): LogFields {return {count: this.#count, failures: this.#failures, meanMs: this.#count ? this.#total / this.#count : undefined,
    maximumMs: this.#maximum, p50UpperMs: this.#percentile(0.5), p95UpperMs: this.#percentile(0.95), p99UpperMs: this.#percentile(0.99),
    overflow: this.#buckets.at(-1)!}}
  sample(): LogFields | undefined {
    if (this.#reported === this.#count) return
    this.#reported = this.#count
    return this.summary
  }
}

function measurement(key: string, fields: LogFields): LogFields {
  const [category, operation, phase, route] = key.split(':')
  return {category, operation, phase, ...(route ? {route} : {}), ...fields}
}

export class Logger implements LogSink {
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
      ...(options.tracing ? {tracing: options.tracing} : {}),
      base, levels, submitted: 0, filtered: 0, invalid: 0, failures: 0, sequence: 0, unmeasured: 0, timings: new Map(), reportedProblems: 0}
    this.#scope = scope
    this.#fields = logFields(context)
  }

  static silent(monotonic: () => number = () => 0): Logger { return new Logger({sink: {write() {}}, level: 'off', timestamp: () => '', monotonic}) }

  scope(name: string): Logger { return new Logger(this.#state, name, this.#fields, this.#state) }
  with(context: LogFields): Logger { return new Logger(this.#state, this.#scope, {...this.#fields, ...logFields(context)}, this.#state) }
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
    return [...this.#state.timings].map(([key, timing]) => measurement(key, timing.summary))
  }
  summarize(): void {
    const log = this.scope('logging'), stats = this.statistics
    const problems = stats.invalid + stats.failures + stats.unmeasured
    if (problems !== this.#state.reportedProblems) {
      this.#state.reportedProblems = problems
      log.emit('warn', 'logging.producer', stats)
    }
    if (log.enabled('info')) for (const [key, timing] of this.#state.timings) {
      const sample = timing.sample()
      if (sample) log.emit('info', 'operation.summary', measurement(key, sample))
    }
  }
  time(): number {
    try { const value = this.#state.monotonic(); return Number.isFinite(value) ? value : 0 } catch { return 0 }
  }
  elapsed(start: number): number { return Math.max(0, this.time() - start) }

  start(name: string, fields: LogFields = {}, timing?: Timing): LogOperation {
    const owner = this, start = this.time()
    let span: LogSpan | undefined, startedAt: string | undefined, duration: number | undefined
    const attributes = {...this.#current(), ...this.#fields, ...logFields(fields)}
    if (this.enabled('fatal')) try {
      startedAt = this.#state.timestamp()
      if (label.test(name)) span = this.#state.tracing?.start(this.#scope, name, startedAt, attributes)
    } catch {this.#state.failures++}
    const context = {...attributes, ...span?.fields}
    this.emit('trace', 'operation.started', {...context, operation: name})
    return {
      get durationMs() {return duration ?? owner.elapsed(start)},
      run<T>(work: () => T): T {
        if (!span) return work()
        // A failed observer cannot repeat an accepted effect or replace the
        // callback's value/error. Capture its result before returning through it.
        let entered = false, failed = false, result: T | undefined, failure: unknown
        try {span.run(() => {
          if (entered) return
          entered = true
          try {result = work()} catch (error) {failed = true; failure = error}
        })} catch {owner.#state.failures++}
        if (!entered) return work()
        if (failed) throw failure
        return result as T
      },
      end(level, fields = {}) {
        if (duration !== undefined) return
        duration = owner.elapsed(start)
        const terminal = {...context, ...logFields(fields), startedAt, durationMs: duration}
        timing?.record(duration, logFailed(terminal.outcome))
        try {span?.end(duration, terminal)} catch {owner.#state.failures++}
        owner.emit(level, name, terminal)
      },
    }
  }

  async measure<T>(name: string, fields: LogFields, work: () => Promise<T>, timing?: Timing): Promise<T> {
    const operation = this.start(name, fields, timing)
    return operation.run(async () => {
      try {
        const result = await work()
        operation.end('trace', {outcome: 'completed'})
        return result
      } catch (error) {
        const diagnostic = logError(error)
        const outcome = diagnostic.errorType === 'AbortError' ? 'cancelled' : diagnostic.errorType === 'TimeoutError' ? 'deadline' : 'failed'
        operation.end(outcome === 'cancelled' ? 'debug' : 'warn', {...diagnostic, outcome})
        throw error
      }
    })
  }

  #current(): LogFields {
    try {return logFields(this.#state.tracing?.current() ?? {})}
    catch {this.#state.failures++; return {}}
  }

  // Forward admitted records without changing their origin or measuring work twice.
  write(record: LogRecord): void {
    try {this.#state.sink.write(record); this.#state.submitted++}
    catch {this.#state.failures++}
  }

  emit(level: LogLevel, name: string, attributes: LogFields | (() => LogFields) = {}): void {
    try {
      if (!label.test(name)) {this.#state.invalid++; return}
      const enabled = this.enabled(level)
      // Metadata already computed by an operation contributes to fixed-size
      // cumulative timing summaries even when its detailed event is filtered.
      // Lazy producers remain unevaluated when disabled; off disables sampling.
      if (!enabled && typeof attributes === 'function') {this.#state.filtered++; return}
      const input = {...this.#current(), ...this.#fields, ...(typeof attributes === 'function' ? attributes() : attributes)}
      if ((this.#state.levels.get(this.#scope) ?? this.#state.base) !== Infinity && !['logging', 'process'].includes(this.#scope)) {
        for (const [phase, duration] of [['operation', input.durationMs], ['queue', input.queueMs]] as const) {
          if (typeof duration !== 'number' || !Number.isFinite(duration) || duration < 0) continue
          const route = typeof input.route === 'string' && label.test(input.route) ? input.route : ''
          const key = [this.#scope, name, phase, route].join(':')
          let timing = this.#state.timings.get(key)
          if (!timing && this.#state.timings.size < 128) {timing = new Timing(); this.#state.timings.set(key, timing)}
          if (timing) timing.record(duration, logFailed(input.outcome))
          else this.#state.unmeasured++
        }
      }
      if (!enabled) {this.#state.filtered++; return}
      const accepted = logFields(input)
      for (const [key, value] of Object.entries(input)) if (value !== undefined && !Object.hasOwn(accepted, key)) this.#state.invalid++
      this.write(Object.freeze({schemaVersion: 1, timestamp: this.#state.timestamp(),
        severityText: level, severityNumber: severity[level], scope: this.#scope, name,
        sequence: ++this.#state.sequence,
        attributes: Object.freeze({...this.#fields, ...accepted})}))
    } catch { this.#state.failures++ }
  }
}
