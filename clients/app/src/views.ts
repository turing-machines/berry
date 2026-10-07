import type { Storage } from './client-storage.ts'
import {readClientState} from './client-storage.ts'
import type {Service} from '../../../machine/services.ts'

// Services owns liveness; saved open preferences cannot revive a terminated
// service. An unconfirmed termination still needs a visible observation.
export function serviceHasView(service: Pick<Service, 'status'>): boolean {
  return ['starting', 'running', 'unknown'].includes(service.status)
}

type Snapshot = Readonly<{ ready: boolean; closed: readonly string[]; opened: readonly string[]; error?: string }>

// These are presentation preferences only. Launch receipts remain the source of
// instances/resources; closing a view never stops work or changes installation.
export class Views {
  readonly #storage: Storage
  readonly #key: string
  readonly #listeners = new Set<() => void>()
  #snapshot: Snapshot = {ready: false, closed: [], opened: []}
  #loading: Promise<void> | undefined
  #writes: Promise<unknown> = Promise.resolve()

  readonly #origin: string | undefined
  constructor(storage: Storage, key: string, origin?: string) { this.#storage = storage; this.#key = key; this.#origin = origin }
  snapshot = (): Snapshot => this.#snapshot
  subscribe = (listener: () => void) => { this.#listeners.add(listener); return () => { this.#listeners.delete(listener) } }
  #publish(snapshot: Snapshot) {
    this.#snapshot = snapshot
    for (const listener of this.#listeners) listener()
  }
  load(): Promise<void> {
    return this.#loading ??= (async () => {
      try {
        const text = this.#origin ? await readClientState(this.#storage, this.#key, this.#origin) : await this.#storage.read(this.#key)
        const saved: unknown = text === null ? [] : JSON.parse(text)
        // Older clients retained only closed views. Adopt that preference without
        // treating every finished historical instance as an open application.
        const value = Array.isArray(saved) ? {closed: saved, opened: []} : saved
        if (!value || typeof value !== 'object' || !('closed' in value) || !('opened' in value)
          || !Array.isArray(value.closed) || !Array.isArray(value.opened)
          || [...value.closed, ...value.opened].some(id => typeof id !== 'string')) throw new Error('Invalid saved views')
        const closed = [...new Set<string>(value.closed)]
        this.#publish({ready: true, closed, opened: [...new Set<string>(value.opened)].filter(id => !closed.includes(id))})
      } catch (error) {
        this.#publish({ready: true, closed: [], opened: [], error: error instanceof Error ? error.message : 'Could not read saved views'})
      }
    })()
  }
  open(id: string): Promise<void> { return this.#change((closed, opened) => {closed.delete(id); opened.add(id)}) }
  close(id: string): Promise<void> { return this.#change((closed, opened) => {closed.add(id); opened.delete(id)}) }
  // Discover live observations once. A later completion keeps its existing view;
  // observation cannot reopen an explicitly closed view or execute anything.
  observe(ids: readonly string[]): Promise<void> {
    return this.#change((closed, opened) => {for (const id of ids) if (!closed.has(id)) opened.add(id)})
  }
  #change(update: (closed: Set<string>, opened: Set<string>) => void): Promise<void> {
    const change = this.#writes.then(async () => {
      await this.load()
      const closed = new Set(this.#snapshot.closed), opened = new Set(this.#snapshot.opened)
      update(closed, opened)
      const value = {closed: [...closed], opened: [...opened]}
      if (JSON.stringify(value) === JSON.stringify({closed: this.#snapshot.closed, opened: this.#snapshot.opened})) return
      await this.#storage.write(this.#key, JSON.stringify(value))
      this.#publish({ready: true, ...value})
    }).catch(error => {
      this.#publish({...this.#snapshot, error: error instanceof Error ? error.message : 'Could not save views'})
    })
    this.#writes = change
    return change
  }
}
