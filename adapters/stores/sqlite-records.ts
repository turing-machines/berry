import {type DatabaseSync, type StatementSync, type SQLInputValue} from 'node:sqlite'
import {validateReadBatch, type ContentLocation, type StoreBoundary, type StoreRecord} from '../../machine/history/store.ts'
import {readRecord} from '../../machine/history/record.ts'
import {encode, parse} from '../../machine/memory/value.ts'
import {hasKeys} from '../../utils/object.ts'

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
    const read = this.#statement("SELECT sequence, record, record ->> '$.commit.sequence' AS recorded_sequence FROM commits "
      + this.#where('sequence > ?') + ' ORDER BY sequence LIMIT 128')
    const blocks = this.#statement('SELECT ref, value FROM blocks ' + this.#where('sequence = ?') + ' ORDER BY ref')
    for (const row of read.iterate(...this.#args(namespace, after))) {
      if (typeof row.sequence !== 'number' || typeof row.record !== 'string' || row.recorded_sequence !== row.sequence)
        throw new Error('Invalid journal sequence')
      const value = parse(row.record)
      if (!value || typeof value !== 'object' || Array.isArray(value) || !hasKeys(value, ['checksum', 'commit', 'hash', 'values']))
        throw new Error('Invalid journal record')
      const pages = Object.fromEntries(blocks.all(...this.#args(namespace, row.sequence)).map(block => {
        if (typeof block.ref !== 'string' || typeof block.value !== 'string') throw new Error('Invalid stored content block')
        return [block.ref, parse(block.value)]
      }))
      const record = encode({...value, blocks: pages}), size = Buffer.byteLength(record)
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
    this.#statement('DELETE FROM blocks WHERE namespace = ?').run(namespace)
    this.#statement('DELETE FROM commits WHERE namespace = ?').run(namespace)
  }
}
