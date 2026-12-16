import {randomUUID} from 'node:crypto'
import {createReadStream} from 'node:fs'
import {stat} from 'node:fs/promises'
import {Logger, type LogRecord} from '../utils/log.ts'
import {LogFile, nodeReportFiles} from '../adapters/log/node.ts'
import {basename} from 'node:path'
import {LogQueue} from '../adapters/log/queue.ts'
import type {Evidence} from './evidence.ts'

// Test and evaluation owners inject this logger explicitly. Library defaults
// remain silent, and structured diagnostics never compete with TAP/IPC stdout.
export class Diagnostics {
  readonly log: Logger
  readonly #queue: LogQueue
  readonly #timer: ReturnType<typeof setInterval>
  #closing: Promise<boolean> | undefined
  constructor(path: string, level = 'debug', service = 'evaluation', observe?: (record: LogRecord) => void) {
    const file = new LogFile(path, {bytes: 2 * 1024 * 1024})
    this.#queue = new LogQueue(line => file.write(line), {close: () => file.close()})
    const sink = observe ? {write: (record: LogRecord) => {this.#queue.write(record); observe(record)}} : this.#queue
    this.log = new Logger({sink, level, timestamp: () => new Date().toISOString(), monotonic: () => performance.now()})
      .with({service, runId: randomUUID(), processId: process.pid})
    this.log.scope('process').emit('info', 'process.started')
    this.#timer = setInterval(() => this.sample(), 30000)
    this.#timer.unref()
  }
  sample() {
    this.#queue.sample(this.log, 'file')
    this.log.summarize()
  }
  close(): Promise<boolean> {
    return this.#closing ??= (async () => {
      clearInterval(this.#timer)
      this.sample()
      this.log.scope('process').emit('info', 'process.stopped', {exitCode: Number(process.exitCode ?? 0)})
      const flushed = await this.#queue.close()
      const {dropped, failures} = this.#queue.statistics
      return flushed && !dropped && !failures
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

export async function collectNodeReports(evidence: Pick<Evidence, 'save'>, directory: string, name: string) {
  let reports: ReturnType<typeof nodeReportFiles>
  try {reports = nodeReportFiles(directory)}
  catch (error) {if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error}
  for (const {file} of reports) await evidence.save(name + '/' + basename(file), createReadStream(file), 'application/json')
}
