import type { Storage } from './client-storage.ts'
import {readClientState} from './client-storage.ts'
import type {Service} from '../../../machine/services.ts'
import type {OfferReference} from './presentation.ts'

// Services owns liveness; saved open preferences cannot revive a terminated
// service. An unconfirmed termination still needs a visible observation.
export function serviceHasView(service: Pick<Service, 'status'>): boolean {
  return ['starting', 'running', 'unknown'].includes(service.status)
}

export type InterfaceChoice = {kind: 'offer'; reference: OfferReference} | {kind: 'service'; id: string} | null
export type InterfaceView = Readonly<{open: boolean; choice?: InterfaceChoice; companion?: string; companionKind?: 'execution'}>
type Snapshot = Readonly<{ ready: boolean; closed: readonly string[]; opened: readonly string[]; interfaces?: Readonly<Record<string, InterfaceView>>; error?: string }>

function readInterfaceView(value: unknown): InterfaceView {
  if (!value || typeof value !== 'object' || !('open' in value) || typeof value.open !== 'boolean') throw new Error('Invalid saved interface view')
  if ('companion' in value && (typeof value.companion !== 'string' || !value.companion || value.companion.length > 1024)) throw new Error('Invalid saved agent workspace')
  if('companionKind' in value && (value.companionKind!=='execution' || !('companion' in value)))throw new Error('Invalid saved workspace kind')
  const base = {open: value.open, ...('companion' in value ? {companion: value.companion as string} : {}),...('companionKind' in value?{companionKind:'execution' as const}:{})}
  if (!('choice' in value)) return base
  const choice = value.choice
  if (choice === null) return {...base, choice: null}
  if (!choice || typeof choice !== 'object' || !('kind' in choice)) throw new Error('Invalid saved interface choice')
  if (choice.kind === 'service' && 'id' in choice && typeof choice.id === 'string') return {...base, choice: {kind: 'service', id: choice.id}}
  if (choice.kind === 'offer' && 'reference' in choice && choice.reference && typeof choice.reference === 'object') {
    const reference = choice.reference as Record<string, unknown>
    if (['root', 'name', 'format'].every(key => typeof reference[key] === 'string')
      && ['instanceId', 'target', 'selectionId'].every(key => reference[key] === undefined || typeof reference[key] === 'string')
      && (reference.scope === undefined || reference.scope === 'instance'))
      return {...base, choice: {kind: 'offer', reference: reference as OfferReference}}
  }
  throw new Error('Invalid saved interface choice')
}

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
        let interfaces: Record<string, InterfaceView> | undefined
        if ('interfaces' in value) {
          if (!value.interfaces || typeof value.interfaces !== 'object' || Array.isArray(value.interfaces)) throw new Error('Invalid saved interfaces')
          interfaces = Object.fromEntries(Object.entries(value.interfaces).map(([id, view]) => [id, readInterfaceView(view)]))
        }
        this.#publish({ready: true, closed, opened: [...new Set<string>(value.opened)].filter(id => !closed.includes(id)), ...(interfaces ? {interfaces} : {})})
      } catch (error) {
        this.#publish({ready: true, closed: [], opened: [], error: error instanceof Error ? error.message : 'Could not read saved views'})
      }
    })()
  }
  open(id: string): Promise<void> { return this.#change((closed, opened) => {closed.delete(id); opened.add(id)}) }
  close(id: string): Promise<void> { return this.#change((closed, opened) => {closed.add(id); opened.delete(id)}) }
  interface(id: string, view: InterfaceView): Promise<void> { return this.#change(() => {}, {id, view: readInterfaceView(view)}) }
  // Discover live observations once. A later completion keeps its existing view;
  // observation cannot reopen an explicitly closed view or execute anything.
  observe(ids: readonly string[]): Promise<void> {
    return this.#change((closed, opened) => {for (const id of ids) if (!closed.has(id)) opened.add(id)})
  }
  #change(update: (closed: Set<string>, opened: Set<string>) => void, selected?: {id: string; view: InterfaceView}): Promise<void> {
    const change = this.#writes.then(async () => {
      await this.load()
      const closed = new Set(this.#snapshot.closed), opened = new Set(this.#snapshot.opened)
      update(closed, opened)
      const interfaces = selected ? {...this.#snapshot.interfaces, [selected.id]: selected.view} : this.#snapshot.interfaces
      const value = {closed: [...closed], opened: [...opened], ...(interfaces ? {interfaces} : {})}
      if (JSON.stringify(value) === JSON.stringify({closed: this.#snapshot.closed, opened: this.#snapshot.opened,
        ...(this.#snapshot.interfaces ? {interfaces: this.#snapshot.interfaces} : {})})) return
      await this.#storage.write(this.#key, JSON.stringify(value))
      this.#publish({ready: true, ...value})
    }).catch(error => {
      this.#publish({...this.#snapshot, error: error instanceof Error ? error.message : 'Could not save views'})
    })
    this.#writes = change
    return change
  }
}
