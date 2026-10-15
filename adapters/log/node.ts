import {open, mkdir, rename, rm, type FileHandle} from 'node:fs/promises'
import {write} from 'node:fs'
import {dirname} from 'node:path'
import {randomUUID} from 'node:crypto'
import {monitorEventLoopDelay} from 'node:perf_hooks'
import {DatabaseSync} from 'node:sqlite'
import {Logger, logError, type LogRecord, type LogSink} from '../../utils/log.ts'
import {LogQueue} from './queue.ts'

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
        await (await open(this.#path + '.lock', 'a', 0o600)).close()
        const guard = new DatabaseSync(this.#path + '.lock', {allowExtension: false})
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

function stderr(line: string): Promise<void> {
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

export class NodeLogging implements LogSink {
  readonly log: Logger
  readonly #terminal: LogQueue
  readonly #file: LogFile | undefined
  readonly #disk: LogQueue | undefined
  readonly #delay = monitorEventLoopDelay({resolution: 20})
  readonly #timer: ReturnType<typeof setInterval>
  #cpu = process.cpuUsage()
  #sampled = performance.now()
  #closing: Promise<boolean> | undefined
  readonly #uncaught = (error: Error) => this.log.scope('process').emit('fatal', 'process.uncaught', logError(error))

  constructor(options: Readonly<{service: string; level?: string; file?: string; artifactId?: string}>) {
    this.#terminal = new LogQueue(stderr)
    this.#file = options.file ? new LogFile(options.file, logRetention(options.level)) : undefined
    this.#disk = this.#file ? new LogQueue(line => this.#file!.write(line)) : undefined
    this.log = new Logger({sink: this, timestamp: () => new Date().toISOString(), monotonic: () => performance.now(),
      ...(options.level === undefined ? {} : {level: options.level})}).with({
      service: options.service, runId: randomUUID(), processId: process.pid, artifactId: options.artifactId})
    this.#delay.enable()
    process.on('uncaughtExceptionMonitor', this.#uncaught)
    this.#timer = setInterval(() => this.sample(), 30_000)
    this.#timer.unref()
    this.log.scope('process').emit('info', 'process.started')
  }

  write(record: LogRecord): void {this.#terminal.write(record); this.#disk?.write(record)}

  sample(): void {
    const current = performance.now(), cpu = process.cpuUsage(), memory = process.memoryUsage()
    this.log.scope('process').emit('info', 'process.sample', {durationMs: current - this.#sampled,
      uptimeMs: process.uptime() * 1000, rssBytes: memory.rss, heapBytes: memory.heapUsed,
      cpuUserMs: (cpu.user - this.#cpu.user) / 1000, cpuSystemMs: (cpu.system - this.#cpu.system) / 1000,
      ...(this.#delay.count ? {eventLoopDelayMs: this.#delay.percentile(99) / 1e6} : {})})
    this.#cpu = cpu; this.#sampled = current; this.#delay.reset()
    for (const [operation, queue] of [['stderr', this.#terminal], ['file', this.#disk]] as const) if (queue) {
      const stats = queue.statistics
      this.log.scope('logging').emit(stats.dropped || stats.failures ? 'warn' : 'info', 'logging.output', {operation, ...stats})
    }
    this.log.scope('logging').emit('info', 'logging.producer', this.log.statistics)
    for (const measurement of this.log.measurements) this.log.scope('logging').emit('info', 'operation.summary', measurement)
  }

  close(): Promise<boolean> {
    this.#closing ??= (async () => {
      clearInterval(this.#timer); this.#delay.disable()
      process.removeListener('uncaughtExceptionMonitor', this.#uncaught)
      this.sample()
      this.log.scope('process').emit('info', 'process.stopped', {exitCode: Number(process.exitCode ?? 0), uptimeMs: process.uptime() * 1000})
      const [terminal, disk] = await Promise.all([this.#terminal.close(), this.#disk?.close() ?? true])
      if (disk) await this.#file?.close().catch(() => {})
      return terminal && disk
    })()
    return this.#closing
  }
}
