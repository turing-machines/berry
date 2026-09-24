import type { Store } from '../../machine/history/store.ts'

export class MemoryStore implements Store {
  readonly #records: string[]
  #closed = false

  constructor(records: readonly string[] = []) { this.#records = [...records] }
  read(): readonly string[] { return this.#records.slice() }
  append(sequence: number, record: string): void {
    if (this.#closed) throw new Error('Store is closed')
    if (sequence !== this.#records.length) throw new Error('Stale store sequence')
    this.#records.push(record)
  }
  close(): void { this.#closed = true }
}
