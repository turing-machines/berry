import {Worker} from 'node:worker_threads'
import {fork, type ChildProcess} from 'node:child_process'
import type {Request, Reply, Operation, Open} from './protocol.ts'
import {journalLayout} from './layout.ts'
import type {StoreEndpoint} from './transport.ts'

type Waiting = {
  request: Request
  resolve(reply: Reply): void
  reject(error: Error): void
  timer: ReturnType<typeof setTimeout> | undefined
}
export type StoreOptions = Readonly<{readOnly?: boolean; erasing?: boolean; checkpointOnly?: boolean}>
export type StoreConnection = Readonly<{
  request(operation: Operation): Promise<Reply>
  close(): Promise<void>
  endpoint?(): Promise<StoreEndpoint>
}>
export type StorePool = Pick<FileStorePool, 'open'>

// A physical worker is a failure domain, not a machine. Only one operation is
// posted at a time; ready machines rotate after each acknowledged operation.
class StorageWorker {
  readonly #worker: Worker | ChildProcess
  readonly #queues = new Map<number, Waiting[]>()
  readonly stopped: Promise<void>
  readonly #exited = Promise.withResolvers<void>()
  #active: Waiting[] | undefined
  readonly #capacity: number
  #failure: Error | undefined
  #sequence = 0
  #pending = 0
  #terminating: Promise<void> | undefined
  #closing: Promise<void> | undefined
  #closed = false

