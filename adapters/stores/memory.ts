import type { Store } from '../../machine/history/store.ts'

export class MemoryStore implements Store {
  readonly #records: string[]
  #next: number
  #closed = false

  constructor(records: readonly string[] = []) {
    this.#records = [...records]
    this.#next = records.length ? (JSON.parse(records.at(-1)!) as { commit: { sequence: number } }).commit.sequence + 1 : 0
  }
  read(): readonly string[] { return this.#records.slice() }
  initialize(records: readonly Readonly<{ sequence: number; record: string }>[]): void {
    if (this.#closed || this.#records.length || !records.length) throw new Error('Store initialization requires empty open storage')
    if (records.some((item, index) => !Number.isSafeInteger(item.sequence) || item.sequence < 0
      || index > 0 && item.sequence !== records[index - 1]!.sequence + 1)) throw new Error('Invalid journal sequence')
    for (const item of records) this.#records.push(item.record)
    this.#next = records.at(-1)!.sequence + 1
  }
  append(sequence: number, record: string): void {
    if (this.#closed) throw new Error('Store is closed')
    if (sequence !== this.#next) throw new Error('Stale store sequence')
    this.#records.push(record)
    this.#next++
  }
  reset(sequence: number, record: string): void {
    this.append(sequence, record)
    this.#records.splice(0, this.#records.length - 1)
  }
  close(): void { this.#closed = true }
}
