import {Worker} from 'node:worker_threads'
import type {Request, Reply, Operation} from './worker.ts'

type Waiting = {
  request: Request
  resolve(reply: Reply): void
  reject(error: Error): void
  timer: ReturnType<typeof setTimeout>
}
export type StoreOptions = Readonly<{readOnly?: boolean; erasing?: boolean}>
export type StoreConnection = Readonly<{
  request(operation: Operation): Promise<Reply>
  close(): Promise<void>
}>

// A physical worker is a failure domain, not a machine. Only one operation is
// posted at a time; ready machines rotate after each acknowledged operation.
class StorageWorker {
  readonly #worker = new Worker(new URL('./worker.ts', import.meta.url))
  readonly #queues = new Map<number, Waiting[]>()
  readonly stopped: Promise<void>
  readonly #exited = Promise.withResolvers<void>()
  #active: Waiting | undefined
  #failure: Error | undefined
  #sequence = 0
  #pending = 0
  #terminating: Promise<void> | undefined

  constructor() {
    this.stopped = this.#exited.promise
    this.#worker.on('message', (reply: Reply) => {
      const active = this.#active
      if (!active || reply.id !== active.request.id || reply.store !== active.request.store) {
        this.#fail(new Error('Unexpected storage acknowledgement'))
        return
      }
      this.#active = undefined
      this.#pending--
      clearTimeout(active.timer)
      if (reply.error !== undefined) active.reject(new Error(reply.error))
      else active.resolve(reply)
      this.#dispatch()
    })
    this.#worker.on('error', error => this.#fail(error))
    this.#worker.on('exit', code => {
      this.#fail(new Error('Storage worker exited before acknowledgement (' + code + ')'))
      this.#exited.resolve()
    })
  }

  async statistics() {
    if (this.#worker.threadId < 0) return undefined
    const [heap, cpu] = await Promise.all([this.#worker.getHeapStatistics(), this.#worker.cpuUsage()])
    return {threadId: this.#worker.threadId, heap, cpu, loop: this.#worker.performance.eventLoopUtilization(), pending: this.#pending}
  }

  request(store: number, operation: Operation | Readonly<{operation: 'open'; path: string} & StoreOptions>): Promise<Reply> {
    if (this.#failure) return Promise.reject(this.#failure)
    if (this.#pending >= 256 && operation.operation !== 'close') return Promise.reject(new Error('Storage request capacity exceeded'))
    const request = {...operation, store, id: ++this.#sequence} as Request
    this.#pending++
    const result = new Promise<Reply>((resolve, reject) => {
      const waiting: Waiting = {request, resolve, reject,
        timer: setTimeout(() => this.#fail(new Error('Storage acknowledgement deadline exceeded; reopen to reconcile')), 30_000)}
      const queue = this.#queues.get(store)
      if (queue) queue.push(waiting)
      else this.#queues.set(store, [waiting])
    })
    this.#dispatch()
    return result
  }

  #dispatch(): void {
    if (this.#active || this.#failure) return
    const entry = this.#queues.entries().next().value
    if (!entry) return
    const [store, queue] = entry, waiting = queue.shift()!
    this.#queues.delete(store)
    if (queue.length) this.#queues.set(store, queue)
    this.#active = waiting
    try {this.#worker.postMessage(waiting.request)}
    catch (error) {this.#fail(error instanceof Error ? error : new Error('Storage dispatch failed'))}
  }

  #fail(error: Error): void {
    if (this.#failure) return
    this.#failure = error
    const pending = [...(this.#active ? [this.#active] : []), ...[...this.#queues.values()].flat()]
    this.#active = undefined
    this.#queues.clear()
    this.#pending = 0
    for (const waiting of pending) {clearTimeout(waiting.timer); waiting.reject(error)}
    void this.close().catch(() => {})
  }

  close(): Promise<void> {
    return this.#terminating ??= this.#worker.terminate().then(() => this.stopped)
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

type Lane = {worker: StorageWorker | undefined; stores: Set<StoreConnection>}

// The host owns physical workers; each FileStore borrows one independent
// connection. Lost acknowledgements poison that worker's uses without replay.
export class FileStorePool {
  readonly #lanes: Lane[]
  #sequence = 0
  #closing: Promise<void> | undefined

  constructor(workers = 1) {
    if (!Number.isSafeInteger(workers) || workers < 1) throw new Error('Storage pool requires a positive worker count')
    this.#lanes = Array.from({length: workers}, () => ({worker: undefined, stores: new Set()}))
  }

  async statistics() {
    return Promise.all(this.#lanes.map(async lane => ({stores: lane.stores.size, worker: await lane.worker?.statistics()})))
  }

  open(path: string, options: StoreOptions = {}): StoreConnection {
    if (this.#closing) throw new Error('Storage pool is closing')
    if (!path || path === ':memory:') throw new Error('FileStore requires a persistent file path')
    const lane = this.#lanes.reduce((a, b) => a.stores.size <= b.stores.size ? a : b)
    const worker = lane.worker ??= new StorageWorker(), id = ++this.#sequence
    void worker.stopped.then(() => {if (lane.worker === worker) lane.worker = undefined})
    let opened = false, closing: Promise<void> | undefined
    const pending = new Set<Promise<Reply>>()
    const ready = worker.request(id, {operation: 'open', path, readOnly: options.readOnly === true,
      erasing: options.erasing === true}).then(() => {opened = true})
    void ready.catch(() => {})
    const connection: StoreConnection = Object.freeze({
      request(operation: Operation) {
        if (closing) return Promise.reject(new Error('Store is closing'))
        if (pending.size >= 256) return Promise.reject(new Error('Storage request capacity exceeded'))
        const result = ready.then(() => worker.request(id, operation))
        pending.add(result)
        void result.finally(() => pending.delete(result)).catch(() => {})
        return result
      },
      close: () => closing ??= (async () => {
        // Calls accepted before close retain their original order and result.
        // No close command can overtake a call awaiting the open receipt.
        await Promise.allSettled([...pending, ready])
        try {await worker.release(id, opened)}
        finally {lane.stores.delete(connection)}
      })(),
    })
    lane.stores.add(connection)
    return connection
  }

  close(): Promise<void> {
    return this.#closing ??= (async () => {
      const results = await Promise.allSettled(this.#lanes.flatMap(lane => [...lane.stores].map(store => store.close())))
      const workers = await Promise.allSettled(this.#lanes.flatMap(lane => lane.worker ? [lane.worker.close()] : []))
      const failures = [...results, ...workers].flatMap(result => result.status === 'rejected' ? [result.reason] : [])
      if (failures.length) throw new AggregateError(failures, 'Storage pool cleanup is unconfirmed')
    })()
  }
}
