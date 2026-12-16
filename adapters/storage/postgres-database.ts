import type {Pool, PoolClient} from 'pg'
import {randomUUID} from 'node:crypto'
import {CommitRefused} from '../../runtime/history/store.ts'
import {CapacityExhausted} from '../../runtime/history/store.ts'
import {Semaphore} from '../../utils/semaphore.ts'
import {format, postgresLayout, schema, storageIdentity, storageSchema, upgradeSchema} from './postgres-schema.ts'

// The placement owns the pool. Only this transaction can acknowledge a write.
// A transport failure while COMMIT is in flight always requires reconciliation.
export class PostgresDatabase {
  readonly #pool: Pool
  readonly #schema: string
  readonly #timeout: number
  readonly #pending: number
  readonly #slots: Semaphore
  readonly #lifetime = new AbortController()
  readonly #readOnly: boolean
  #identity: string | undefined
  #active = 0
  #snapshot: {client: PoolClient; readers: Set<Promise<unknown>>} | undefined
  #closing: Promise<void> | undefined
  readonly #drained = Promise.withResolvers<void>()

  constructor(pool: Pool, timeout: number, pending: number, readOnly: boolean, namespace?: string) {
    const wait = pool.options.connectionTimeoutMillis
    if (!Number.isSafeInteger(wait) || !wait || wait < 1 || wait > timeout)
      throw new Error('PostgreSQL pool requires a bounded connection timeout within the storage deadline')
    this.#pool = pool
    this.#schema = storageSchema(namespace)
    this.#timeout = timeout
    this.#pending = pending
    this.#slots = new Semaphore(Math.min(pending, pool.options.max ?? pending))
    this.#readOnly = readOnly
  }

  async open(expected?: string): Promise<string> {
    const install = !this.#readOnly
    const selected = await this.transaction(install, async client => {
      // Only competing first opens take this installation lock. A running
      // journal never takes a database-wide or runtime-wide writer lock.
      let row = await postgresLayout(client, this.#schema)
      if (install && (!row || !row.description?.startsWith(format + ' '))) {
        await client.query('SELECT pg_advisory_xact_lock(1112693081, hashtext($1))', [this.#schema])
        row = await postgresLayout(client, this.#schema)
        if (!row) {
          if (expected !== undefined) throw new Error('The original PostgreSQL storage identity is unavailable')
          const identity = randomUUID()
          await client.query(schema(this.#schema, identity))
          return identity
        }
        if (row.current) {
          await upgradeSchema(client, this.#schema, row.description, expected)
          row = await postgresLayout(client, this.#schema)
        }
      }
      const identity = row?.description?.slice(format.length + 1)
      if (expected !== undefined && expected !== identity) throw new Error('The original PostgreSQL storage identity is unavailable')
      if (!row?.current || row.description !== format + ' ' + identity || !storageIdentity(identity))
        throw new Error('Unsupported PostgreSQL storage schema')
      return identity
    })
    this.#identity = selected
    return selected
  }

  get writable(): boolean {return !this.#readOnly && !this.#closing}
  get closing(): Promise<void> | undefined {return this.#closing}

  // Inspection owns a private read-only handle. All Store reads inside its
  // callback must observe the same rows as the receipt, even in a one-slot pool.
  async snapshot<T>(read: (client: PoolClient) => Promise<T>): Promise<T> {
    if (!this.#readOnly || this.#active || this.#closing) throw new Error('Inspection requires an idle read-only store')
    return this.#run(false, async client => {
      const readers = new Set<Promise<unknown>>()
      this.#snapshot = {client, readers}
      try {return await read(client)}
      finally {
        this.#snapshot = undefined
        await Promise.allSettled(readers)
      }
    })
  }

  async transaction<T>(write: boolean, work: (client: PoolClient) => Promise<T>): Promise<T> {
    if (this.#closing) throw new CommitRefused('Storage is closed')
    if (write && !this.writable) throw new CommitRefused('Storage is read-only')
    if (this.#snapshot) {
      const {client, readers} = this.#snapshot
      if (readers.size >= this.#pending) throw new CapacityExhausted('Storage capacity is exhausted')
      const reading = work(client)
      readers.add(reading)
      try {return await reading} finally {readers.delete(reading)}
    }
    return this.#run(write, work)
  }

  async #run<T>(write: boolean, work: (client: PoolClient) => Promise<T>): Promise<T> {
    // Count queued borrowers in the close fence. Apply the connection
    // deadline only once a slot is available for this bounded transaction.
    this.#active++
    let client: PoolClient | undefined, discard = false, committing = false
    let release: (() => void) | undefined
    try {
      release = await this.#slots.acquire(this.#lifetime.signal)
      try {client = await this.#pool.connect()}
      catch {throw new CommitRefused('Storage connection unavailable')}
      // The server bounds stalled work. Destroying the checked-out connection
      // also bounds a lost server reply and prevents reuse of an unknown session.
      const connection = client
      const disconnect = () => {if (!discard) {discard = true; connection.release(true)}}
      connection.once('error', disconnect)
      const timer = setTimeout(disconnect, this.#timeout)
      try {
        await client.query(write ? 'BEGIN ISOLATION LEVEL READ COMMITTED' : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
        const settings = await client.query(`SELECT set_config('search_path',$2,true),
          set_config('statement_timeout',$1,true), set_config('idle_in_transaction_session_timeout',$1,true),
          current_setting('fsync') AS fsync, current_setting('full_page_writes') AS full_pages,
          current_setting('synchronous_commit') AS sync, obj_description(to_regnamespace($3),'pg_namespace') AS identity`,
          [String(this.#timeout), 'pg_catalog,' + this.#schema + ',pg_temp', this.#schema])
        if (this.#identity !== undefined && settings.rows[0].identity !== format + ' ' + this.#identity)
          throw new Error('The original PostgreSQL storage identity is unavailable')
        if (write && (settings.rows[0].fsync !== 'on' || settings.rows[0].full_pages !== 'on' || settings.rows[0].sync === 'off'))
          throw new Error('Required PostgreSQL durability is unavailable')
        const result = await work(client)
        committing = true
        const end = await client.query('COMMIT')
        if (end.command !== 'COMMIT') throw new Error('Storage transaction was not acknowledged')
        return result
      } catch (error) {
        if (!committing && !discard) {
          let rolledBack = false
          try {rolledBack = (await client.query('ROLLBACK')).command === 'ROLLBACK'} catch { /* lost connection */ }
          if (rolledBack && write && !(error instanceof CommitRefused)) throw new CommitRefused(error instanceof Error ? error.message : 'Storage commit refused')
          if (rolledBack) throw error
        }
        // Do not send more SQL on a connection whose transaction outcome is unknown.
        if (!discard) {discard = true; client.release(true)}
        throw error
      } finally {clearTimeout(timer); connection.removeListener('error', disconnect)}
    } finally {
      if (client && !discard) client.release()
      release?.()
      this.#active--
      if (this.#closing && !this.#active) this.#drained.resolve()
    }
  }

  close(cleanup?: (db: PoolClient) => Promise<void>): Promise<void> {
    if (!this.#closing) {
      if (!this.#active) this.#drained.resolve()
      this.#closing = this.#drained.promise.then(() => cleanup && this.#run(true, cleanup)).finally(() => this.#lifetime.abort())
    }
    return this.#closing
  }
}
