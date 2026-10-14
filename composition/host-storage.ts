import type {StoreConnection, StoreOptions, StorePool} from '../adapters/stores/pool.ts'
import type {Operation, Reply} from '../adapters/stores/protocol.ts'
import {Agent} from 'node:http'
import {requestStore, type StoreEndpoint} from '../adapters/stores/transport.ts'

type StorageCommand = (
  | {operation: 'open'; path: string; options: StoreOptions}
  | {operation: 'close'}
)
export type StorageRequest = Readonly<{kind: 'storage'; request: number; store: number} & StorageCommand>
export type StorageResult = Readonly<{kind: 'storage-result'; request: number; endpoint?: StoreEndpoint; error?: string}>

// A group borrows connections from the node's journal owner. It cannot select
// physical shards or release another group's connections. Process death joins
// accepted disk operations before releasing the original namespace.
export class HostStorage {
  readonly #pool: StorePool
  readonly #allowed: (path: string) => boolean
  readonly #stores = new Map<number, StoreConnection>()
  readonly #pending = new Set<Promise<StorageResult>>()
  #closing: Promise<void> | undefined

  constructor(pool: StorePool, allowed: (path: string) => boolean) {this.#pool = pool; this.#allowed = allowed}

  receive(message: StorageRequest): Promise<StorageResult> {
    const accepted = !this.#closing
    const task = Promise.resolve().then(async (): Promise<StorageResult> => {
      try {
        if (!accepted) throw new Error('Group storage is closing')
        if (message.operation === 'open') {
          if (!this.#allowed(message.path)) throw new Error('Journal does not belong to this group activation')
          if (this.#stores.has(message.store)) throw new Error('Journal connection is already owned')
          const store = this.#pool.open(message.path, message.options)
          this.#stores.set(message.store, store)
          try {
            if (!store.endpoint) throw new Error('Isolated journal endpoint is unavailable')
            return {kind: 'storage-result', request: message.request, endpoint: await store.endpoint()}
          } catch (error) {
            await store.close(); this.#stores.delete(message.store); throw error
          }
        }
        const store = this.#stores.get(message.store)
        if (!store) throw new Error('Journal connection is unavailable')
        await store.close()
        this.#stores.delete(message.store)
        return {kind: 'storage-result', request: message.request}
      } catch (error) {
        return {kind: 'storage-result', request: message.request, error: error instanceof Error ? error.message : 'Journal operation failed'}
      }
    })
    this.#pending.add(task)
    void task.finally(() => this.#pending.delete(task))
    return task
  }

  close(): Promise<void> {
    // Capture first: an operation admitted before process exit still owns its
    // outcome even when its response can no longer reach the dead process.
    const pending = [...this.#pending]
    return this.#closing ??= (async () => {
      await Promise.all(pending)
      const results = await Promise.allSettled([...this.#stores.values()].map(store => store.close()))
      this.#stores.clear()
      const errors = results.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
      if (errors.length) throw new AggregateError(errors, 'Group journal release is unconfirmed')
    })()
  }
}

// The coordinator grants and releases connections. Journal data goes directly
// to the granted owner through the existing storage operations.
export class HostStorageClient implements StorePool {
  readonly #send: (request: StorageRequest) => void
  readonly #pending = new Map<number, ReturnType<typeof Promise.withResolvers<StorageResult>>>()
  readonly #stores = new Set<StoreConnection>()
  readonly #agent = new Agent({keepAlive: true, maxSockets: 16, maxFreeSockets: 16})
  readonly #lifetime = new AbortController()
  readonly #capacity: number
  #data = 0
  #request = 0
  #store = 0
  #failure: Error | undefined
  #closing: Promise<void> | undefined

  constructor(send: (request: StorageRequest) => void, capacity = 256) {this.#send = send; this.#capacity = capacity}

  receive(result: StorageResult): void {
    const pending = this.#pending.get(result.request)
    if (!pending) {this.disconnect(new Error('Unexpected journal acknowledgement')); return}
    this.#pending.delete(result.request)
    if (result.error !== undefined) pending.reject(new Error(result.error))
    else pending.resolve(result)
  }

  disconnect(error = new Error('Journal owner disconnected')): void {
    this.#failure ??= error
    this.#lifetime.abort(this.#failure)
    for (const pending of this.#pending.values()) pending.reject(this.#failure)
    this.#pending.clear()
  }

  #call(store: number, operation: StorageCommand): Promise<StorageResult> {
    if (this.#failure) return Promise.reject(this.#failure)
    const request = ++this.#request, result = Promise.withResolvers<StorageResult>()
    this.#pending.set(request, result)
    try {this.#send({kind: 'storage', request, store, ...operation} as StorageRequest)}
    catch (error) {this.disconnect(error instanceof Error ? error : new Error('Journal transport failed'))}
    return result.promise
  }

  open(path: string, options: StoreOptions = {}): StoreConnection {
    if (this.#closing) throw new Error('Group storage is closing')
    const id = ++this.#store, pending = new Set<Promise<Reply>>()
    const ready = this.#call(id, {operation: 'open', path, options})
    void ready.catch(() => {})
    let closing: Promise<void> | undefined
    let failure: unknown
    let tail = Promise.resolve()
    const store: StoreConnection = Object.freeze({
      request: (value: Operation) => {
        if (closing) return Promise.reject(new Error('Store is closing'))
        if (pending.size >= 256 || this.#data >= this.#capacity) return Promise.reject(new Error('Storage request capacity exceeded'))
        if (failure) return Promise.reject(failure)
        if (value.operation === 'close') return Promise.reject(new Error('Journal release requires its connection owner'))
        this.#data++
        const task = tail.then(() => ready).then(async result => {
          if (failure) throw failure
          if (!result.endpoint) throw new Error('Missing journal endpoint')
          return requestStore(result.endpoint, value, this.#agent, AbortSignal.any([this.#lifetime.signal, AbortSignal.timeout(30000)]))
            .catch(error => {failure ??= error; throw error})
        }).then(reply => {
          if (reply.error !== undefined) throw new Error(reply.error)
          return reply
        })
        tail = task.then(() => {}, () => {})
        pending.add(task)
        void task.finally(() => {pending.delete(task); this.#data--}).catch(() => {})
        return task
      },
      close: () => closing ??= (async () => {
        await Promise.allSettled([...pending, ready])
        // Even a failed physical open owns a connection at the node, which
        // must be closed. A rejected open grant owns none.
        if (!this.#failure) {
          const opened = await ready.then(() => true, () => false)
          if (opened) await this.#call(id, {operation: 'close'})
        }
        this.#stores.delete(store)
        if (this.#failure) throw this.#failure
      })(),
    })
    this.#stores.add(store)
    return store
  }

  close(): Promise<void> {
    return this.#closing ??= (async () => {
      const results = await Promise.allSettled([...this.#stores].map(store => store.close()))
      this.#agent.destroy()
      const errors = results.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
      if (errors.length) throw new AggregateError(errors, 'Group journal release is unconfirmed')
    })()
  }
}
