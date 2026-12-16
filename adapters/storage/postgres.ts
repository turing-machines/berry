import {journalReceipt, stateVersion} from './journal-query.ts'
import {checkpointPage, contentPage, decodeCheckpoint, decodeContent, decodeState, events, statePage} from './records.ts'
import type {Pool} from 'pg'
import type {Content} from '../../runtime/memory/content.ts'
import {HistoryExpired} from '../../runtime/history/history-expired.ts'
import {CommitRefused, stateLimit, type Checkpoint, type Commit, type EventPage, type EventRange, type FrameKey, type FrameSelection, type OwnedSession, type Scope, type SessionFilter, type StateRows, type StateScope, type StateSelection, type Store, type StoreLimits, type WakeCursor, type WakePage} from '../../runtime/history/store.ts'
import type {Receipt} from '../../runtime/history/receipt.ts'
import {maxBatchEntries} from './acceptance.ts'
import {catalogPage, catalogQuery} from './session-query.ts'
import {wakePage, wakeQuery} from './wake-query.ts'
import {PostgresDatabase} from './postgres-database.ts'
import {PostgresFiles} from './postgres-files.ts'
import {commitPostgres, executeQueries} from './postgres-commit.ts'
import {erasePostgresRuntime, releasePostgres} from './postgres-release.ts'
import {postgresInventory} from './postgres-inspection.ts'

export type PostgresPlacement = Readonly<{pool: Pool; namespace?: string; identity?: string}>
export type Options = StoreLimits & Readonly<{timeoutMs: number; pending: number; readOnly?: boolean; namespace?: string; identity?: string}>

export class PostgresStore implements Store {
  readonly limits: StoreLimits
  readonly files: PostgresFiles
  readonly #database: PostgresDatabase
  #identity!: string

  private constructor(pool: Pool, options: Options) {
    this.limits = Object.freeze({entries: options.entries, valueBytes: options.valueBytes})
    this.#database = new PostgresDatabase(pool, options.timeoutMs, options.pending, !!options.readOnly, options.namespace)
    this.files = new PostgresFiles(this.#database, options.pending)
  }

  static async open(pool: Pool, options: Options): Promise<PostgresStore> {
    if ([options.timeoutMs, options.pending, options.entries, options.valueBytes].some(value => !Number.isSafeInteger(value) || value < 1)
      || (options.readOnly !== undefined && typeof options.readOnly !== 'boolean')
      || options.timeoutMs > 2_147_483_647 || options.entries > maxBatchEntries) throw new Error('Invalid storage limits')
    const store = new PostgresStore(pool, options)
    store.#identity = await store.#database.open(options.identity)
    return store
  }

  get identity(): string {return this.#identity}

  async release(scope: Scope, expected: number, owner: string | null): Promise<void> {
    await this.#database.transaction(true, db => releasePostgres(db, scope, expected, owner))
  }

  async eraseRuntime(runtime: string): Promise<void> {
    await this.#database.transaction(true, db => erasePostgresRuntime(db, runtime))
  }

  async close(): Promise<void> {
    if (this.#database.writable && this.files.staged) {
      await this.#database.transaction(true, db => this.files.discardAll(db)).catch(() => {})
    }
    await this.#database.close()
  }

  async inspect<T>(runtime: string, signal: AbortSignal, read: (sessions: (after: string, limit: number) => Promise<readonly string[]>) => Promise<T>) {
    return this.#database.snapshot(async db => {
      signal.throwIfAborted()
      const inventory = await postgresInventory(db, runtime, this.limits.valueBytes)
      const result = await read(async (after, limit) => {
        this.#bound(limit)
        const rows = await db.query<{journal: string}>(
          "SELECT journal FROM sessions WHERE runtime=$1 AND kind='session' AND journal>$2 ORDER BY journal LIMIT $3", [runtime, after, limit])
        return rows.rows.map(row => row.journal)
      })
      signal.throwIfAborted()
      return {...inventory, result}
    })
  }

  async commit(proposal: Commit): Promise<Receipt> {
    try {return await this.#database.transaction(true, db => commitPostgres(db, proposal, this.limits, this.files))}
    catch (error) {
      if (error instanceof CommitRefused || error instanceof HistoryExpired) throw error
      if (error instanceof Error && /conflict|identity|exceed|invalid|unavailable/i.test(error.message)) throw new CommitRefused(error.message, {cause: error})
      throw error
    }
  }

  async receipt(scope: Scope, request: string): Promise<Receipt | null> {
    return this.#database.transaction(false, db => executeQueries(db, journalReceipt(true, scope, request)))
  }

  async admissionReceipt(scope: Scope): Promise<Receipt | null> {
    return this.#database.transaction(false, db => executeQueries(db, journalReceipt(true, scope)))
  }

  async stateVersion(scope: Scope, rev: number, namespace: string, key: string): Promise<number | null> {
    return this.#database.transaction(false, db => executeQueries(db, stateVersion(true, scope, rev, namespace, key)))
  }

  async checkpoint(scope: Scope, limit: number, selection?: FrameSelection, after?: FrameKey | null, at?: number): Promise<Checkpoint> {
    this.#bound(limit)
    const page = await this.#database.transaction(false, db =>
      executeQueries(db, checkpointPage(true, scope, this.limits.valueBytes, limit, selection, after, at)))
    return decodeCheckpoint(page, this.limits.valueBytes)
  }

  async events(scope: Scope, range: EventRange): Promise<EventPage> {
    this.#bound(range.limit)
    return this.#database.transaction(false, db => executeQueries(db, events(true, scope, this.limits.valueBytes, range)))
  }

  async sessions(runtime: string, filter: SessionFilter, limit: number) {
    this.#bound(limit)
    const {sql, values} = catalogQuery(runtime, filter, limit, true)
    return this.#database.transaction(false, async db => catalogPage((await db.query(sql, values)).rows, limit))
  }

  async owned(runtime: string, after: string, limit: number, custody: string): Promise<readonly OwnedSession[]> {
    this.#bound(limit)
    return this.#database.transaction(false, async db => (await db.query(
      `SELECT journal AS id, revision, generation FROM sessions
       WHERE runtime=$1 AND kind='session' AND custody=$2 AND journal>$3 ORDER BY journal LIMIT $4`,
      [runtime, custody, after, limit])).rows.map(r => ({id: String(r.id), revision: Number(r.revision), generation: Number(r.generation)})))
  }

  async pending(runtime: string, at: number, after: WakeCursor | null, limit: number): Promise<WakePage> {
    this.#bound(limit)
    const {sql, values} = wakeQuery(runtime, at, after, limit, true)
    return this.#database.transaction(false, async db => wakePage((await db.query(sql, values)).rows, runtime, at, limit))
  }

  async content(scope: Scope, refs: readonly string[]): Promise<readonly Content[]> {
    if (!refs.length) return []
    this.#bound(refs.length)
    const page = await this.#database.transaction(false, db => executeQueries(db, contentPage(true, scope, this.limits.valueBytes, refs)))
    return decodeContent(page, this.limits.valueBytes)
  }

  async snapshot(scope: StateScope, selection: StateSelection): Promise<StateRows> {
    this.#bound(stateLimit(selection))
    const page = await this.#database.transaction(false, db => executeQueries(db, statePage(true, scope, this.limits.valueBytes, selection)))
    return decodeState(page, this.limits.valueBytes)
  }

  #bound(count: number) {
    if (!Number.isSafeInteger(count) || count < 1 || count > this.limits.entries) throw new Error('History entry limit exceeded')
  }
}
