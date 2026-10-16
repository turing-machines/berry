import {DatabaseSync} from 'node:sqlite'
import {closeSync, openSync} from 'node:fs'
import {SqliteRecords} from './sqlite-records.ts'
import {durableSync} from './sqlite.ts'
import {readRecord} from '../../machine/history/record.ts'
import {encode, address} from '../../machine/memory/value.ts'
import type {StoreRecord, ContentLocation} from '../../machine/history/store.ts'

const applicationId = 0x42455253

// The physical file is never replaced while borrowed. Its exclusive connection
// fences every namespace together; logical release does not close peers' data.
export class SqliteShard {
  readonly #db: DatabaseSync
  readonly #records: SqliteRecords
  readonly #uses = new Set<string>()
  #closed = false

  constructor(path: string) {
    try {closeSync(openSync(path, 'wx', 0o600))}
    catch (error) {if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error}
    const db = this.#db = new DatabaseSync(path, {allowExtension: false, enableForeignKeyConstraints: true})
    try {
      db.exec('PRAGMA busy_timeout=0; PRAGMA trusted_schema=OFF; PRAGMA locking_mode=EXCLUSIVE; ' + durableSync + 'BEGIN EXCLUSIVE')
      const id = db.prepare('PRAGMA application_id').get()!.application_id
      const version = db.prepare('PRAGMA user_version').get()!.user_version
      if (id === 0 && version === 0 && !db.prepare('SELECT name FROM sqlite_schema').all().length) {
        db.exec(`CREATE TABLE commits (namespace TEXT NOT NULL, sequence INTEGER NOT NULL, record TEXT NOT NULL,
          PRIMARY KEY(namespace, sequence)) STRICT, WITHOUT ROWID;
          CREATE TABLE blocks (namespace TEXT NOT NULL, ref TEXT NOT NULL, sequence INTEGER NOT NULL, value TEXT NOT NULL,
          PRIMARY KEY(namespace, ref), FOREIGN KEY(namespace, sequence) REFERENCES commits(namespace, sequence)) STRICT, WITHOUT ROWID;
          CREATE INDEX blocks_sequence ON blocks(namespace, sequence);
          CREATE TABLE checkpoints (namespace TEXT NOT NULL, key TEXT NOT NULL,
        head TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(namespace, key)) STRICT, WITHOUT ROWID;
          PRAGMA application_id=${applicationId}; PRAGMA user_version=2`)
      } else if (id !== applicationId || version !== 2) throw new Error('Not a supported shared Berry journal')
      db.exec('COMMIT')
      // Opening never scans the whole file: a pool's journal holds thousands of
      // machines, and a cold quick_check of 4 GiB took 281 s on staging, beyond
      // every storage deadline at each pool start. Every value read is verified
      // against its content address, and a damaged page fails only the reads
      // that reach it, not every machine sharing this journal.
      if (db.prepare('PRAGMA journal_mode=WAL').get()!.journal_mode !== 'wal') throw new Error('Shared journal mode unavailable')
      this.#records = new SqliteRecords(db, true)
    } catch (error) {db.close(); throw error}
  }

  batch(write: () => void): void {
    if (this.#closed) throw new Error('Shared journal is closed')
    this.#records.transaction(write)
  }

  open(namespace: string, readOnly = false) {
    if (this.#closed) throw new Error('Shared journal is closed')
    if (!namespace || namespace.length > 4096 || this.#uses.has(namespace)) throw new Error('Shared journal namespace is already owned or invalid')
    this.#uses.add(namespace)
    let closed = false
    const check = (write = false) => {
      if (closed || this.#closed) throw new Error('Shared journal use is closed')
      if (write && readOnly) throw new Error('Runtime compatibility inspection is read-only; no history write was accepted')
    }
    const records = this.#records
    return {
      page: (after: number) => {check(); return records.page(namespace, after)},
      get: (locations: readonly ContentLocation[]) => {check(); return records.get(namespace, locations)},
      boundaries: () => {check(); return records.boundaries(namespace)},
      checkpoint: (key: string, value?: import('../../machine/memory/value.ts').Json) => {
        check(value !== undefined)
        return records.checkpoint(namespace, key, value)
      },
      invalidateCheckpoints: () => {check(true); records.invalidateCheckpoints(namespace)},
      append: (sequence: number, record: string) => {check(true); records.append(namespace, sequence, record)},
      initialize: (items: readonly StoreRecord[]) => {check(true); records.initialize(namespace, items)},
      reset: (sequence: number, record: string, retained: readonly StoreRecord[] = []) => {
        check(true)
        // One transaction publishes the complete new generation, including its
        // retained configuration. Neither a failed write nor a crash erases peers.
        records.transaction(() => {
          const head = records.boundaries(namespace).at(-1)
          if (!head || head.sequence + 1 !== sequence) throw new Error('Stale store sequence')
          const origin = readRecord(record), previous = JSON.parse(head.commit) as {machineId?: unknown}
          if (origin.commit.sequence !== sequence || origin.commit.previous !== null || origin.commit.version !== 1
            || origin.commit.machineId !== previous.machineId || origin.commit.events.length || origin.commit.values.length
            || Object.keys(origin.values).length || Object.keys(origin.blocks).length || address(origin.commit) !== origin.hash
            || encode(origin) !== record) throw new Error('Invalid replacement origin')
          records.erase(namespace)
          records.insert(namespace, sequence, record)
          for (const [index, item] of retained.entries()) {
            if (item.sequence !== sequence + index + 1) throw new Error('Invalid replacement sequence')
            records.insert(namespace, item.sequence, item.record)
          }
        })
      },
      close: () => {if (!closed) {closed = true; this.#uses.delete(namespace)}},
    }
  }

  close(): void {
    if (this.#closed) return
    if (this.#uses.size) throw new Error('Shared journal still has active uses')
    this.#closed = true
    try {
      if (this.#db.prepare('PRAGMA journal_mode=DELETE').get()!.journal_mode !== 'delete')
        throw new Error('Shared journal checkpoint is unconfirmed')
    } finally {this.#db.close()}
  }
}
