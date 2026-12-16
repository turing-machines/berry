import {open, mkdir, rename, rm, type FileHandle} from 'node:fs/promises'
import {closeSync, lstatSync, mkdirSync, openSync, readdirSync, unlinkSync, write, writeSync} from 'node:fs'
import {dirname, join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {constants, monitorEventLoopDelay, PerformanceObserver, type PerformanceNodeEntry} from 'node:perf_hooks'
import type {DatabaseSync} from 'node:sqlite'
import {createContextKey, trace, SpanStatusCode} from '@opentelemetry/api'
import {AsyncLocalStorageContextManager} from '@opentelemetry/context-async-hooks'
import {AlwaysOffSampler, TracerProvider, type SpanProcessor} from '@opentelemetry/sdk-trace'
import {addHrTimes, millisToHrTime} from '@opentelemetry/core'
import {openDatabase} from '../storage/sqlite-database.ts'
import {Logger, logError, logFields, logFailed, type LogFields, type LogRecord, type LogSink, type LogTracing, type LogSpan} from '../../utils/log.ts'
import {LogQueue} from './queue.ts'

const diagnosticContext = createContextKey('berry.diagnostic-fields')
// The SDK carries these identities intrinsically, not as inherited attributes.
function spanAttributes(fields: LogFields): LogFields {
  const {traceId, spanId, parentSpanId, ...attributes} = logFields(fields)
  return attributes
}

// The SDK owns identities and asynchronous context. Each explicitly composed
// host owns its context manager; installing one must not replace another host's
// global provider or leak a concurrent runtime's fields into its logs.
export class NodeTracing implements LogTracing {
  readonly #context = new AsyncLocalStorageContextManager().enable()
  readonly #provider: TracerProvider
  constructor(spanProcessors: SpanProcessor[] = []) {
    this.#provider = new TracerProvider({spanProcessors,
      // Without an exporter only context is consumed; the SDK still owns its IDs.
      ...spanProcessors.length ? {} : {sampler: new AlwaysOffSampler()}, spanLimits: {
      attributeCountLimit: 64, attributeValueLengthLimit: 8192, eventCountLimit: 0, linkCountLimit: 128,
    }})
  }
  current(): LogFields {
    return (this.#context.active().getValue(diagnosticContext) as LogFields | undefined) ?? {}
  }
  start(scope: string, name: string, startedAt: string, fields: LogFields): LogSpan {
    const parent = this.#context.active(), parentSpanId = trace.getSpanContext(parent)?.spanId
    const startTime = millisToHrTime(Date.parse(startedAt))
    const span = this.#provider.getTracer(scope).startSpan(name, {startTime, attributes: spanAttributes(fields)}, parent)
    const {traceId, spanId} = span.spanContext()
    const bound = logFields({...fields, traceId, spanId, parentSpanId})
    const context = trace.setSpan(parent, span).setValue(diagnosticContext, bound)
    return {
      fields: {traceId, spanId, parentSpanId},
      run: work => this.#context.with(context, work),
      end: (durationMs, fields) => {
        if (!span.isRecording()) return
        span.setAttributes(spanAttributes(fields))
        if (logFailed(fields.outcome)) span.setStatus({code: SpanStatusCode.ERROR})
        span.end(addHrTimes(startTime, millisToHrTime(durationMs)))
      },
    }
  }
  async close(): Promise<void> {
    this.#context.disable()
    await this.#provider.shutdown()
  }
}

// Reuse storage's OS-released SQLite writer exclusion. The empty lock has no
// diagnostic records; it survives replacement of a rotated log inode. An extra
// backend cannot rotate the live owner's file, even before History admits it.
export class LogFile {
  readonly #path: string
  readonly #bytes: number
  readonly #generations: number
  #file: FileHandle | undefined
  #guard: DatabaseSync | undefined
  #size = 0

