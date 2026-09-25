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
