import type {Logger, LogRecord, LogSink} from '../../utils/log.ts'
import {utf8Length} from '../../utils/utf8.ts'

// One in-flight write plus a finite FIFO. Producers never await a destination.
// The writer owns physical IO; an error loses exactly that record, not work.
export class LogQueue implements LogSink {
  readonly #write: (line: string) => Promise<void>
  readonly #close: (() => Promise<void>) | undefined
  readonly #maximum: number
  readonly #recordBytes: number
  readonly #queue: {line: string; bytes: number}[] = []
  #bytes = 0
  #running: Promise<void> | undefined
  #closing: Promise<boolean> | undefined
  #written = 0
  #dropped = 0
  #failures = 0
  #reportedLoss = 0

  constructor(write: (line: string) => Promise<void>, options: Readonly<{bytes?: number; recordBytes?: number; close?: () => Promise<void>}> = {}) {
    this.#write = write
    this.#close = options.close
    this.#maximum = options.bytes ?? 1024 * 1024
    this.#recordBytes = options.recordBytes ?? 8192
    if (!Number.isSafeInteger(this.#maximum) || !Number.isSafeInteger(this.#recordBytes)
      || this.#recordBytes < 256 || this.#maximum < this.#recordBytes) throw new Error('Invalid logging queue limits')
  }

  write(record: LogRecord): void {
    try {
      const line = JSON.stringify(record) + '\n', bytes = utf8Length(line)
      // Reserve a quarter for warning/error/fatal observations. This is still
      // finite best-effort output: a critical-event flood can exhaust it too.
      const capacity = record.severityNumber >= 13 ? this.#maximum : Math.floor(this.#maximum * 0.75)
      if (this.#closing || bytes > this.#recordBytes || this.#bytes + bytes > capacity) {this.#dropped++; return}
      this.#queue.push({line, bytes}); this.#bytes += bytes
      this.#running ??= this.#drain()
    } catch { this.#dropped++; this.#failures++ }
  }

  async #drain(): Promise<void> {
    // Defer the writer itself, including a synchronously throwing destination.
    await Promise.resolve()
    while (this.#queue.length) {
      const entry = this.#queue[0]!
      try {await this.#write(entry.line); this.#written++}
      catch {this.#failures++; this.#dropped++}
      this.#queue.shift(); this.#bytes -= entry.bytes
    }
    this.#running = undefined
  }

  get statistics() { return {written: this.#written, dropped: this.#dropped, failures: this.#failures, queuedBytes: this.#bytes} }

  sample(log: Logger, operation: string): void {
    const stats = this.statistics, loss = stats.dropped + stats.failures
    if (loss === this.#reportedLoss) return
    this.#reportedLoss = loss
    log.scope('logging').emit('warn', 'logging.output', {operation, ...stats})
  }

  async flush(milliseconds = 2000): Promise<boolean> {
    if (!Number.isFinite(milliseconds) || milliseconds < 0 || milliseconds > 30_000) return false
    const completion = this.#closing ?? this.#running?.then(() => true)
    if (!completion) return true
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([completion, new Promise<boolean>(resolve => {timer = setTimeout(() => resolve(false), milliseconds)})])
    } finally {clearTimeout(timer)}
  }
  close(milliseconds = 2000): Promise<boolean> {
    // The deadline bounds observation, never the owned destination's release.
    this.#closing ??= (async () => {
      await this.#running
      try {await this.#close?.(); return true}
      catch {this.#failures++; return false}
    })()
    return this.flush(milliseconds)
  }
}