  constructor(path: string, options: Readonly<{bytes?: number; generations?: number}> = {}) {
    this.#path = path
    this.#bytes = options.bytes ?? 8 * 1024 * 1024
    this.#generations = options.generations ?? 3
    if (!path || !Number.isSafeInteger(this.#bytes) || this.#bytes < 256
      || !Number.isSafeInteger(this.#generations) || this.#generations < 1 || this.#generations > 16) throw new Error('Invalid log retention')
  }

  async write(line: string): Promise<void> {
    const bytes = Buffer.byteLength(line)
    if (bytes > this.#bytes) throw new Error('Log record exceeds file capacity')
    if (!this.#file) {
      await mkdir(dirname(this.#path), {recursive: true, mode: 0o700})
      if (!this.#guard) {
        // Closing a raw fd for an existing inode releases this process's
        // SQLite locks. Only its exclusive creator may open and close it.
        try {closeSync(openSync(this.#path + '.lock', 'wx', 0o600))}
        catch (error) {if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error}
        const guard = openDatabase(this.#path + '.lock', {allowExtension: false})
        try {guard.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE'); guard.prepare('SELECT name FROM sqlite_schema').all()}
        catch (error) {guard.close(); throw error}
        this.#guard = guard
      }
      this.#file = await open(this.#path, 'a+', 0o600)
      this.#size = (await this.#file.stat()).size
      if (this.#size) {
        const last = Buffer.alloc(1)
        await this.#file.read(last, 0, 1, this.#size - 1)
        // Preserve a crash tail as invalid evidence, but do not attach the next
        // process's first complete record to that unfinished line.
        if (last[0] !== 10) {await this.#file.writeFile('\n'); this.#size++}
      }
    }
    if (this.#size + bytes > this.#bytes) {
      await this.#closeFile()
      await rm(`${this.#path}.${this.#generations}`, {force: true})
      for (let index = this.#generations - 1; index >= 0; index--) {
        try {await rename(index === 0 ? this.#path : `${this.#path}.${index}`, `${this.#path}.${index + 1}`)}
        catch (error) {if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') throw error}
      }
      this.#file = await open(this.#path, 'a', 0o600)
      this.#size = 0
    }
    // Account for a partial failed append before deciding the next rotation.
    try {await this.#file.writeFile(line); this.#size += bytes}
    catch (error) {await this.#closeFile(); throw error}
  }

  async #closeFile(): Promise<void> {const file = this.#file; this.#file = undefined; await file?.close()}
  async close(): Promise<void> {
    try {await this.#closeFile()}
    finally {this.#guard?.close(); this.#guard = undefined}
  }
}

export function stderr(line: string): Promise<void> {
  const bytes = Buffer.from(line)
  return new Promise((resolve, reject) => {
    const next = (offset: number): void => {
      write(2, bytes, offset, bytes.length - offset, null, (error, written) => {
        if (error) reject(error)
        else if (!written) reject(new Error('Diagnostic output made no progress'))
        else if (offset + written < bytes.length) next(offset + written)
        else resolve()
      })
    }
    next(0)
  })
}

// Files and stderr have independent queues: a blocked collector cannot stop
// the local diagnostic file, and a full disk cannot stop collector output.
// Trace is a diagnostic mode that writes far more records; it keeps sixteen
// generations so that a long diagnosed run keeps its beginning.
export const logRetention = (level?: string) => /(?:^|[\s,=])trace\b/.test(level ?? '') ? {generations: 16} : {}

const reportFlags = {reportOnFatalError: '--report-on-fatalerror', compact: '--report-compact',
  excludeEnv: '--report-exclude-env', excludeNetwork: '--report-exclude-network'}

// Native reports are private files, not payloads in the structured log stream.
// Node includes the original PID and runtime versions. Never follow a link in
// a diagnostic directory when collecting evidence or applying retention.
export function nodeReportFiles(directory: string): {file: string; time: number}[] {
  return readdirSync(directory).filter(name => /^report\.[\d.]+\.json$/.test(name)).flatMap(name => {
    try {const file = join(directory, name), info = lstatSync(file); return info.isFile() ? [{file, time: info.mtimeMs}] : []}
    catch (error) {if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; return []}
  }).sort((a, b) => b.time - a.time)
}

export function prepareNodeReports(directory: string, log = Logger.silent()): string[] {
  try {
    mkdirSync(directory, {recursive: true, mode: 0o700})
    const reports = nodeReportFiles(directory)
    // Reserve one of eight entries for this process's report. A concurrent dying
    // peer gets a minute to finish its file before a later start may prune it.
    for (const report of reports.slice(7)) if (report.time < Date.now() - 60000) {
      try {unlinkSync(report.file)} catch (error) {if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error}
    }
    return [...Object.values(reportFlags), '--report-directory=' + directory]
  } catch (error) {
    log.scope('process').emit('warn', 'process.reporting-failed', logError(error))
    return []
  }
}

export class NodeLogging implements LogSink {
  readonly log: Logger
  readonly #context: LogFields
  readonly #terminal: LogQueue
  readonly #disk: LogQueue | undefined
  readonly #tracing = new NodeTracing()
  readonly #delay = monitorEventLoopDelay({resolution: 20})
  readonly #gc: PerformanceObserver | undefined
  readonly #timer: ReturnType<typeof setInterval>
  #cpu = process.cpuUsage()
  #sampled = performance.now()
  #closing: Promise<boolean> | undefined
  readonly #uncaught = (error: Error) => {
    const fields = logError(error)
    this.log.scope('process').emit('fatal', 'process.uncaught', fields)
    if (process.report?.reportOnFatalError) try {
      // Never pass authored messages or an arbitrary Error's properties to Node.
      const cause = new Error('Uncaught exception')
      cause.stack = String(fields['exception.stacktrace'] ?? fields.errorType ?? 'Error')
      process.report.writeReport(cause)
    } catch {try {writeSync(2, 'Node diagnostic report could not be written\n')} catch { /* The parent still observes termination. */ }}
  }

  constructor(options: Readonly<{service: string; level?: string; file?: string; reports?: string; artifactId?: string; write?: (line: string) => Promise<void>}>) {
    const level = options.level ?? (process.env.BERRY_LOG || 'info')
    this.#context = logFields({artifactId: options.artifactId})
    this.#terminal = new LogQueue(options.write ?? stderr)
    const file = options.file ? new LogFile(options.file, logRetention(level)) : undefined
    this.#disk = file ? new LogQueue(line => file.write(line), {close: () => file.close()}) : undefined
    this.log = new Logger({sink: this, timestamp: () => new Date().toISOString(), monotonic: () => performance.now(), level,
      tracing: this.#tracing}).with({
      service: options.service, runId: randomUUID(), processId: process.pid})
    const reports = options.reports ?? (options.file ? join(dirname(options.file), 'reports') : undefined)
    // An external process owner (including the test runner) may already have
    // configured reports before imports. Do not redirect that owner's evidence.
    if (process.report) {
      const destination = !process.report.reportOnFatalError && reports && prepareNodeReports(reports, this.log).length
        ? {directory: reports, filename: ''} : undefined
      if (process.report.reportOnFatalError || destination)
        Object.assign(process.report, Object.fromEntries(Object.keys(reportFlags).map(key => [key, true])), destination)
    }
    this.#delay.enable()
    const processLog = this.log.scope('process')
    if (processLog.enabled('trace')) {
      const phases = new Map([
        [constants.NODE_PERFORMANCE_GC_MAJOR, 'major'], [constants.NODE_PERFORMANCE_GC_MINOR, 'minor'],
        [constants.NODE_PERFORMANCE_GC_MINOR_MARK_SWEEP, 'minor-mark-sweep'],
        [constants.NODE_PERFORMANCE_GC_INCREMENTAL, 'incremental'], [constants.NODE_PERFORMANCE_GC_WEAKCB, 'weakcb'],
      ])
      this.#gc = new PerformanceObserver(list => {
        for (const entry of list.getEntries()) processLog.emit('trace', 'process.gc', {
          phase: phases.get((entry as PerformanceNodeEntry).detail.kind) ?? 'unknown', durationMs: entry.duration,
          // Delivery can lag collection. The log timestamp is not its end time.
          delayMs: Math.max(0, performance.now() - entry.startTime - entry.duration),
        })
      })
      this.#gc.observe({entryTypes: ['gc']})
    }
    process.on('uncaughtExceptionMonitor', this.#uncaught)
    this.#timer = setInterval(() => this.sample(), 30_000)
    this.#timer.unref()
    this.log.scope('process').emit('info', 'process.started')
  }

  write(record: LogRecord): void {
    const accepted = {...record, attributes: {...record.attributes, ...this.#context}}
    if (record.severityText === 'fatal') {
      // The event loop need not turn again after uncaughtExceptionMonitor.
      // The parent owns stderr retention even if the local log is unwritable.
      try {writeSync(2, JSON.stringify(accepted) + '\n')} catch { /* Termination remains visible to the parent. */ }
      return
    }
    this.#terminal.write(accepted); this.#disk?.write(accepted)
  }

  sample(): void {
    const current = performance.now(), cpu = process.cpuUsage(), memory = process.memoryUsage()
    this.log.scope('process').emit('info', 'process.sample', {durationMs: current - this.#sampled,
      uptimeMs: process.uptime() * 1000, rssBytes: memory.rss, heapBytes: memory.heapUsed,
      cpuUserMs: (cpu.user - this.#cpu.user) / 1000, cpuSystemMs: (cpu.system - this.#cpu.system) / 1000,
      ...(this.#delay.count ? {eventLoopDelayMs: this.#delay.percentile(99) / 1e6} : {})})
    this.#cpu = cpu; this.#sampled = current; this.#delay.reset()
    this.#terminal.sample(this.log, 'output')
    this.#disk?.sample(this.log, 'file')
    this.log.summarize()
  }

  close(): Promise<boolean> {
    this.#closing ??= (async () => {
      clearInterval(this.#timer); this.#delay.disable(); this.#gc?.disconnect()
      process.removeListener('uncaughtExceptionMonitor', this.#uncaught)
      this.sample()
      this.log.scope('process').emit('info', 'process.stopped', {exitCode: Number(process.exitCode ?? 0), uptimeMs: process.uptime() * 1000})
      await this.#tracing.close().catch(error => this.log.scope('logging').emit('warn', 'logging.tracing-failed', logError(error)))
      const [terminal, disk] = await Promise.all([this.#terminal.close(), this.#disk?.close() ?? true])
      return terminal && disk
    })()
    return this.#closing
  }
}
