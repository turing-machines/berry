import type {LogRecord, LogSink} from '../../utils/log.ts'
import {utf8Length} from '../../utils/utf8.ts'

// One in-flight write plus a finite FIFO. Producers never await a destination.
// The writer owns physical IO; an error loses exactly that record, not work.
export class LogQueue implements LogSink {
  readonly #write: (line: string) => Promise<void>
  readonly #maximum: number
  readonly #recordBytes: number
  readonly #queue: {line: string; bytes: number}[] = []
  #bytes = 0
  #running: Promise<void> | undefined
  #closed = false
  #written = 0
  #dropped = 0
  #failures = 0

  constructor(write: (line: string) => Promise<void>, options: Readonly<{bytes?: number; recordBytes?: number}> = {}) {
    this.#write = write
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
      if (this.#closed || bytes > this.#recordBytes || this.#bytes + bytes > capacity) {this.#dropped++; return}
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

  async flush(milliseconds = 2000): Promise<boolean> {
    if (!Number.isFinite(milliseconds) || milliseconds < 0 || milliseconds > 30_000) return false
    if (!this.#running) return true
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([this.#running.then(() => true), new Promise<boolean>(resolve => {timer = setTimeout(() => resolve(false), milliseconds)})])
    } finally {clearTimeout(timer)}
  }
  close(milliseconds = 2000): Promise<boolean> { this.#closed = true; return this.flush(milliseconds) }
}
