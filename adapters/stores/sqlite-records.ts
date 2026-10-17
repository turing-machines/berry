import {type DatabaseSync, type StatementSync, type SQLInputValue} from 'node:sqlite'
import {validateReadBatch, type ContentLocation, type StoreBoundary, type StoreRecord} from '../../machine/history/store.ts'
import {readRecord} from '../../machine/history/record.ts'
import {address, encode, parse, type Json} from '../../machine/memory/value.ts'
import {hasKeys, isObject} from '../../utils/object.ts'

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
    const query = this.#statement('SELECT value FROM blocks ' + this.#where('ref = ? AND sequence = ?'))
    return locations.map(({ref, sequence}) => {
      const row = query.get(...this.#args(namespace, ref, sequence))
      if (!row) return undefined
      if (typeof row.value !== 'string') throw new Error('Invalid stored value')
      return row.value
    })
  }

  page(namespace: string, after: number): readonly StoreRecord[] {
    const result: StoreRecord[] = []
    let bytes = 0
    const rows = this.#statement("SELECT sequence, record, record ->> '$.commit.sequence' AS recorded_sequence FROM commits "
      + this.#where('sequence > ?') + ' ORDER BY sequence LIMIT 128').all(...this.#args(namespace, after))
    if (!rows.length) return result
    // One range read for the page's content: a query per record cost about
    // two thirds of reopening a History of a few hundred records.
    const pages = new Map<number, string[]>()
    const blocks = this.#statement('SELECT sequence, ref, value FROM blocks ' + this.#where('sequence > ? AND sequence <= ?') + ' ORDER BY sequence, ref')
    for (const block of blocks.iterate(...this.#args(namespace, after, rows.at(-1)!.sequence as number))) {
      if (typeof block.sequence !== 'number' || typeof block.ref !== 'string' || typeof block.value !== 'string') throw new Error('Invalid stored content block')
      const list = pages.get(block.sequence)
      if (list) list.push(JSON.stringify(block.ref) + ':' + block.value)
      else pages.set(block.sequence, [JSON.stringify(block.ref) + ':' + block.value])
    }
    for (const row of rows) {
      if (typeof row.sequence !== 'number' || typeof row.record !== 'string' || row.recorded_sequence !== row.sequence)
        throw new Error('Invalid journal sequence')
      if (!row.record.startsWith('{"checksum":')) throw new Error('Invalid journal record')
      // insert stores each record and page as its canonical encoding, and
      // "blocks" orders before "checksum": the complete canonical record is
      // their concatenation. History verifies that text and its checksum.
      const record = '{"blocks":{' + (pages.get(row.sequence) ?? []).join(',') + '},' + row.record.slice(1), size = Buffer.byteLength(record)
      if (result.length && bytes + size > 1_048_576) break
      result.push({sequence: row.sequence, record}); bytes += size
    }
    return result
  }

  boundaries(namespace: string): readonly StoreBoundary[] {
    const where = this.#where()
    return this.#statement(`SELECT sequence, record -> '$.commit' AS commit_json, record ->> '$.hash' AS hash FROM commits ${where}
      ${where ? 'AND' : 'WHERE'} (sequence = (SELECT MIN(sequence) FROM commits ${where}) OR sequence = (SELECT MAX(sequence) FROM commits ${where}))
      ORDER BY sequence`).all(...this.#args(namespace), ...this.#args(namespace), ...this.#args(namespace)).map(row => {
        if (typeof row.sequence !== 'number' || typeof row.commit_json !== 'string' || typeof row.hash !== 'string')
          throw new Error('Invalid journal boundary')
        return {sequence: row.sequence, commit: row.commit_json, hash: row.hash}
      })
  }

  insert(namespace: string, sequence: number, record: string): void {
    const {blocks, ...value} = readRecord(record)
    const columns = this.#scoped ? 'namespace, ' : '', parameter = this.#scoped ? '?, ' : ''
    this.#statement(`INSERT INTO commits(${columns}sequence, record) VALUES (${parameter}?, ?)`)
      .run(...this.#args(namespace, sequence, encode(value)))
    const block = this.#statement(`INSERT INTO blocks(${columns}ref, sequence, value) VALUES (${parameter}?, ?, ?)`)
    for (const [ref, value] of Object.entries(blocks)) block.run(...this.#args(namespace, ref, sequence, encode(value)))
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
    const row = this.#statement(`SELECT c.head, c.value, h.record -> '$.commit' AS commit_json FROM checkpoints c JOIN commits h
      ON h.namespace=c.namespace AND h.sequence=(SELECT MAX(sequence) FROM commits WHERE namespace=c.namespace)
      AND h.record ->> '$.hash'=c.head WHERE c.namespace=? AND c.key=?`).get(namespace, key)
    if (!row || typeof row.head !== 'string' || typeof row.value !== 'string' || typeof row.commit_json !== 'string') return
    let document: Json, commit: Json
    try {document = parse(row.value); commit = parse(row.commit_json)} catch {return}
    if (!isObject(commit) || typeof commit.machineId !== 'string' || address(commit) !== row.head) return
    if (!isObject(document) || !hasKeys(document, ['value', 'checksum']) || document.checksum !== address({head: row.head, value: document.value!})) return
    return {head: row.head, machineId: commit.machineId, value: document.value!}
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
    this.#statement('DELETE FROM blocks WHERE namespace = ?').run(namespace)
    this.#statement('DELETE FROM commits WHERE namespace = ?').run(namespace)
  }
}
