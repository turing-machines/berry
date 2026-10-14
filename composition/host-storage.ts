import type {StoreConnection, StoreOptions, StorePool} from '../adapters/stores/pool.ts'
import type {Operation, Reply} from '../adapters/stores/worker.ts'

type StorageCommand = (
  | {operation: 'open'; path: string; options: StoreOptions}
  | {operation: 'request'; value: Operation}
  | {operation: 'close'}
)
export type StorageRequest = Readonly<{kind: 'storage'; request: number; store: number} & StorageCommand>
export type StorageResult = Readonly<{kind: 'storage-result'; request: number; reply?: Reply; error?: string}>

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
          this.#stores.set(message.store, this.#pool.open(message.path, message.options))
          return {kind: 'storage-result', request: message.request}
        }
        const store = this.#stores.get(message.store)
        if (!store) throw new Error('Journal connection is unavailable')
        if (message.operation === 'close') {
          await store.close()
          this.#stores.delete(message.store)
          return {kind: 'storage-result', request: message.request}
        }
        if (message.value.operation === 'close') throw new Error('Journal release requires its connection owner')
        return {kind: 'storage-result', request: message.request, reply: await store.request(message.value)}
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

// The wire carries the existing storage operations, not a second history API.
export class HostStorageClient implements StorePool {
  readonly #send: (request: StorageRequest) => void
  readonly #pending = new Map<number, ReturnType<typeof Promise.withResolvers<StorageResult>>>()
  readonly #stores = new Set<StoreConnection>()
  #request = 0
  #store = 0
  #failure: Error | undefined
  #closing: Promise<void> | undefined

  constructor(send: (request: StorageRequest) => void) {this.#send = send}

  receive(result: StorageResult): void {
    const pending = this.#pending.get(result.request)
    if (!pending) {this.disconnect(new Error('Unexpected journal acknowledgement')); return}
    this.#pending.delete(result.request)
    if (result.error) pending.reject(new Error(result.error))
    else pending.resolve(result)
  }

  disconnect(error = new Error('Journal owner disconnected')): void {
    this.#failure ??= error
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
    const store: StoreConnection = Object.freeze({
      request: (value: Operation) => {
        if (closing) return Promise.reject(new Error('Store is closing'))
        if (pending.size >= 256) return Promise.reject(new Error('Storage request capacity exceeded'))
        const task = ready.then(() => this.#call(id, {operation: 'request', value})).then(result => {
          if (!result.reply) throw new Error('Missing journal acknowledgement')
          return result.reply
        })
        pending.add(task)
        void task.finally(() => pending.delete(task)).catch(() => {})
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
      const errors = results.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
      if (errors.length) throw new AggregateError(errors, 'Group journal release is unconfirmed')
    })()
  }
}
