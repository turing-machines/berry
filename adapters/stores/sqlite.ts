import { DatabaseSync, type StatementSync } from 'node:sqlite'
import {closeSync, openSync, existsSync, readFileSync, writeFileSync, renameSync, unlinkSync, fsyncSync, lstatSync} from 'node:fs'
import {unlink} from 'node:fs/promises'
import {dirname} from 'node:path'
import { reference } from '../../machine/memory/memory.ts'
import {address, encode} from '../../machine/memory/value.ts'
import type {StoreBoundary} from '../../machine/history/store.ts'
import {hasKeys} from '../../utils/object.ts'

const applicationId = 0x42455259
const schema = `CREATE TABLE commits (sequence INTEGER PRIMARY KEY, record TEXT NOT NULL) STRICT;
  PRAGMA application_id=${applicationId}; PRAGMA user_version=1`

export class SqliteStore {
  #db!: DatabaseSync
  readonly #path: string
  readonly #guard: DatabaseSync | undefined
  readonly #readOnly: boolean
  #closed = false
  #reading: {sequence: number; record: Uint8Array} | undefined
  #readRecord: StatementSync | undefined
  #readValue: StatementSync | undefined

  constructor(path: string, options: Readonly<{readOnly?: boolean; erasing?: boolean}> = {}) {
    if (path === '' || path === ':memory:') throw new Error('SqliteStore requires a persistent file path')
    this.#readOnly = options.readOnly === true
    this.#path = path
    if (this.#readOnly && options.erasing) throw new Error('Read-only storage cannot erase history')
    // Unlike a lock on the replaceable history inode, this lock survives an
    // atomic generation replacement. SQLite releases it on process/OS exit.
    if (!this.#readOnly || existsSync(path + '.lock')) {
      if (!this.#readOnly) {
        try {closeSync(openSync(path + '.lock', 'wx', 0o600))}
        catch (error) {if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error}
      }
      const guard = this.#guard = new DatabaseSync(path + '.lock', {readOnly: this.#readOnly, allowExtension: false})
      try {
        guard.exec('PRAGMA busy_timeout=0; ' + (this.#readOnly ? 'BEGIN' : 'BEGIN EXCLUSIVE'))
        guard.prepare('SELECT name FROM sqlite_schema').all()
        if (existsSync(path + '.reset')) {
          if (this.#readOnly) throw new Error('History replacement is pending; a reader cannot complete it')
          this.#replace()
        }
      } catch (error) {guard.close(); throw error}
    }
    try {
      if (!this.#readOnly) {
        try { closeSync(openSync(path, 'wx', 0o600)) }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
      }
      this.#db = new DatabaseSync(path, { enableForeignKeyConstraints: true, allowExtension: false, readOnly: this.#readOnly })
      this.#db.exec('PRAGMA busy_timeout=0; PRAGMA trusted_schema=OFF')
      if (this.#readOnly) this.#db.exec('PRAGMA query_only=ON; BEGIN')
      else this.#db.exec('PRAGMA locking_mode=EXCLUSIVE; PRAGMA synchronous=EXTRA; BEGIN EXCLUSIVE')
      const id = this.#db.prepare('PRAGMA application_id').get()!['application_id']
      const version = this.#db.prepare('PRAGMA user_version').get()!['user_version']
      const tables = this.#db.prepare('SELECT name FROM sqlite_schema').all()
      if (!this.#readOnly && id === 0 && version === 0 && tables.length === 0) {
        this.#db.exec(schema)
      } else if (id !== applicationId || version !== 1) {
        throw new Error('Not a supported Berry history database')
      }
      // The read transaction pins one database snapshot for the complete probe.
      // Its connection cannot create a database, repair it, or acquire a writer.
      if (!this.#readOnly) this.#db.exec('COMMIT; PRAGMA journal_mode=DELETE; PRAGMA synchronous=EXTRA')
      if (!options.erasing) {
        const check = this.#db.prepare('PRAGMA quick_check').all()
        if (check.length !== 1 || check[0]!['quick_check'] !== 'ok') throw new Error('Corrupt history database')
      }
    } catch (error) {
      this.#db!?.close()
      this.#guard?.close()
      throw error
    }
  }

  append(sequence: number, record: string): void {
    this.#write(sequence, record)
  }

  get(sequence: number, ref: string): string | undefined {
    if (!Number.isSafeInteger(sequence) || sequence < 0) throw new Error('Invalid journal sequence')
    reference(ref)
    // Packed commits often hold hundreds of small values beside a large source
    // or catalog. Keep one bounded SQLite parse tree, rather than parsing that
    // entire immutable record for every selected value. It is disposable and
    // local to this connection; the durable representation remains unchanged.
    let record = this.#reading?.sequence === sequence ? this.#reading.record : undefined
    if (!record) {
      const row = (this.#readRecord ??= this.#db.prepare('SELECT jsonb(record) AS record FROM commits WHERE sequence = ?')).get(sequence)
      if (!row) return undefined
      if (!(row['record'] instanceof Uint8Array)) throw new Error('Invalid stored record')
      record = row['record']
      // A configuration admission can fill the ordinary 64 MiB bundle
      // allowance even with zero messages. A value-cache-sized window would
      // repeatedly parse precisely those large, packed configuration commits.
      this.#reading = record.byteLength <= 64 * 1024 * 1024 ? {sequence, record} : undefined
    }
    // -> preserves JSON null, booleans and number spelling; ->> would coerce
    // them into SQL types. Only the selected value crosses the worker boundary.
    const row = (this.#readValue ??= this.#db.prepare('SELECT ? -> ? AS value')).get(record, `$.values."${ref}"`)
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
    const head = this.#db.prepare("SELECT sequence, record ->> '$.hash' AS hash FROM commits ORDER BY sequence DESC LIMIT 1").get()
    if (!head || Number(head['sequence']) + 1 !== sequence || typeof head['hash'] !== 'string') throw new Error('Stale store sequence')
    reference(head['hash'])
    const staged = this.#path + '.reset-new'
    // The replacement contains only its fresh origin. Restored configuration
    // follows through ordinary History commits after publication.
    if (existsSync(staged)) unlinkSync(staged)
    closeSync(openSync(staged, 'wx', 0o600))
    const fresh = new DatabaseSync(staged, {allowExtension: false})
    try {
      fresh.exec('PRAGMA synchronous=EXTRA; BEGIN EXCLUSIVE; ' + schema)
      fresh.prepare('INSERT INTO commits(sequence, record) VALUES (?, ?)').run(sequence, record)
      fresh.exec('COMMIT')
    } finally {fresh.close()}
    writeFileSync(this.#path + '.reset', JSON.stringify({sequence, previous: head['hash'], record}), {flag: 'wx', mode: 0o600, flush: true})
    this.#syncDirectory()
    this.#reading = undefined
    this.#readRecord = this.#readValue = undefined
    this.#db.close()
    try {this.#replace()}
    catch (error) {this.#closed = true; this.#guard?.close(); throw error}
    this.#db = new DatabaseSync(this.#path, {allowExtension: false})
    this.#db.exec('PRAGMA busy_timeout=0; PRAGMA locking_mode=EXCLUSIVE; PRAGMA synchronous=EXTRA; BEGIN EXCLUSIVE; COMMIT')
  }

  #syncDirectory(): void {
    if (process.platform === 'win32') return
    const descriptor = openSync(dirname(this.#path), 'r')
    try {fsyncSync(descriptor)} finally {closeSync(descriptor)}
  }

  #replace(): void {
    const intent = this.#path + '.reset', staged = this.#path + '.reset-new'
    const info = lstatSync(intent)
    if (!info.isFile() || info.isSymbolicLink() || info.size > 65536) throw new Error('Invalid history replacement intent')
    const value = JSON.parse(readFileSync(intent, 'utf8')) as {sequence: number; previous: string; record: string}
    if (!value || !hasKeys(value, ['previous', 'record', 'sequence'])
      || !Number.isSafeInteger(value.sequence) || value.sequence < 1 || typeof value.record !== 'string')
      throw new Error('Invalid history replacement intent')
    reference(value.previous)
    const origin = JSON.parse(value.record)
    if (!origin || !hasKeys(origin, ['commit', 'hash', 'values']) || !origin.commit
      || !hasKeys(origin.commit, ['events', 'machineId', 'previous', 'sequence', 'values', 'version'])
      || origin.commit.version !== 1 || origin.commit.sequence !== value.sequence || origin.commit.previous !== null
      || typeof origin.commit.machineId !== 'string' || !/^[a-zA-Z0-9-]{1,128}$/.test(origin.commit.machineId)
      || !Array.isArray(origin.commit.events) || origin.commit.events.length !== 0
      || !Array.isArray(origin.commit.values) || origin.commit.values.length !== 0
      || !origin.values || Array.isArray(origin.values) || Object.keys(origin.values).length !== 0
      || encode(origin) !== value.record || address(origin.commit) !== origin.hash)
      throw new Error('Invalid replacement origin')
    const retired = this.#path + '.erased-' + value.sequence
    const check = (path: string, replacement: boolean) => {
      const info = lstatSync(path)
      if (!info.isFile() || info.isSymbolicLink()) throw new Error('History replacement requires regular owned files')
      const db = new DatabaseSync(path, {readOnly: true, allowExtension: false})
      try {
        if (db.prepare('PRAGMA application_id').get()!['application_id'] !== applicationId
          || db.prepare('PRAGMA user_version').get()!['user_version'] !== 1) throw new Error('Not a supported Berry history database')
        const row = db.prepare("SELECT sequence, record, record ->> '$.hash' AS hash, record ->> '$.commit.machineId' AS machine FROM commits ORDER BY sequence DESC LIMIT 1").get()
        if (!row || (replacement ? row['sequence'] !== value.sequence || row['record'] !== value.record
          || db.prepare('SELECT COUNT(*) AS n FROM commits').get()!['n'] !== 1 : Number(row['sequence']) + 1 !== value.sequence
          || row['hash'] !== value.previous || row['machine'] !== origin.commit.machineId))
          throw new Error('History replacement boundary changed')
      } finally {db.close()}
    }
    if (existsSync(staged)) {
      check(staged, true)
      if (existsSync(this.#path)) {
        if (existsSync(retired)) throw new Error('Conflicting history replacement files')
        check(this.#path, false)
        renameSync(this.#path, retired)
        this.#syncDirectory()
      } else check(retired, false)
      renameSync(staged, this.#path)
      this.#syncDirectory()
    } else check(this.#path, true)
    unlinkSync(intent)
    this.#syncDirectory()
    // Retired bytes have no active reader or database identity. Reclaiming a
    // large file is independent of accepting the fresh generation.
    void unlink(retired).catch(error => {
      if (error?.code !== 'ENOENT') writeFileSync(retired + '.cleanup-error', JSON.stringify({code: error?.code ?? 'unknown'}), {mode: 0o600})
    }).catch(() => {})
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

  #write(sequence: number, record: string): void {
    this.#writable()
    this.#db.exec('BEGIN EXCLUSIVE')
    try {
      const next = this.#db.prepare('SELECT COALESCE(MAX(sequence) + 1, 0) AS next FROM commits').get()!['next']
      if (next !== sequence) throw new Error('Stale store sequence')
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
    this.#reading = undefined
    this.#readRecord = this.#readValue = undefined
    this.#db.close()
    this.#guard?.close()
  }
}