  constructor(capacity: number, isolated: boolean) {
    this.#capacity = capacity
    this.#worker = isolated ? fork(new URL('./worker.ts', import.meta.url), [String(capacity)], {
      // Journal frames contain JSON and encoded record strings only. V8's
      // advanced serializer retains large native buffers in the coordinator.
      serialization: 'json', stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
      execArgv: process.execArgv.flatMap((arg, index, args) =>
        arg === '--import' || arg === '--require' || arg === '--max-old-space-size' ? [arg, args[index + 1]!]
        : arg.startsWith('--import=') || arg.startsWith('--require=') || arg.startsWith('--max-old-space-size=') ? [arg] : []),
    }) : new Worker(new URL('./worker.ts', import.meta.url))
    this.stopped = this.#exited.promise
    this.#worker.on('message', (input: Reply) => {
      // JSON represents absent array elements as null; a stored JSON null is
      // the string "null". Restore the original missing-block distinction.
      const reply = isolated && input.values ? {...input, values: input.values.map(value => value === null ? undefined : value)} : input
      const active = this.#active?.[0]
      if (!active || reply.id !== active.request.id || reply.store !== active.request.store) {
        this.#fail(new Error('Unexpected storage acknowledgement'))
        return
      }
      this.#active!.shift()
      if (!this.#active!.length) this.#active = undefined
      this.#pending--
      clearTimeout(active.timer)
      if (reply.error !== undefined) active.reject(new Error(reply.error))
      else active.resolve(reply)
      this.#dispatch()
    })
    this.#worker.on('error', error => this.#fail(error))
    this.#worker.on(this.#worker instanceof Worker ? 'exit' : 'close', code => {
      this.#closed = true
      if (!this.#closing || this.#pending) this.#fail(new Error('Storage worker exited before acknowledgement (' + code + ')'))
      this.#exited.resolve()
    })
  }

  async statistics() {
    if (this.#failure || this.#closing || this.#worker instanceof Worker && this.#worker.threadId < 0
      || !(this.#worker instanceof Worker) && this.#worker.exitCode !== null) return undefined
    try {
      if (!(this.#worker instanceof Worker)) {
        const {statistics} = await this.request(0, {operation: 'statistics'})
        return statistics && {...statistics, pending: this.#pending, dispatched: this.#active?.length ?? 0,
          queued: this.#pending - (this.#active?.length ?? 0)}
      }
      const [heap, cpu] = await Promise.all([this.#worker.getHeapStatistics(), this.#worker.cpuUsage()])
      return {threadId: this.#worker.threadId, processId: process.pid, heap, cpu, loop: this.#worker.performance.eventLoopUtilization(), pending: this.#pending,
        dispatched: this.#active?.length ?? 0, queued: this.#pending - (this.#active?.length ?? 0)}
    } catch (error) {
      if (!this.#failure && !this.#closing && (error as NodeJS.ErrnoException).code !== 'ERR_WORKER_NOT_RUNNING') throw error
      return undefined
    }
  }

  request(store: number, operation: Operation | Open | Readonly<{operation: 'shutdown' | 'statistics'}>): Promise<Reply> {
    if (this.#failure) return Promise.reject(this.#failure)
    if (this.#pending >= this.#capacity && operation.operation !== 'close' && operation.operation !== 'shutdown')
      return Promise.reject(new Error('Storage request capacity exceeded'))
    const request = {...operation, store, id: ++this.#sequence} as Request
    this.#pending++
    const result = new Promise<Reply>((resolve, reject) => {
      const waiting: Waiting = {request, resolve, reject, timer: undefined}
      const queue = this.#queues.get(store)
      if (queue) queue.push(waiting)
      else this.#queues.set(store, [waiting])
    })
    this.#dispatch()
    return result
  }

  #dispatch(): void {
    if (this.#active || this.#failure) return
    const take = () => {
      const entry = this.#queues.entries().next().value
      if (!entry) return
      const [store, queue] = entry, waiting = queue.shift()!
      this.#queues.delete(store)
      if (queue.length) this.#queues.set(store, queue)
      return waiting
    }
    const first = take()
    if (!first) return
    const batch = [first]
    // Amortize the worker crossing for ready operations of the same kind,
    // including cold opens and reads. Never wait to fill a batch or cross an
    // operation boundary: per-store order and fair rotation remain unchanged.
    if (first.request.operation !== 'shutdown') while (batch.length < 64) {
      const next = this.#queues.values().next().value?.[0]
      if (!next || next.request.operation !== first.request.operation) break
      batch.push(take()!)
    }
    this.#active = batch
    // A bounded queue is not an unacknowledged disk effect. Start the physical
    // acknowledgement deadline only when these operations leave this owner;
    // a slow predecessor must not poison every store while its peers wait.
    for (const waiting of batch) waiting.timer = setTimeout(() =>
      this.#fail(new Error('Storage acknowledgement deadline exceeded; reopen to reconcile')), 30_000)
    try {
      const message = batch.length === 1 ? first.request : {operation: 'batch', requests: batch.map(item => item.request)}
      if (this.#worker instanceof Worker) this.#worker.postMessage(message)
      else this.#worker.send(message, error => {if (error) this.#fail(error)})
    }
    catch (error) {this.#fail(error instanceof Error ? error : new Error('Storage dispatch failed'))}
  }

  #fail(error: Error): void {
    if (this.#failure) return
    this.#failure = error
    const pending = [...(this.#active ?? []), ...[...this.#queues.values()].flat()]
    this.#active = undefined
    this.#queues.clear()
    this.#pending = 0
    for (const waiting of pending) {clearTimeout(waiting.timer); waiting.reject(error)}
    if (!this.#closed) this.#terminating ??= this.#worker instanceof Worker ? this.#worker.terminate().then(() => this.stopped)
      : (this.#worker.kill(), this.stopped)
    void this.#terminating?.catch(() => {})
  }

  close(): Promise<void> {
    return this.#closing ??= (async () => {
      try {
        await this.request(0, {operation: 'shutdown'})
        // Let the worker unwind its SQLite/native stack after acknowledgement.
        // Only inherited handles that outlive this bound require termination.
        let timer: ReturnType<typeof setTimeout> | undefined
        try {await Promise.race([this.stopped, new Promise<void>(resolve => {timer = setTimeout(resolve, 1000)})])}
        finally {clearTimeout(timer)}
        if (!this.#closed) this.#terminating ??= this.#worker instanceof Worker ? this.#worker.terminate().then(() => this.stopped)
          : (this.#worker.kill('SIGKILL'), this.stopped)
        await this.stopped
      }
      catch (error) {
        this.#fail(error instanceof Error ? error : new Error('Storage shutdown failed'))
        await this.stopped
        throw error
      }
    })()
  }

  async release(store: number, opened: boolean): Promise<void> {
    if (this.#failure) {await this.stopped; return}
    if (!opened) return
    try {await this.request(store, {operation: 'close'})}
    catch (error) {
      // A missing close acknowledgement cannot release one connection while
      // leaving its worker alive. Termination also invalidates its other uses.
      this.#fail(error instanceof Error ? error : new Error('Storage release failed'))
      await this.stopped
    }
  }
}

type Lane = {worker: StorageWorker | undefined; stores: Set<StoreConnection>; retiring?: Promise<void>}

// The host owns physical workers. Shared layout keeps machine records separate
// inside stable physical shards; private deployment uses one file per store.
// Lost acknowledgements poison that worker's uses without replay.
export class FileStorePool {
  readonly #lanes: Lane[]
  readonly #shared: ReturnType<typeof journalLayout> | undefined
  readonly #capacity: number
  readonly #isolated: boolean
  #sequence = 0
  #closing: Promise<void> | undefined

  constructor(workers = 1, root?: string, capacity = 256, isolated = false) {
    if (!Number.isSafeInteger(workers) || workers < 1) throw new Error('Storage pool requires a positive worker count')
    if (!Number.isSafeInteger(capacity) || capacity < 1) throw new Error('Storage pool requires a positive request capacity')
    this.#lanes = Array.from({length: workers}, () => ({worker: undefined, stores: new Set()}))
    this.#shared = root === undefined ? undefined : journalLayout(root, workers)
    this.#capacity = capacity
    this.#isolated = isolated
  }

  async statistics() {
    return Promise.all(this.#lanes.map(async lane => ({stores: lane.stores.size, worker: await lane.worker?.statistics()})))
  }

  open(path: string, options: StoreOptions = {}): StoreConnection {
    if (this.#closing) throw new Error('Storage pool is closing')
    if (!path || path === ':memory:') throw new Error('FileStore requires a persistent file path')
    const shared = this.#shared?.(path)
    const lane = shared ? this.#lanes[shared.shard % this.#lanes.length]!
      : this.#lanes.reduce((a, b) => a.stores.size <= b.stores.size ? a : b)
    let worker: StorageWorker | undefined
    const id = ++this.#sequence
    let opened = false, closing: Promise<void> | undefined
    const pending = new Set<Promise<Reply>>()
    const acquire = () => {
      worker = lane.worker ??= new StorageWorker(this.#capacity, this.#isolated)
      const original = worker
      void worker.stopped.then(() => {if (lane.worker === original) lane.worker = undefined})
      return worker.request(id, {operation: 'open', path, readOnly: options.readOnly === true,
      erasing: options.erasing === true, checkpointOnly: options.checkpointOnly === true,
      ...(shared ? {shared: {path: shared.path, namespace: shared.namespace}} : {})})
    }
    const ready = (lane.retiring ? lane.retiring.then(acquire) : acquire()).then(reply => {opened = true; return reply})
    void ready.catch(() => {})
    const connection: StoreConnection = Object.freeze({
      request(operation: Operation) {
        if (closing) return Promise.reject(new Error('Store is closing'))
        if (pending.size >= 256) return Promise.reject(new Error('Storage request capacity exceeded'))
        const result = ready.then(() => worker!.request(id, operation))
        pending.add(result)
        void result.finally(() => pending.delete(result)).catch(() => {})
        return result
      },
      close: () => closing ??= (async () => {
        // Calls accepted before close retain their original order and result.
        // No close command can overtake a call awaiting the open receipt.
        await Promise.allSettled([...pending, ready])
        try {await worker?.release(id, opened)}
        finally {lane.stores.delete(connection)}
      })(),
      ...(this.#isolated ? {endpoint: async () => {
        const endpoint = (await ready).endpoint
        if (!endpoint) throw new Error('Isolated journal did not provide its endpoint')
        return endpoint
      }} : {}),
    })
    lane.stores.add(connection)
    return connection
  }

  retireIdle(): Promise<void> {
    return Promise.all(this.#lanes.map(async lane => {
      if (lane.stores.size || !lane.worker) return
      const worker = lane.worker
      lane.worker = undefined
      const retiring = worker.close()
      lane.retiring = retiring
      try {await retiring}
      finally {if (lane.retiring === retiring) delete lane.retiring}
    })).then(() => {})
  }

  close(): Promise<void> {
    return this.#closing ??= (async () => {
      const results = await Promise.allSettled(this.#lanes.flatMap(lane => [...lane.stores].map(store => store.close())))
      const workers = await Promise.allSettled(this.#lanes.flatMap(lane => [
        ...(lane.worker ? [lane.worker.close()] : []), ...(lane.retiring ? [lane.retiring] : []),
      ]))
      const failures = [...results, ...workers].flatMap(result => result.status === 'rejected' ? [result.reason] : [])
      if (failures.length) throw new AggregateError(failures, 'Storage pool cleanup is unconfirmed')
    })()
  }
}
