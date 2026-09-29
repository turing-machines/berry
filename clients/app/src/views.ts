import type { Storage } from './conversation.ts'

type Snapshot = Readonly<{ ready: boolean; closed: readonly string[]; error?: string }>

// These are presentation preferences only. Launch receipts remain the source of
// instances/resources; closing a view never stops work or changes installation.
export class Views {
  readonly #storage: Storage
  readonly #key: string
  readonly #listeners = new Set<() => void>()
  #snapshot: Snapshot = {ready: false, closed: []}
  #loading: Promise<void> | undefined
  #writes: Promise<unknown> = Promise.resolve()

  constructor(storage: Storage, key: string) { this.#storage = storage; this.#key = key }
  snapshot = (): Snapshot => this.#snapshot
  subscribe = (listener: () => void) => { this.#listeners.add(listener); return () => { this.#listeners.delete(listener) } }
  #publish(snapshot: Snapshot) {
    this.#snapshot = snapshot
    for (const listener of this.#listeners) listener()
  }
  load(): Promise<void> {
    return this.#loading ??= (async () => {
      try {
        const text = await this.#storage.read(this.#key), closed: unknown = text === null ? [] : JSON.parse(text)
        if (!Array.isArray(closed) || closed.some(id => typeof id !== 'string')) throw new Error('Invalid saved views')
        this.#publish({ready: true, closed: [...new Set(closed)]})
      } catch (error) {
        this.#publish({ready: true, closed: [], error: error instanceof Error ? error.message : 'Could not read saved views'})
      }
    })()
  }
  open(id: string): Promise<void> { return this.#change(id, false) }
  close(id: string): Promise<void> { return this.#change(id, true) }
  #change(id: string, hide: boolean): Promise<void> {
    const change = this.#writes.then(async () => {
      await this.load()
      const closed = new Set(this.#snapshot.closed)
      if (hide) closed.add(id)
      else closed.delete(id)
      await this.#storage.write(this.#key, JSON.stringify([...closed]))
      this.#publish({ready: true, closed: [...closed]})
    }).catch(error => {
      this.#publish({...this.#snapshot, error: error instanceof Error ? error.message : 'Could not save views'})
    })
    this.#writes = change
    return change
  }
}
