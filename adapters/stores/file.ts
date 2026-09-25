import { DatabaseSync } from 'node:sqlite'
import { closeSync, openSync } from 'node:fs'
import type { Store } from '../../machine/history/store.ts'

const applicationId = 0x42455259

export class FileStore implements Store {
  readonly #db: DatabaseSync
  #closed = false

  constructor(path: string) {
    if (path === '' || path === ':memory:') throw new Error('FileStore requires a persistent file path')
    try { closeSync(openSync(path, 'wx', 0o600)) }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
    this.#db = new DatabaseSync(path, { enableForeignKeyConstraints: true, allowExtension: false })
    try {
      this.#db.exec('PRAGMA busy_timeout=0; PRAGMA trusted_schema=OFF; PRAGMA locking_mode=EXCLUSIVE; PRAGMA synchronous=EXTRA')
      this.#db.exec('BEGIN EXCLUSIVE')
      const id = this.#db.prepare('PRAGMA application_id').get()!['application_id']
      const version = this.#db.prepare('PRAGMA user_version').get()!['user_version']
      const tables = this.#db.prepare('SELECT name FROM sqlite_schema').all()
      if (id === 0 && version === 0 && tables.length === 0) {
        this.#db.exec(`CREATE TABLE commits (sequence INTEGER PRIMARY KEY, record TEXT NOT NULL) STRICT;
          PRAGMA application_id=${applicationId}; PRAGMA user_version=1`)
      } else if (id !== applicationId || version !== 1) {
        throw new Error('Not a supported Berry history database')
      }
      this.#db.exec('COMMIT')
      this.#db.exec('PRAGMA journal_mode=DELETE; PRAGMA synchronous=EXTRA')
      const check = this.#db.prepare('PRAGMA quick_check').all()
      if (check.length !== 1 || check[0]!['quick_check'] !== 'ok') throw new Error('Corrupt history database')
    } catch (error) {
      this.#db.close()
      throw error
    }
  }

  *read(): Iterable<string> {
    let expected: number | undefined
    for (const row of this.#db.prepare('SELECT sequence, record FROM commits ORDER BY sequence').iterate()) {
      if (typeof row['sequence'] !== 'number' || !Number.isSafeInteger(row['sequence']) || row['sequence'] < 0
        || expected !== undefined && row['sequence'] !== expected || typeof row['record'] !== 'string') throw new Error('Invalid journal sequence')
      expected = row['sequence'] + 1
      yield row['record']
    }
  }

  append(sequence: number, record: string): void {
    this.#write(sequence, record, false)
  }

  reset(sequence: number, record: string): void {
    this.#db.exec('PRAGMA secure_delete=ON')
    this.#write(sequence, record, true)
  }

  initialize(records: readonly Readonly<{ sequence: number; record: string }>[]): void {
    if (!records.length || records.some((item, index) => !Number.isSafeInteger(item.sequence) || item.sequence < 0
      || index > 0 && item.sequence !== records[index - 1]!.sequence + 1)) throw new Error('Invalid journal sequence')
    this.#db.exec('BEGIN EXCLUSIVE')
    try {
      if (this.#db.prepare('SELECT COUNT(*) AS count FROM commits').get()!['count'] !== 0) throw new Error('History restoration requires empty storage')
      const insert = this.#db.prepare('INSERT INTO commits(sequence, record) VALUES (?, ?)')
      for (const item of records) insert.run(item.sequence, item.record)
      this.#db.exec('COMMIT')
    } catch (error) {
      if (this.#db.isTransaction) this.#db.exec('ROLLBACK')
      throw error
    }
  }

  #write(sequence: number, record: string, reset: boolean): void {
    this.#db.exec('BEGIN EXCLUSIVE')
    try {
      const next = this.#db.prepare('SELECT COALESCE(MAX(sequence) + 1, 0) AS next FROM commits').get()!['next']
      if (next !== sequence) throw new Error('Stale store sequence')
      if (reset) this.#db.exec('DELETE FROM commits')
      this.#db.prepare('INSERT INTO commits(sequence, record) VALUES (?, ?)').run(sequence, record)
      this.#db.exec('COMMIT')
    } catch (error) {
      if (this.#db.isTransaction) this.#db.exec('ROLLBACK')
      throw error
    }
  }

  close(): void {
    if (this.#closed) return
    this.#closed = true
    this.#db.close()
  }
}
