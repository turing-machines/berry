import type {Store, StoreBoundary, ContentLocation, StoreRecord, Snapshot} from '../../machine/history/store.ts'
import {FileStorePool, type StoreConnection, type StoreOptions, type StorePool} from './pool.ts'
import type {Json} from '../../machine/memory/value.ts'
import {setImmediate as yieldToIO} from 'node:timers/promises'

// The deployment pool resolves this machine's durable storage placement.
// Standalone callers own a private pool through the same storage protocol.
export class FileStore implements Store {
  readonly #connection: StoreConnection
  readonly #owned: FileStorePool | undefined
  #closing: Promise<void> | undefined

  constructor(path: string, options: StoreOptions = {}, pool?: StorePool) {
    if (!path || path === ':memory:') throw new Error('FileStore requires a persistent file path')
    this.#owned = pool ? undefined : new FileStorePool()
    this.#connection = (pool ?? this.#owned!).open(path, options)
  }

  read(): AsyncIterable<string> {return this.#pages('read', -1, Infinity)}
  entries(after = -1, limit = Infinity): AsyncIterable<string> {return this.#pages('entries', after, limit)}

  async *#pages(operation: 'read' | 'entries', after: number, limit: number): AsyncIterable<string> {
    if (!Number.isSafeInteger(after) || after < -1 || !(limit === Infinity || Number.isSafeInteger(limit) && limit > 0)) throw new Error('Invalid journal page')
    let remaining = limit
    const page = (after: number) => {
      const reply = this.#connection.request(operation === 'read' ? {operation, after}
        : {operation, after, ...(remaining < 512 ? {limit: remaining} : {})})
      void reply.catch(() => {})
      return reply
    }
    const first = after
    let next = page(after)
    for (;;) {
      const reply = await next
      if (!reply.records) throw new Error('Invalid storage page')
      if (!reply.records.length) return
      remaining -= reply.records.length
      // The worker reads the following page while the caller decodes this one.
      if (remaining > 0) next = page(reply.records.at(-1)!.sequence)
      for (const {sequence, record} of reply.records) {
        if (!Number.isSafeInteger(sequence) || sequence <= after || after > first && sequence !== after + 1) throw new Error('Invalid journal sequence')
        after = sequence
        yield record
      }
      if (remaining <= 0) return
      // A prefetched page is already resolved; let other work in this process
      // run between pages instead of decoding a whole journal in one turn.
      await yieldToIO()
    }
  }

  async append(sequence: number, record: string): Promise<void> {
    await this.#connection.request({operation: 'append', sequence, record})
  }
  async get(locations: readonly ContentLocation[]): Promise<readonly (string | undefined)[]> {
    const selected = locations.map(location => ({...location}))
    const reply = await this.#connection.request({operation: 'get', locations: selected})
    if (!reply.values || reply.values.length !== selected.length) throw new Error('Invalid content read reply')
    return reply.values
  }
  async reset(sequence: number, record: string, retained: readonly StoreRecord[] = []): Promise<void> {
    await this.#connection.request({operation: 'reset', sequence, record,
      retained: retained.map(({sequence, record}) => ({sequence, record}))})
  }
  async boundaries(): Promise<readonly StoreBoundary[]> {
    const reply = await this.#connection.request({operation: 'boundaries'})
    if (!reply.boundaries) throw new Error('Invalid journal boundaries')
    return reply.boundaries
  }
  async checkpoint(key: string, value?: Json): Promise<Readonly<{head: string; machineId: string; value: Json}> | undefined> {
    const reply = await this.#connection.request({operation: 'checkpoint', key, ...(value === undefined ? {} : {value})})
    return reply.checkpoint
  }
  async loadSnapshot(): Promise<Snapshot | undefined> {
    const {snapshot} = await this.#connection.request({operation: 'load-snapshot'})
    return snapshot && {revision: snapshot.revision, head: snapshot.head, bytes: new Uint8Array(Buffer.from(snapshot.bytes, 'base64'))}
  }
  async saveSnapshot(snapshot: Snapshot): Promise<void> {
    const {bytes} = snapshot
    await this.#connection.request({operation: 'save-snapshot', revision: snapshot.revision, head: snapshot.head,
      bytes: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')})
  }
  async initialize(records: readonly StoreRecord[]): Promise<void> {
    await this.#connection.request({operation: 'initialize', records: records.map(({sequence, record}) => ({sequence, record}))})
  }

  close(): Promise<void> {
    return this.#closing ??= this.#connection.close().finally(() => this.#owned?.close())
  }
}
