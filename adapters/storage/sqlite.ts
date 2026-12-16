import {addAbortListener} from 'node:events'
import {Worker} from 'node:worker_threads'
import {maxBatchEntries} from './acceptance.ts'
import {requireCheckpointedFile, type Inventory} from './sqlite-inspection.ts'
import {modulePreloads} from '../../utils/node-arguments.ts'
import {replyDeadline} from '../process/reply-deadline.ts'
import {Semaphore} from '../../utils/semaphore.ts'
import {logError, type Logger} from '../../utils/log.ts'
import {HistoryExpired} from '../../runtime/history/history-expired.ts'
import {CommitRefused, type StoreLimits} from '../../runtime/history/store.ts'
import {SQLiteClient, type DataRequest, type Request, type Reply, type Result} from './sqlite-client.ts'

export type Options = StoreLimits & Readonly<{timeoutMs: number; pending: number; readOnly?: boolean | 'immutable'}>

export class SQLiteStore extends SQLiteClient {
  readonly #worker: Worker
  readonly #log: Logger | undefined
  readonly #options: Options
  readonly #slots: Semaphore
  readonly #lifetime = new AbortController()
  readonly #pending = new Map<number, {operation: Request['operation']; resolve(value: Result): void; reject(error: Error): void; cancelDeadline(): void}>()
  readonly #ready = Promise.withResolvers<string | null>()
  readonly #path: string
  readonly #exited = Promise.withResolvers<void>()
  #openPhase = 'worker-start'
  #sequence = 0
  #closing: Promise<void> | undefined

