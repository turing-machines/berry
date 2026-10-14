import { Worker } from 'node:worker_threads'
import type { Store, StoreBoundary, ContentLocation, StoreRecord } from '../../machine/history/store.ts'
import type { Request, Reply } from './worker.ts'

type Operation = Request extends infer R ? R extends Request ? Omit<R, 'id'> : never : never

// One persistent worker owns the connection. A lost acknowledgement is fatal:
// termination releases ownership, and History must reopen to reconcile the file.
export class FileStore implements Store {
  readonly #worker: Worker
  readonly #ready: Promise<void>
  readonly #pending = new Map<number, { resolve: (reply: Reply) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>()
  #sequence = 0
  #requests = 0
  #failure: Error | undefined
  #closing: Promise<void> | undefined
  #stopped: Promise<number> | undefined

  constructor(path: string, options: Readonly<{readOnly?: boolean; erasing?: boolean}> = {}) {
    if (!path || path === ':memory:') throw new Error('FileStore requires a persistent file path')
    this.#worker = new Worker(new URL('./worker.ts', import.meta.url), { workerData: { path, readOnly: options.readOnly === true, erasing: options.erasing === true } })
    this.#worker.on('message', (reply: Reply) => {
      const pending = this.#pending.get(reply.id)
      if (!pending) { this.#fail(new Error('Unexpected storage acknowledgement')); return }
      clearTimeout(pending.timer)
      this.#pending.delete(reply.id)
      if (reply.error !== undefined) pending.reject(new Error(reply.error))
      else pending.resolve(reply)
    })
    this.#worker.on('error', error => this.#fail(error))
    this.#worker.on('exit', code => {
      if (!this.#closing || this.#pending.size) this.#fail(new Error('Storage worker exited before acknowledgement (' + code + ')'))
    })
    this.#ready = this.#wait(0).then(() => {})
    // Opening may fail before the caller begins read(); preserve that failure.
    void this.#ready.catch(() => {})
  }

  async *read(): AsyncIterable<string> {
    let after = -1
    for (;;) {
      const reply = await this.#request({ operation: 'read', after })
      if (!reply.records) throw new Error('Invalid storage page')
      if (!reply.records.length) return
      for (const {sequence, record} of reply.records) {
        if (!Number.isSafeInteger(sequence) || sequence <= after || after >= 0 && sequence !== after + 1) throw new Error('Invalid journal sequence')
        after = sequence
        yield record
      }
    }
  }

  async append(sequence: number, record: string): Promise<void> {
    await this.#request({ operation: 'append', sequence, record })
  }
  async get(locations: readonly ContentLocation[]): Promise<readonly (string | undefined)[]> {
    const selected = locations.map(location => ({...location}))
    const reply = await this.#request({operation: 'get', locations: selected})
    if (!reply.values || reply.values.length !== selected.length) throw new Error('Invalid content read reply')
    return reply.values
  }
  async reset(sequence: number, record: string, retained: readonly StoreRecord[] = []): Promise<void> {
    await this.#request({ operation: 'reset', sequence, record, retained })
  }
  async boundaries(): Promise<readonly StoreBoundary[]> {
    const reply = await this.#request({operation: 'boundaries'})
    if (!reply.boundaries) throw new Error('Invalid journal boundaries')
    return reply.boundaries
  }
  async initialize(records: readonly Readonly<{ sequence: number; record: string }>[]): Promise<void> {
    await this.#request({ operation: 'initialize', records: records.map(({sequence, record}) => ({sequence, record})) })
  }

  close(): Promise<void> {
    if (this.#closing) return this.#closing
    this.#closing = (async () => {
      try {
        await this.#ready
        if (!this.#failure) await this.#send({ operation: 'close' })
      } finally {
        this.#stopped ??= this.#worker.terminate()
        await this.#stopped
      }
    })()
    return this.#closing
  }

  async #request(operation: Operation): Promise<Reply> {
    if (this.#closing) throw new Error('Store is closing')
    if (this.#requests >= 256) throw new Error('Storage request capacity exceeded')
    this.#requests++
    try {
      await this.#ready
      return await this.#send(operation)
    } finally { this.#requests-- }
  }

  #send(operation: Operation): Promise<Reply> {
    if (this.#failure) return Promise.reject(this.#failure)
    const id = ++this.#sequence
    const result = this.#wait(id)
    try { this.#worker.postMessage({ ...operation, id } satisfies Request) }
    catch (error) { this.#fail(error instanceof Error ? error : new Error('Storage dispatch failed')) }
    return result
  }

  #wait(id: number): Promise<Reply> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.#fail(new Error('Storage acknowledgement deadline exceeded; reopen to reconcile')), 30_000)
      this.#pending.set(id, { resolve, reject, timer })
    })
  }

  #fail(error: Error): void {
    this.#failure ??= error
    for (const pending of this.#pending.values()) { clearTimeout(pending.timer); pending.reject(this.#failure) }
    this.#pending.clear()
    this.#stopped ??= this.#worker.terminate()
  }
}
