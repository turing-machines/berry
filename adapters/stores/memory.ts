import {validateReadBatch, type Store, type ContentLocation, type Snapshot} from '../../machine/history/store.ts'
import { encode, type Json } from '../../machine/memory/value.ts'
import {journalEntry, journalParts, pageLinks} from '../../machine/history/record.ts'

export class MemoryStore implements Store {
  readonly #records: string[]
  #next: number
  #closed = false
  #snapshot: Snapshot | undefined

  constructor(records: readonly string[] = []) {
    this.#records = [...records]
    this.#next = records.length ? (JSON.parse(records.at(-1)!) as { commit: { sequence: number } }).commit.sequence + 1 : 0
  }
  async *read(): AsyncIterable<string> { yield* this.#records.slice() }
  async *entries(after = -1, limit = Infinity): AsyncIterable<string> {
    const first = this.#next - this.#records.length
    for (const record of this.#records.slice(Math.max(0, after + 1 - first)).slice(0, limit)) {
      const {envelope, pages} = journalParts(record)
      yield journalEntry(envelope, pages.map(({ref, links}) => ({ref, links: pageLinks(links)})))
    }
  }
  async get(locations: readonly ContentLocation[]): Promise<readonly (string | undefined)[]> {
    if (this.#closed) throw new Error('Store is closed')
    validateReadBatch(locations)
    const records = new Map<number, Record<string, Json>>()
    return locations.map(({sequence, ref}) => {
      let values = records.get(sequence)
      if (!values) {
        const record = this.#records[sequence - (this.#next - this.#records.length)]
        if (record === undefined) return undefined
        values = (JSON.parse(record) as {blocks: Record<string, Json>}).blocks
        records.set(sequence, values)
      }
      return Object.hasOwn(values, ref) ? encode(values[ref]) : undefined
    })
  }
  async initialize(records: readonly Readonly<{ sequence: number; record: string }>[]): Promise<void> {
    if (this.#closed || this.#records.length || !records.length) throw new Error('Store initialization requires empty open storage')
    if (records.some((item, index) => !Number.isSafeInteger(item.sequence) || item.sequence < 0
      || index > 0 && item.sequence !== records[index - 1]!.sequence + 1)) throw new Error('Invalid journal sequence')
    for (const item of records) this.#records.push(item.record)
    this.#next = records.at(-1)!.sequence + 1
  }
  async append(sequence: number, record: string): Promise<void> {
    if (this.#closed) throw new Error('Store is closed')
    if (sequence !== this.#next) throw new Error('Stale store sequence')
    this.#records.push(record)
    this.#next++
  }
  async reset(sequence: number, record: string, retained: readonly Readonly<{sequence: number; record: string}>[] = []): Promise<void> {
    await this.append(sequence, record)
    this.#records.splice(0, this.#records.length - 1)
    for (const item of retained) await this.append(item.sequence, item.record)
  }
  async loadSnapshot(): Promise<Snapshot | undefined> {
    const snapshot = this.#snapshot
    return snapshot && this.#head(snapshot.revision) === snapshot.head ? snapshot : undefined
  }
  async saveSnapshot(snapshot: Snapshot): Promise<void> {
    if (this.#closed) throw new Error('Store is closed')
    if (this.#head(snapshot.revision) !== snapshot.head) throw new Error('Snapshot head is not the commit before its revision')
    this.#snapshot = {...snapshot, bytes: snapshot.bytes.slice()}
  }
  #head(revision: number): string | undefined {
    const record = this.#records[revision - 1 - (this.#next - this.#records.length)]
    return record === undefined ? undefined : (JSON.parse(record) as {hash: string}).hash
  }
  async close(): Promise<void> { this.#closed = true }
}
