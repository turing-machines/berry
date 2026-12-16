import {SQLiteStore} from '../adapters/storage/sqlite.ts'
import {inspectStoppedFile, requireCheckpointedFile, sqliteSnapshot} from '../adapters/storage/sqlite-inspection.ts'
import {PostgresStore, type PostgresPlacement} from '../adapters/storage/postgres.ts'
import {History} from '../runtime/history/history.ts'
import type {Logger} from '../utils/log.ts'
import {Extension, type ExtensionContext} from '../adapters/extension.ts'
import {maxBatchEntries} from '../adapters/storage/acceptance.ts'
import {sqliteWriterTimeoutMs} from './execution-limits.ts'

export type HostDatabase = string | PostgresPlacement
export type HistoryInspection<T> = (history: History, sessions: (after: string, limit: number) => Promise<readonly string[]>) => Promise<T>

function storeLimits(bytes: number, writer: boolean) {
  return {entries: maxBatchEntries, valueBytes: bytes, pending: writer ? 256 : 16}
}

// This extension closes the Store handle it opens. A supplied History or
// PostgreSQL pool keeps its original lifetime owner.
export class HostStorage extends Extension<History> {
  readonly #runtime: string | undefined
  readonly #database: HostDatabase | History
  readonly #bytes: number
  readonly #log: Logger | undefined
  #store: SQLiteStore | PostgresStore | undefined

  constructor(runtime: string | undefined, database: HostDatabase | History, bytes: number, log?: Logger) {
    super('history')
    this.#runtime = runtime
    this.#database = database
    this.#bytes = bytes
    this.#log = log
  }

  start(_context: ExtensionContext, signal: AbortSignal): Promise<History> {return this.#open('writer', signal)}

  get sqlite(): Pick<SQLiteStore, 'limits' | 'submit'> {
    if (!(this.#store instanceof SQLiteStore)) throw new Error('SQLite storage is not open')
    return this.#store
  }

  // Dormant observation borrows the same placement without installing a
  // schema, opening an engine or taking write authority on its database.
  static async observe<T>(runtime: string | undefined, database: HostDatabase, bytes: number, signal: AbortSignal,
    read: (history: History) => Promise<T>, log?: Logger): Promise<T> {
    const storage = new HostStorage(runtime, database, bytes, log)
    try {return await read(await storage.#open('observer', signal))} finally {await storage.close()}
  }

  // The caller owns a stopped profile. Recover journals and missing indexes
  // on the updater's private snapshot before reading the runtime config.
  static observeStopped<T>(runtime: string | undefined, database: string, bytes: number, signal: AbortSignal, read: (history: History) => Promise<T>) {
    return inspectStoppedFile(database, signal, path => this.observe(runtime, path, bytes, signal, read))
  }

  static inspectStopped<T>(runtime: string | undefined, database: string, bytes: number, signal: AbortSignal, read: HistoryInspection<T>, log?: Logger) {
    return inspectStoppedFile(database, signal, async path => {
      const store = await SQLiteStore.open(path, {...storeLimits(bytes, false), readOnly: 'immutable', timeoutMs: sqliteWriterTimeoutMs}, log)
      try {
        const id = await store.runtimeId(runtime)
        return await store.inspect(id, signal, sessions => read(new History(id, store, store.limits, log), sessions))
      } finally {await store.close()}
    })
  }

  static async inspect<T>(runtime: string, database: HostDatabase, bytes: number, signal: AbortSignal, read: HistoryInspection<T>, log?: Logger) {
    signal.throwIfAborted()
    if (typeof database === 'string') {
      // The next writer receives the released original even when its indexes required a private copy.
      const original = requireCheckpointedFile(database)
      const result = await this.inspectStopped(runtime, database, bytes, signal, read, log)
      return {...result, snapshot: await sqliteSnapshot(database, original, signal)}
    }
    const {pool, ...placement} = database
    const store = await PostgresStore.open(pool, {...placement, ...storeLimits(bytes, false), readOnly: true, timeoutMs: 25000})
    try {
      signal.throwIfAborted()
      return await store.inspect(runtime, signal, sessions => read(new History(runtime, store, store.limits, log), sessions))
    } finally {await store.close()}
  }

  async #open(mode: 'writer' | 'observer', signal: AbortSignal): Promise<History> {
    signal.throwIfAborted()
    // A supervised coordinator borrows the logical runtime's existing writer.
    // Its extension lifetime ends without closing storage for the other members.
    if (this.#database instanceof History) {
      if (this.#database.runtimeId !== this.#runtime || this.#database.limits.valueBytes < this.#bytes)
        throw new Error('Borrowed History does not satisfy the host scope or capacity')
      return this.#database
    }
    const limits = storeLimits(this.#bytes, mode === 'writer')
    // Opening the local file and flushing accepted inputs share the disk
    // with installations. Both must fit within the SQLite worker deadline.
    let id = this.#runtime
    if (typeof this.#database === 'string') {
      this.#store = await SQLiteStore.open(this.#database, {...limits, readOnly: mode === 'observer',
        timeoutMs: mode === 'observer' ? 5000 : sqliteWriterTimeoutMs}, this.#log)
      id = await this.#store.runtimeId(id)
    } else {
      if (id === undefined) throw new Error('A shared store requires a runtime ID')
      const {pool, ...placement} = this.#database
      this.#store = await PostgresStore.open(pool, {...placement, ...limits, readOnly: mode === 'observer', timeoutMs: 5000})
    }
    signal.throwIfAborted()
    return new History(id, this.#store, this.#store.limits, this.#log)
  }

  async close(): Promise<void> {await this.#store?.close()}
}
