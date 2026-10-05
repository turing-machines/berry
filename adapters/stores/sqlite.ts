import { DatabaseSync } from 'node:sqlite'
import { closeSync, openSync } from 'node:fs'
import { reference } from '../../machine/memory/memory.ts'
import type {StoreBoundary} from '../../machine/history/store.ts'

const applicationId = 0x42455259

export class SqliteStore {
  readonly #db: DatabaseSync
  readonly #readOnly: boolean
  #closed = false

  constructor(path: string, options: Readonly<{readOnly?: boolean}> = {}) {
    if (path === '' || path === ':memory:') throw new Error('SqliteStore requires a persistent file path')
    this.#readOnly = options.readOnly === true
    if (!this.#readOnly) {
      try { closeSync(openSync(path, 'wx', 0o600)) }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
    }
    this.#db = new DatabaseSync(path, { enableForeignKeyConstraints: true, allowExtension: false, readOnly: this.#readOnly })
    try {
      this.#db.exec('PRAGMA busy_timeout=0; PRAGMA trusted_schema=OFF')
      if (this.#readOnly) this.#db.exec('PRAGMA query_only=ON; BEGIN')
      else this.#db.exec('PRAGMA locking_mode=EXCLUSIVE; PRAGMA synchronous=EXTRA; BEGIN EXCLUSIVE')
      const id = this.#db.prepare('PRAGMA application_id').get()!['application_id']
      const version = this.#db.prepare('PRAGMA user_version').get()!['user_version']
      const tables = this.#db.prepare('SELECT name FROM sqlite_schema').all()
      if (!this.#readOnly && id === 0 && version === 0 && tables.length === 0) {
        this.#db.exec(`CREATE TABLE commits (sequence INTEGER PRIMARY KEY, record TEXT NOT NULL) STRICT;
          PRAGMA application_id=${applicationId}; PRAGMA user_version=1`)
      } else if (id !== applicationId || version !== 1) {
        throw new Error('Not a supported Berry history database')
      }
      // The read transaction pins one database snapshot for the complete probe.
      // Its connection cannot create a database, repair it, or acquire a writer.
      if (!this.#readOnly) this.#db.exec('COMMIT; PRAGMA journal_mode=DELETE; PRAGMA synchronous=EXTRA')
      const check = this.#db.prepare('PRAGMA quick_check').all()
      if (check.length !== 1 || check[0]!['quick_check'] !== 'ok') throw new Error('Corrupt history database')
    } catch (error) {
      this.#db.close()
      throw error
    }
  }

  append(sequence: number, record: string): void {
    this.#write(sequence, record, false)
  }

  get(sequence: number, ref: string): string | undefined {
    if (!Number.isSafeInteger(sequence) || sequence < 0) throw new Error('Invalid journal sequence')
    reference(ref)
    // -> preserves JSON null, booleans and number spelling; ->> would coerce
    // them into SQL types. Only the selected value crosses the worker boundary.
    const row = this.#db.prepare('SELECT record -> ? AS value FROM commits WHERE sequence = ?')
      .get(`$.values."${ref}"`, sequence)
    if (!row || row['value'] === null) return undefined
    if (typeof row['value'] !== 'string') throw new Error('Invalid stored value')
    return row['value']
  }

  page(after: number): readonly Readonly<{sequence: number; record: string}>[] {
    const records: {sequence: number; record: string}[] = []
    let bytes = 0
    for (const row of this.#db.prepare("SELECT sequence, record, record ->> '$.commit.sequence' AS recorded_sequence FROM commits WHERE sequence > ? ORDER BY sequence LIMIT 128").iterate(after)) {
      if (typeof row['sequence'] !== 'number' || typeof row['record'] !== 'string'
        || row['recorded_sequence'] !== row['sequence']) throw new Error('Invalid journal sequence')
      const size = Buffer.byteLength(row['record'])
      if (records.length && bytes + size > 1_048_576) break
      records.push({sequence: row['sequence'], record: row['record']})
      bytes += size
    }
    return records
  }

  reset(sequence: number, record: string): void {
    this.#writable()
    this.#db.exec('PRAGMA secure_delete=ON')
    this.#write(sequence, record, true)
    this.#db.exec('VACUUM')
  }

  boundaries(): readonly StoreBoundary[] {
    return this.#db.prepare(`SELECT sequence, record -> '$.commit' AS commit_json, record ->> '$.hash' AS hash FROM commits
      WHERE sequence = (SELECT MIN(sequence) FROM commits) OR sequence = (SELECT MAX(sequence) FROM commits) ORDER BY sequence`).all().map(row => {
      if (typeof row['sequence'] !== 'number' || typeof row['commit_json'] !== 'string' || typeof row['hash'] !== 'string')
        throw new Error('Invalid journal boundary')
      return {sequence: row['sequence'], commit: row['commit_json'], hash: row['hash']}
    })
  }

  initialize(records: readonly Readonly<{ sequence: number; record: string }>[]): void {
    this.#writable()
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
    this.#writable()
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

  #writable(): void {
    if (this.#readOnly) throw new Error('Runtime compatibility inspection is read-only; no history write was accepted')
  }

  close(): void {
    if (this.#closed) return
    this.#closed = true
    this.#db.close()
  }
}
