import { DatabaseSync } from 'node:sqlite'
import {closeSync, openSync, readSync, existsSync, readFileSync, writeFileSync, renameSync, unlinkSync, fsyncSync, lstatSync} from 'node:fs'
import {unlink} from 'node:fs/promises'
import {dirname} from 'node:path'
import { reference } from '../../machine/memory/memory.ts'
import {address, encode} from '../../machine/memory/value.ts'
import {type StoreBoundary, type ContentLocation, type StoreRecord} from '../../machine/history/store.ts'
import {hasKeys} from '../../utils/object.ts'
import {readRecord} from '../../machine/history/record.ts'
import {SqliteRecords, journalSchema, journalVersion} from './sqlite-records.ts'

const applicationId = 0x42455259
// synchronous=EXTRA selects when to sync. On macOS, fullfsync separately asks
// SQLite's Unix VFS to flush the device cache with F_FULLFSYNC, including WAL
// checkpoints. Apply it to every writable history generation before admission.
export const durableSync = 'PRAGMA synchronous=EXTRA; ' + (process.platform === 'darwin' ? 'PRAGMA fullfsync=ON; ' : '')
const schema = journalSchema(false) + `PRAGMA application_id=${applicationId}; PRAGMA user_version=${journalVersion}`

function metadata(record: string): string {
  const {blocks: _, ...value} = readRecord(record)
  return encode(value)
}