  private constructor(path: string, options: Options, log?: Logger) {
    super(options, request => this.submit(request))
    this.#path = path
    this.#log = log?.scope('storage.sqlite')
    this.#options = Object.freeze({...options})
    this.#slots = new Semaphore(options.pending)
    // The synchronous driver runs only on its owned worker. Neither an fsync
    // nor SQLite's bounded writer wait blocks the execution event loop.
    // The npm build emits the JavaScript worker beside this module.
    const entry = import.meta.url.endsWith('.ts') ? new URL('./sqlite-worker.ts', import.meta.url) : new URL('./sqlite-worker.js', import.meta.url)
    this.#worker = new Worker(entry, {execArgv: modulePreloads(process.execArgv), workerData: {path, options: this.#options}})
    this.#worker.once('online', () => {this.#openPhase = 'module-load'})
    this.#worker.on('message', (replies: readonly Reply[]) => {
      this.#log?.emit('trace', 'worker.reply', {count: replies.length})
      for (const reply of replies) this.#receive(reply)
    })
    this.#worker.on('error', error => this.#fail(error instanceof Error ? error : new Error('Storage worker failed')))
    this.#worker.on('exit', code => {
      this.#fail(new Error(`Storage worker exited with code ${code}; unacknowledged commits require receipt lookup`))
      this.#exited.resolve()
    })
  }

  #receive(reply: Reply) {
    if ('phase' in reply) {
      this.#openPhase = reply.phase
      this.#log?.emit('trace', 'worker.open', {phase: reply.phase})
      return
    }
    if ('progress' in reply) {
      const pending = this.#pending.get(reply.id)
      if (pending?.operation !== reply.progress) return
      pending.cancelDeadline()
      pending.cancelDeadline = this.#deadline(reply.id, pending.operation)
      this.#log?.emit('trace', 'worker.progress', {operation: pending.operation, sequence: reply.id})
      return
    }
    if (reply.id === 0) {
      if ('error' in reply) this.#fail(new Error(reply.error))
      else if (reply.result === null || typeof reply.result === 'string') this.#ready.resolve(reply.result)
      else this.#fail(new Error('Invalid SQLite open receipt'))
      return
    }
    const pending = this.#pending.get(reply.id)
    if (!pending) return
    this.#pending.delete(reply.id)
    pending.cancelDeadline()
    if ('error' in reply) pending.reject(reply.refused === 'expired' ? new HistoryExpired(reply.scope) : reply.refused ? new CommitRefused(reply.error) : new Error(reply.error))
    else pending.resolve(reply.result)
  }

  static async open(path: string, options: Options, log?: Logger): Promise<SQLiteStore> {
    if (typeof path !== 'string' || !path || path === ':memory:') throw new Error('Durable storage requires a file')
    if ([options.timeoutMs, options.pending, options.entries, options.valueBytes].some(value => !Number.isSafeInteger(value) || value < 1)
      || (options.readOnly !== undefined && typeof options.readOnly !== 'boolean' && options.readOnly !== 'immutable')
      || options.timeoutMs > 2_147_483_647 || options.entries > maxBatchEntries) throw new Error('Invalid storage limits')
    const started = performance.now()
    const store = new SQLiteStore(path, options, log)
    const cancelDeadline = replyDeadline(options.timeoutMs, () => store.#fail(new Error(
      `Storage open deadline reached during ${store.#openPhase} after ${Math.round(performance.now() - started)} ms (limit ${options.timeoutMs} ms)`)))
    try {
      await store.#ready.promise
      store.#log?.emit('debug', 'worker.opened', {durationMs: performance.now() - started})
      return store
    } catch (error) {
      store.#log?.emit('warn', 'worker.open-failed', {phase: store.#openPhase, durationMs: performance.now() - started,
        maximumMs: options.timeoutMs, ...logError(error)})
      await store.#worker.terminate()
      throw error
    }
    finally {cancelDeadline()}
  }

  // Offline candidate inspection owns an already released volume. Live clients
  // page the authorized session catalog and cannot enumerate this inventory.
  async runtimeId(expected?: string): Promise<string> {
    return await this.#request({operation: 'volumeRuntime', ...(expected !== undefined && {expected})}) as string
  }

  async inventory(runtime: string): Promise<Inventory> {
    return await this.#request({operation: 'inventory', runtime}) as Inventory
  }

  async inspect<T>(runtime: string, signal: AbortSignal, read: (sessions: (after: string, limit: number) => Promise<readonly string[]>) => Promise<T>) {
    const identity = await this.#ready.promise
    if (!identity) throw new Error('Inspection requires released SQLite storage')
    signal.throwIfAborted()
    // The caller still bounds the entire inspection, including a scan that
    // continues to make progress. This worker owns only the released snapshot.
    const abort = addAbortListener(signal, () => {
      this.#fail(signal.reason instanceof Error ? signal.reason : new Error('Storage inspection aborted'))
      void this.#worker.terminate()
    })
    try {
      const inventory = await this.inventory(runtime)
      signal.throwIfAborted()
      const result = await read(async (after, limit) => {
        this.bound(limit)
        return await this.#request({operation: 'sessionIds', runtime, after, limit}) as readonly string[]
      })
      signal.throwIfAborted()
      if (requireCheckpointedFile(this.#path) !== identity) throw new Error('Storage changed during inspection')
      return {...inventory, result}
    } finally {abort[Symbol.dispose]()}
  }

  close(): Promise<void> {
    return this.#closing ??= this.#shutdown()
  }

  async #shutdown() {
    // A fenced inspection has no writes to drain. Sending another request
    // would mask its failure with the connection's generic refusal.
    if (this.#options.readOnly === 'immutable' && this.#lifetime.signal.aborted) return this.#exited.promise
    try {
      // Previously submitted work runs first. Each subsequent receipt covers
      // a bounded extent of the writer's remaining private pages.
      while (await this.#request({operation: 'close'})) {}
      await this.#exited.promise
    } catch (error) {await this.#worker.terminate(); throw error}
  }

  // A borrower can submit only data operations. Volume inspection and close
  // belong to the process that owns the SQLite worker and its pending slots.
  submit(request: DataRequest): Promise<Result>
  submit(request: Request): Promise<Result> {
    const {operation} = request
    if (operation === 'close' || operation === 'sessionIds' || operation === 'inventory')
      return Promise.reject(new CommitRefused('Storage operation requires the volume owner'))
    return this.#request(request)
  }

  async #request(request: Request): Promise<Result> {
    if (request.operation === 'discardFile' && this.#closing) {await this.#closing; return false}
    this.#lifetime.signal.throwIfAborted()
    if (request.operation !== 'close' && this.#closing) throw new CommitRefused('Storage is closed')
    if (this.#options.readOnly && (request.operation === 'commit' || request.operation === 'release')) throw new CommitRefused('Storage is read-only')
    // Wait in arrival order before sending anything. Every preceding flight
    // has a worker deadline. Close joins this same line after earlier writes.
    const log = this.#log, queued = log?.time()
    let release = this.#slots.tryAcquire()
    if (!release) {
      // Prepared commits already own their data. Capture other caller-owned
      // bytes and keys before a queued request yields.
      try {if (request.operation !== 'commit') request = structuredClone(request)}
      catch (error) {throw new CommitRefused('Storage request was not sent', {cause: error})}
      release = await this.#slots.acquire(this.#lifetime.signal)
    }
    const started = log?.time()
    try {
      this.#lifetime.signal.throwIfAborted()
      const result = await this.#send(request)
      log?.emit('trace', 'worker.request', {operation: request.operation, queueMs: started! - queued!,
        durationMs: log.elapsed(started!), ...(request.operation === 'commit' && {rootId: request.commit.journal.id, revision: request.commit.expected ?? undefined})})
      return result
    } catch (error) {
      log?.emit(error instanceof HistoryExpired ? 'trace' : 'warn', 'worker.failed', () => ({operation: request.operation, queueMs: started! - queued!,
        durationMs: log.elapsed(started!), maximumMs: this.#options.timeoutMs,
        outcome: error instanceof CommitRefused || error instanceof HistoryExpired ? 'refused' : 'unknown', ...logError(error)}))
      throw error
    } finally {release()}
  }

  #deadline(id: number, operation: Request['operation']) {
    return replyDeadline(this.#options.timeoutMs, () => {
      // A deadline cannot prove rollback. Fence this connection; a new one
      // can reconcile the original request before any dependent operation.
      this.#log?.emit('warn', 'worker.deadline', {operation, sequence: id, pending: this.#pending.size,
        maximumMs: this.#options.timeoutMs, outcome: 'deadline'})
      this.#fail(new Error(`SQLite worker did not acknowledge ${operation} within ${this.#options.timeoutMs} ms; outstanding writes require receipt lookup`))
      void this.#worker.terminate()
    })
  }

  #send(request: Request): Promise<Result> {
    const id = ++this.#sequence, operation = request.operation
    return new Promise((resolve, reject) => {
      const cancelDeadline = this.#deadline(id, operation)
      this.#pending.set(id, {operation, resolve, reject, cancelDeadline})
      try {this.#worker.postMessage({id, request})}
      catch (error) {
        this.#pending.delete(id)
        cancelDeadline()
        reject(new CommitRefused(error instanceof Error ? error.message : 'Storage request was not sent'))
      }
    })
  }

  #fail(error: Error): void {
    if (this.#lifetime.signal.aborted) return
    this.#lifetime.abort(new CommitRefused('Storage is unavailable', {cause: error}))
    this.#ready.reject(error)
    for (const pending of this.#pending.values()) {
      pending.cancelDeadline()
      pending.reject(error)
    }
    this.#pending.clear()
  }
}
