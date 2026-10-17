import {type DatabaseSync, type StatementSync, type SQLInputValue} from 'node:sqlite'
import {validateReadBatch, type ContentLocation, type StoreBoundary, type StoreRecord} from '../../machine/history/store.ts'
import {journalParts, journalEntry, type PageLinks} from '../../machine/history/record.ts'
import {address, encode, parse, type Json} from '../../machine/memory/value.ts'
import {hasKeys, isObject} from '../../utils/object.ts'

// Journal layout 3. A commit row holds its envelope; a page row holds the
// page's canonical body, size and links (NULL when it links nothing). Opening
// reads envelopes and links only. Rowid tables keep kilobyte rows out of
// index-tree overflow chains (WITHOUT ROWID stored 1–2 KiB records at 2.9x
// their size). Pages are found by their commit's sequence: History never
// repeats a page, and every read names the sequence that introduced it. A
// machine keeps at most one snapshot row, valid while its head is the commit
// before its revision.
export const journalVersion = 3
export function journalSchema(scoped: boolean): string {
  const machine = scoped ? 'namespace TEXT NOT NULL, ' : '', key = scoped ? 'namespace, ' : ''
  return `CREATE TABLE commits (${machine}sequence INTEGER NOT NULL, envelope TEXT NOT NULL) STRICT;
    CREATE UNIQUE INDEX commits_sequence ON commits(${key}sequence);
    CREATE TABLE blocks (${machine}sequence INTEGER NOT NULL, ref BLOB NOT NULL, bytes INTEGER NOT NULL,
      linked_blocks TEXT, linked_values TEXT, body TEXT NOT NULL,
      FOREIGN KEY(${key}sequence) REFERENCES commits(${key}sequence)) STRICT;
    CREATE INDEX blocks_sequence ON blocks(${key}sequence);
    CREATE TABLE snapshots (${machine}revision INTEGER NOT NULL, head BLOB NOT NULL, body BLOB NOT NULL) STRICT;` + (scoped ? `
    CREATE UNIQUE INDEX snapshots_machine ON snapshots(namespace);
    CREATE TABLE checkpoints (namespace TEXT NOT NULL, key TEXT NOT NULL, head TEXT NOT NULL, value TEXT NOT NULL) STRICT;
    CREATE UNIQUE INDEX checkpoints_key ON checkpoints(namespace, key);` : '')
}

const pageColumns = (links: PageLinks): [number, string | null, string | null] =>
  [links.bytes, links.blocks.length ? encode(links.blocks) : null, links.values.length ? encode(links.values) : null]
const pageText = (row: Record<string, SQLInputValue>): string => {
  if (typeof row.bytes !== 'number' || row.linked_blocks !== null && typeof row.linked_blocks !== 'string'
    || row.linked_values !== null && typeof row.linked_values !== 'string') throw new Error('Invalid stored page links')
  return '{"blocks":' + (row.linked_blocks ?? '[]') + ',"bytes":' + row.bytes + ',"values":' + (row.linked_values ?? '[]') + '}'
}
const refBytes = (ref: string): Uint8Array => {
  if (!/^sha256:[0-9a-f]{64}$/.test(ref)) throw new Error('Invalid content reference')
  return Buffer.from(ref.slice(7), 'hex')
}
const refText = (bytes: unknown): string => {
  if (!(bytes instanceof Uint8Array) || bytes.length !== 32) throw new Error('Invalid stored content reference')
  return 'sha256:' + Buffer.from(bytes).toString('hex')
}

// One query set per physical database, whether private or shared. Namespace
// parameters belong to the storage adapter; History records remain unchanged.
export class SqliteRecords {
  readonly #db: DatabaseSync
  readonly #scoped: boolean
  readonly #queries = new Map<string, StatementSync>()

  constructor(db: DatabaseSync, scoped = false) {this.#db = db; this.#scoped = scoped}

  #statement(sql: string): StatementSync {
    let query = this.#queries.get(sql)
    if (!query) {query = this.#db.prepare(sql); this.#queries.set(sql, query)}
    return query
  }

  #where(condition = ''): string {
    return this.#scoped ? 'WHERE namespace = ?' + (condition ? ' AND ' + condition : '') : condition ? 'WHERE ' + condition : ''
  }

  #args(namespace: string, ...args: SQLInputValue[]): SQLInputValue[] {return this.#scoped ? [namespace, ...args] : args}

