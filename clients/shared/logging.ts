import {Logger, logError} from '../../utils/log.ts'
import {LogQueue} from '../../adapters/log/queue.ts'

// One document owns its diagnostic output. Transport is supplied by the host;
// it cannot issue machine input, change connection credentials or upload logs.
export class ClientLogging {
  readonly log: Logger
  readonly #queue: LogQueue
  readonly #timer: ReturnType<typeof setInterval>
  #closed = false

  constructor(options: Readonly<{runId: string; write(line: string): Promise<void>; level?: string}>) {
    this.#queue = new LogQueue(options.write, {bytes: 262144})
    this.log = new Logger({sink: this.#queue, timestamp: () => new Date().toISOString(), monotonic: () => performance.now(),
      ...(options.level === undefined ? {} : {level: options.level})}).with({service: 'client', runId: options.runId})
    this.#timer = setInterval(() => this.sample(), 30_000)
    this.log.scope('client').emit('info', 'client.started')
  }

  failure(error: unknown, operation: 'uncaught' | 'unhandled' | 'render'): void {
    this.log.scope('client').emit('error', 'client.failure', {...logError(error), operation, outcome: 'failed'})
  }

  browserFailure(event: {error?: unknown; message: string}): void {
    // Browser layout notifications have no Error object. Keep them observable
    // under their known category instead of reporting an opaque JS exception.
    // Never retain arbitrary event text, URLs or authored content in diagnostics.
    if (event.error == null && ['ResizeObserver loop completed with undelivered notifications.', 'ResizeObserver loop limit exceeded'].includes(event.message)) {
      this.log.scope('client').emit('warn', 'client.layout', {operation: 'resize', outcome: 'deferred', reason: 'resize-observer-loop'})
    } else this.failure(event.error, 'uncaught')
  }

  sample(): void {
    const stats = this.#queue.statistics
    this.log.scope('logging').emit(stats.dropped || stats.failures ? 'warn' : 'info', 'logging.output', {operation: 'client', ...stats})
    this.log.scope('logging').emit('info', 'logging.producer', this.log.statistics)
    for (const measurement of this.log.measurements) this.log.scope('logging').emit('info', 'operation.summary', measurement)
  }

  async close(): Promise<boolean> {
    if (!this.#closed) {
      this.#closed = true
      clearInterval(this.#timer)
      this.sample()
      this.log.scope('client').emit('info', 'client.stopped')
    }
    return this.#queue.close()
  }
}