export class SqliteStore {
  #db!: DatabaseSync
  readonly #path: string
  readonly #guard: DatabaseSync | undefined
  readonly #readOnly: boolean
  #closed = false
  #records: SqliteRecords | undefined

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
      if (this.#readOnly) {
        // SQLite's readOnly flag does not prevent creation of WAL sidecars.
        // A clean writer closes into DELETE mode. Only a writable owner may
        // recover an interrupted WAL before a strictly non-mutating probe.
        const file = openSync(path, 'r'), header = Buffer.alloc(20)
        try {readSync(file, header, 0, header.length, 0)} finally {closeSync(file)}
        if (header[18] === 2 || header[19] === 2)
          throw new Error('History requires writable recovery before read-only inspection')
      }
      if (!this.#readOnly) {
        try { closeSync(openSync(path, 'wx', 0o600)) }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
      }
      this.#db = new DatabaseSync(path, { enableForeignKeyConstraints: true, allowExtension: false, readOnly: this.#readOnly })
      this.#db.exec('PRAGMA busy_timeout=0; PRAGMA trusted_schema=OFF')
      if (this.#readOnly) this.#db.exec('PRAGMA query_only=ON; BEGIN')
      else this.#db.exec('PRAGMA locking_mode=EXCLUSIVE; ' + durableSync + 'BEGIN EXCLUSIVE')
      const id = this.#db.prepare('PRAGMA application_id').get()!['application_id']
      const version = this.#db.prepare('PRAGMA user_version').get()!['user_version']
      const tables = this.#db.prepare('SELECT name FROM sqlite_schema').all()
      if (!this.#readOnly && id === 0 && version === 0 && tables.length === 0) this.#db.exec(schema)
      else if (id !== applicationId || version !== journalVersion) throw new Error('Not a supported Berry history database')
      // The read transaction pins one database snapshot for the complete probe.
      // Its connection cannot create a database, repair it, or acquire a writer.
      if (!this.#readOnly) this.#db.exec('COMMIT')
      if (!options.erasing) {
        const check = this.#db.prepare('PRAGMA quick_check').all()
        if (check.length !== 1 || check[0]!['quick_check'] !== 'ok') throw new Error('Corrupt history database')
      }
      if (!this.#readOnly) this.#journal('WAL')
    } catch (error) {
      this.#db!?.close()
      this.#guard?.close()
      throw error
    }
  }

  append(sequence: number, record: string): void {
    this.#writable()
    this.#queries().append('', sequence, record)
  }

  get(locations: readonly ContentLocation[]): readonly (string | undefined)[] {
    return this.#queries().get('', locations)
  }

  page(after: number): readonly Readonly<{sequence: number; record: string}>[] {
    return this.#queries().page('', after)
  }

  entries(after: number, limit?: number): readonly Readonly<{sequence: number; record: string}>[] {
    return this.#queries().entries('', after, limit)
  }

  loadSnapshot(): Readonly<{revision: number; head: string; bytes: Uint8Array}> | undefined {
    return this.#queries().loadSnapshot('')
  }

  saveSnapshot(revision: number, head: string, bytes: Uint8Array): void {
    this.#writable()
    this.#queries().saveSnapshot('', revision, head, bytes)
  }

  reset(sequence: number, record: string, retained: readonly StoreRecord[] = []): void {
    this.#writable()
    const head = this.#db.prepare("SELECT sequence, envelope ->> '$.hash' AS hash FROM commits ORDER BY sequence DESC LIMIT 1").get()
    if (!head || Number(head['sequence']) + 1 !== sequence || typeof head['hash'] !== 'string') throw new Error('Stale store sequence')
    reference(head['hash'])
    const staged = this.#path + '.reset-new'
    // Publish the fresh origin and retained configuration as one replacement.
    // A crash can expose either complete generation, never an empty intermediate.
    if (existsSync(staged)) unlinkSync(staged)
    closeSync(openSync(staged, 'wx', 0o600))
    const fresh = new DatabaseSync(staged, {allowExtension: false})
    try {
      fresh.exec(durableSync + 'BEGIN EXCLUSIVE; ' + schema)
      const write = new SqliteRecords(fresh)
      write.insert('', sequence, record)
      for (const [index, item] of retained.entries()) {
        if (item.sequence !== sequence + index + 1) throw new Error('Invalid replacement sequence')
        write.insert('', item.sequence, item.record)
      }
      fresh.exec('COMMIT')
    } finally {fresh.close()}
    // Generation publication moves one complete database, never a database
    // separated from accepted WAL frames. Keep the lifetime guard throughout.
    this.#journal('DELETE')
    const last = retained.at(-1) ?? {sequence, record}
    const pages = new Set([record, ...retained.map(item => item.record)].flatMap(text => Object.keys(readRecord(text).blocks)))
    writeFileSync(this.#path + '.reset', JSON.stringify({sequence, previous: head['hash'], record, last: last.sequence,
      head: address(metadata(last.record)), count: retained.length + 1, blocks: pages.size}), {flag: 'wx', mode: 0o600, flush: true})
    this.#syncDirectory()
    this.#clearStatements()
    this.#db.close()
    try {this.#replace()}
    catch (error) {this.#closed = true; this.#guard?.close(); throw error}
    this.#db = new DatabaseSync(this.#path, {allowExtension: false})
    this.#db.exec('PRAGMA busy_timeout=0; PRAGMA locking_mode=EXCLUSIVE; ' + durableSync + 'BEGIN EXCLUSIVE; COMMIT')
    this.#journal('WAL')
  }

  #journal(mode: 'WAL' | 'DELETE'): void {
    if (this.#db.prepare('PRAGMA journal_mode=' + mode).get()!['journal_mode'] !== mode.toLowerCase())
      throw new Error('History journal mode could not be established')
    // EXTRA retains FULL's per-commit WAL sync and DELETE's directory sync.
    // The one connection also owns SQLite's default automatic checkpoints.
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
    const value = JSON.parse(readFileSync(intent, 'utf8')) as {sequence: number; previous: string; record: string; last: number; head: string; count: number; blocks: number}
    if (!value || !hasKeys(value, ['previous', 'record', 'sequence', 'last', 'head', 'count', 'blocks'])
      || !Number.isSafeInteger(value.sequence) || value.sequence < 1 || typeof value.record !== 'string'
      || !Number.isSafeInteger(value.last) || value.last < value.sequence || value.count !== value.last - value.sequence + 1
      || !Number.isSafeInteger(value.blocks) || value.blocks < 0)
      throw new Error('Invalid history replacement intent')
    reference(value.previous)
    reference(value.head)
    let origin: ReturnType<typeof readRecord>
    try {origin = readRecord(value.record)} catch {throw new Error('Invalid replacement origin')}
    if (!origin.commit
      || !hasKeys(origin.commit, ['events', 'machineId', 'previous', 'sequence', 'values', 'version'])
      || origin.commit.version !== 1 || origin.commit.sequence !== value.sequence || origin.commit.previous !== null
      || typeof origin.commit.machineId !== 'string' || !/^[a-zA-Z0-9-]{1,128}$/.test(origin.commit.machineId)
      || !Array.isArray(origin.commit.events) || origin.commit.events.length !== 0
      || !Array.isArray(origin.commit.values) || origin.commit.values.length !== 0
      || !origin.values || Array.isArray(origin.values) || Object.keys(origin.values).length !== 0
      || Object.keys(origin.blocks).length !== 0
      || encode(origin) !== value.record || address(origin.commit) !== origin.hash)
      throw new Error('Invalid replacement origin')
    const retired = this.#path + '.erased-' + value.sequence
    const check = (path: string, replacement: boolean) => {
      const info = lstatSync(path)
      if (!info.isFile() || info.isSymbolicLink()) throw new Error('History replacement requires regular owned files')
      const db = new DatabaseSync(path, {readOnly: true, allowExtension: false})
      try {
        if (db.prepare('PRAGMA application_id').get()!['application_id'] !== applicationId
          || db.prepare('PRAGMA user_version').get()!['user_version'] !== journalVersion) throw new Error('Not a supported Berry history database')
        const row = db.prepare("SELECT sequence, envelope, envelope ->> '$.hash' AS hash, envelope ->> '$.commit.machineId' AS machine FROM commits ORDER BY sequence DESC LIMIT 1").get()
        const first = replacement ? db.prepare('SELECT envelope FROM commits ORDER BY sequence LIMIT 1').get() : undefined
        if (!row || (replacement ? row['sequence'] !== value.last || address(String(row['envelope'])) !== value.head
          || first?.['envelope'] !== metadata(value.record)
          || db.prepare('SELECT COUNT(*) AS n FROM commits').get()!['n'] !== value.count
          || db.prepare('SELECT COUNT(*) AS n FROM blocks').get()!['n'] !== value.blocks : Number(row['sequence']) + 1 !== value.sequence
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
    return this.#queries().boundaries('')
  }

  initialize(records: readonly Readonly<{ sequence: number; record: string }>[]): void {
    this.#writable()
    this.#queries().initialize('', records)
  }

  #writable(): void {
    if (this.#readOnly) throw new Error('Runtime compatibility inspection is read-only; no history write was accepted')
  }

  #clearStatements(): void {
    this.#records = undefined
  }

  #queries(): SqliteRecords {return this.#records ??= new SqliteRecords(this.#db)}

  close(): void {
    if (this.#closed) return
    this.#closed = true
    this.#clearStatements()
    try {if (!this.#readOnly) this.#journal('DELETE')}
    finally {
      try {this.#db.close()} finally {this.#guard?.close()}
    }
  }
}