  get(namespace: string, locations: readonly ContentLocation[]): readonly (string | undefined)[] {
    validateReadBatch(locations)
    const query = this.#statement('SELECT body FROM blocks ' + this.#where('sequence = ? AND ref = ?'))
    return locations.map(({ref, sequence}) => {
      const row = query.get(...this.#args(namespace, sequence, refBytes(ref)))
      if (!row) return undefined
      if (typeof row.body !== 'string') throw new Error('Invalid stored value')
      return row.body
    })
  }

  // Complete records, page bodies included: what copying or exporting a journal reads.
  page(namespace: string, after: number): readonly StoreRecord[] {
    return this.#page(namespace, after, 'body')
  }

  // Journal entries: envelopes with their pages' links, without bodies. Opening
  // a History reads these; a body is read and verified only with its value.
  entries(namespace: string, after: number, limit = 512): readonly StoreRecord[] {
    return this.#page(namespace, after, 'links', limit)
  }

  #page(namespace: string, after: number, part: 'body' | 'links', limit = 512): readonly StoreRecord[] {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 512) throw new Error('Invalid journal page limit')
    const rows = this.#statement('SELECT sequence, envelope FROM commits ' + this.#where('sequence > ?') + ' ORDER BY sequence LIMIT ?')
      .all(...this.#args(namespace, after, limit))
    if (!rows.length) return []
    const pages = new Map<number, {ref: string; links: string}[]>()
    const columns = part === 'body' ? 'body' : 'bytes, linked_blocks, linked_values'
    const blocks = this.#statement(`SELECT sequence, ref, ${columns} FROM blocks ` + this.#where('sequence > ? AND sequence <= ?') + ' ORDER BY sequence, ref')
    for (const block of blocks.iterate(...this.#args(namespace, after, rows.at(-1)!.sequence as number))) {
      if (typeof block.sequence !== 'number' || part === 'body' && typeof block.body !== 'string') throw new Error('Invalid stored content block')
      const page = {ref: refText(block.ref), links: part === 'body' ? block.body as string : pageText(block)}, list = pages.get(block.sequence)
      if (list) list.push(page); else pages.set(block.sequence, [page])
    }
    const result: StoreRecord[] = []
    let bytes = 0
    for (const row of rows) {
      if (typeof row.sequence !== 'number' || typeof row.envelope !== 'string') throw new Error('Invalid journal sequence')
      // Rows hold canonical encodings ordered by reference, so either form is
      // the concatenation of the stored parts.
      const record = journalEntry(row.envelope, pages.get(row.sequence) ?? []), size = Buffer.byteLength(record)
      if (result.length && bytes + size > 1_048_576) break
      result.push({sequence: row.sequence, record}); bytes += size
    }
    return result
  }

  boundaries(namespace: string): readonly StoreBoundary[] {
    const where = this.#where()
    return this.#statement(`SELECT sequence, envelope -> '$.commit' AS commit_json, envelope ->> '$.hash' AS hash FROM commits ${where}
      ${where ? 'AND' : 'WHERE'} (sequence = (SELECT MIN(sequence) FROM commits ${where}) OR sequence = (SELECT MAX(sequence) FROM commits ${where}))
      ORDER BY sequence`).all(...this.#args(namespace), ...this.#args(namespace), ...this.#args(namespace)).map(row => {
        if (typeof row.sequence !== 'number' || typeof row.commit_json !== 'string' || typeof row.hash !== 'string')
          throw new Error('Invalid journal boundary')
        return {sequence: row.sequence, commit: row.commit_json, hash: row.hash}
      })
  }

  insert(namespace: string, sequence: number, record: string): void {
    const {commit, envelope, pages} = journalParts(record)
    if (commit.sequence !== sequence) throw new Error('Invalid journal sequence')
    const columns = this.#scoped ? 'namespace, ' : '', parameter = this.#scoped ? '?, ' : ''
    this.#statement(`INSERT INTO commits(${columns}sequence, envelope) VALUES (${parameter}?, ?)`).run(...this.#args(namespace, sequence, envelope))
    const block = this.#statement(`INSERT INTO blocks(${columns}sequence, ref, bytes, linked_blocks, linked_values, body) VALUES (${parameter}?, ?, ?, ?, ?, ?)`)
    for (const page of pages) block.run(...this.#args(namespace, sequence, refBytes(page.ref), ...pageColumns(page.links), page.body))
  }

  next(namespace: string): number {
    return Number(this.#statement('SELECT COALESCE(MAX(sequence) + 1, 0) AS next FROM commits ' + this.#where()).get(...this.#args(namespace))!.next)
  }

  checkpoint(namespace: string, key: string, value?: Json): Readonly<{head: string; machineId: string; value: Json}> | undefined {
    if (!this.#scoped || !/^[a-z][a-z0-9-]{0,63}$/.test(key)) throw new Error('Checkpoint requires a shared journal and bounded key')
    if (value !== undefined) this.transaction(() => {
      if (value === null) {
        this.#statement('DELETE FROM checkpoints WHERE namespace = ? AND key = ?').run(namespace, key)
        return
      }
      const head = this.boundaries(namespace).at(-1)?.hash
      if (!head) throw new Error('Checkpoint requires committed history')
      const text = encode({value, checksum: address({head, value})})
      if (Buffer.byteLength(text) > 16384) throw new Error('Checkpoint exceeds 16 KiB')
      this.#statement(`INSERT INTO checkpoints(namespace, key, head, value) VALUES (?, ?, ?, ?)
        ON CONFLICT(namespace, key) DO UPDATE SET head=excluded.head, value=excluded.value`).run(namespace, key, head, text)
    })
    const row = this.#statement(`SELECT c.head, c.value, h.envelope -> '$.commit' AS commit_json FROM checkpoints c JOIN commits h
      ON h.namespace=c.namespace AND h.sequence=(SELECT MAX(sequence) FROM commits WHERE namespace=c.namespace)
      AND h.envelope ->> '$.hash'=c.head WHERE c.namespace=? AND c.key=?`).get(namespace, key)
    if (!row || typeof row.head !== 'string' || typeof row.value !== 'string' || typeof row.commit_json !== 'string') return
    let document: Json, commit: Json
    try {document = parse(row.value); commit = parse(row.commit_json)} catch {return}
    if (!isObject(commit) || typeof commit.machineId !== 'string' || address(commit) !== row.head) return
    if (!isObject(document) || !hasKeys(document, ['value', 'checksum']) || document.checksum !== address({head: row.head, value: document.value!})) return
    return {head: row.head, machineId: commit.machineId, value: document.value!}
  }

  loadSnapshot(namespace: string): Readonly<{revision: number; head: string; bytes: Uint8Array}> | undefined {
    const row = this.#statement('SELECT revision, head, body FROM snapshots ' + this.#where()).get(...this.#args(namespace))
    if (!row) return undefined
    if (!Number.isSafeInteger(row.revision) || (row.revision as number) < 1 || !(row.body instanceof Uint8Array)) throw new Error('Invalid stored snapshot')
    const head = refText(row.head), commit = this.#statement("SELECT envelope ->> '$.hash' AS hash FROM commits " + this.#where('sequence = ?'))
      .get(...this.#args(namespace, (row.revision as number) - 1))
    return commit?.hash === head ? {revision: row.revision as number, head, bytes: row.body} : undefined
  }

  saveSnapshot(namespace: string, revision: number, head: string, bytes: Uint8Array): void {
    if (!Number.isSafeInteger(revision) || revision < 1 || !(bytes instanceof Uint8Array)) throw new Error('Invalid snapshot')
    this.transaction(() => {
      const commit = this.#statement("SELECT envelope ->> '$.hash' AS hash FROM commits " + this.#where('sequence = ?')).get(...this.#args(namespace, revision - 1))
      if (commit?.hash !== head) throw new Error('Snapshot head is not the commit before its revision')
      this.#statement('DELETE FROM snapshots ' + this.#where()).run(...this.#args(namespace))
      this.#statement(`INSERT INTO snapshots(${this.#scoped ? 'namespace, ' : ''}revision, head, body) VALUES (${this.#scoped ? '?, ' : ''}?, ?, ?)`)
        .run(...this.#args(namespace, revision, refBytes(head), bytes))
    })
  }

  invalidateCheckpoints(namespace: string): void {
    if (!this.#scoped) throw new Error('Checkpoint requires a shared journal')
    this.#statement('DELETE FROM checkpoints WHERE namespace = ?').run(namespace)
  }

  transaction(write: () => void): void {
    const grouped = this.#db.isTransaction
    this.#db.exec(grouped ? 'SAVEPOINT berry_operation' : 'BEGIN EXCLUSIVE')
    try {write(); this.#db.exec(grouped ? 'RELEASE berry_operation' : 'COMMIT')}
    catch (error) {
      if (this.#db.isTransaction) this.#db.exec(grouped ? 'ROLLBACK TO berry_operation; RELEASE berry_operation' : 'ROLLBACK')
      throw error
    }
  }

  initialize(namespace: string, records: readonly StoreRecord[]): void {
    if (!records.length || records.some((item, index) => !Number.isSafeInteger(item.sequence) || item.sequence < 0
      || index > 0 && item.sequence !== records[index - 1]!.sequence + 1)) throw new Error('Invalid journal sequence')
    this.transaction(() => {
      if (this.boundaries(namespace).length) throw new Error('History restoration requires empty storage')
      for (const item of records) this.insert(namespace, item.sequence, item.record)
    })
  }

  append(namespace: string, sequence: number, record: string): void {
    this.transaction(() => {
      if (this.next(namespace) !== sequence) throw new Error('Stale store sequence')
      this.insert(namespace, sequence, record)
    })
  }

  erase(namespace: string): void {
    if (!this.#scoped) throw new Error('Private history replacement requires its original file owner')
    this.invalidateCheckpoints(namespace)
    this.#statement('DELETE FROM snapshots WHERE namespace = ?').run(namespace)
    this.#statement('DELETE FROM blocks WHERE namespace = ?').run(namespace)
    this.#statement('DELETE FROM commits WHERE namespace = ?').run(namespace)
  }
}
