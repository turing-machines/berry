import {randomUUID} from 'node:crypto'
import {createReadStream} from 'node:fs'
import {stat} from 'node:fs/promises'
import {Logger} from '../utils/log.ts'
import {LogFile} from '../adapters/log/node.ts'
import {LogQueue} from '../adapters/log/queue.ts'
import type {Evidence} from './evidence.ts'

// Test and evaluation owners inject this logger explicitly. Library defaults
// remain silent, and structured diagnostics never compete with TAP/IPC stdout.
export class Diagnostics {
  readonly log: Logger
  readonly #file: LogFile
  readonly #queue: LogQueue
  readonly #timer: ReturnType<typeof setInterval>
  #closing: Promise<boolean> | undefined
  constructor(path: string, level = 'debug', service = 'evaluation') {
    this.#file = new LogFile(path, {bytes: 2 * 1024 * 1024})
    this.#queue = new LogQueue(line => this.#file.write(line))
    this.log = new Logger({sink: this.#queue, level, timestamp: () => new Date().toISOString(), monotonic: () => performance.now()})
      .with({service, runId: randomUUID(), processId: process.pid})
    this.log.scope('process').emit('info', 'process.started')
    this.#timer = setInterval(() => this.sample(), 30000)
    this.#timer.unref()
  }
  sample() {
    this.log.scope('logging').emit('info', 'logging.producer', this.log.statistics)
    for (const measurement of this.log.measurements) this.log.scope('logging').emit('info', 'operation.summary', measurement)
    const stats = this.#queue.statistics
    this.log.scope('logging').emit(stats.dropped || stats.failures ? 'warn' : 'info', 'logging.output', {operation: 'file', ...stats})
  }
  close(): Promise<boolean> {
    return this.#closing ??= (async () => {
      clearInterval(this.#timer)
      this.sample()
      this.log.scope('process').emit('info', 'process.stopped', {exitCode: Number(process.exitCode ?? 0)})
      const flushed = await this.#queue.close()
      let closed = true
      if (flushed) try {await this.#file.close()} catch {closed = false}
      const {dropped, failures} = this.#queue.statistics
      return flushed && closed && !dropped && !failures
    })()
  }
}

// Oldest first, including crash tails. Keep the original bytes; Evidence owns
// bounds, credential detection and integrity. Call after closing the writer.
export async function collectLogs(evidence: Pick<Evidence, 'save' | 'gap'>, path: string, name: string, required = true) {
  let count = 0
  // Oldest first: up to sixteen rotated generations, then the current file.
  for (const suffix of [...Array.from({length: 16}, (_, index) => `.${16 - index}`), '']) {
    const file = path + suffix
    const info = await stat(file).catch(error => {if (error.code !== 'ENOENT') throw error})
    if (!info) continue
    count++
    await evidence.save(name + suffix, createReadStream(file), 'application/x-ndjson')
  }
  if (!count && required) await evidence.gap('Missing diagnostic log: ' + name)
}
