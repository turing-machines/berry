import type {Storage} from '../../shared/storage.ts'
import {ObservableState, snapshot} from '../../shared/state.ts'
import {readClientState} from './client-storage.ts'
import type {Service} from '../../../machine/services.ts'
import type {OfferReference} from './presentation.ts'
import {serviceRecipient, type ServiceView} from '../../../server/presentation.ts'
import type {Instance} from '../../../server/protocol.ts'

// Services owns liveness; saved open preferences cannot revive a terminated
// service. An unconfirmed termination still needs a visible observation.
export function serviceHasView(service: Pick<Service, 'status'>): boolean {
  return ['starting', 'running', 'unknown'].includes(service.status)
}

// A site joins the taskbar by itself only when it is meant to stay: not an
// agent's temporary test copy (restore: false), and, when it answers for an
// agent, only once that agent is installed. Until then it is work in progress:
// a failed build left its half-made site in the taskbar beside "Nothing was installed".
export function serviceJoins(service: ServiceView, installed: ReadonlySet<string>): boolean {
  const agent = serviceRecipient(service)
  return !service.instanceId && service.restore !== false && serviceHasView(service) && (agent === undefined || installed.has(agent))
}

// A conversation joins the taskbar by itself unless another conversation's work
// opened it: that work stays with the conversation that handed it over, whose
// reference opens it, and the person opening it is what puts it in the taskbar.
export function instanceJoins(instance: Pick<Instance, 'opening'>): boolean {
  return instance.opening !== 'message'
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
export class Views extends ObservableState<Snapshot> {
  readonly #storage: Storage
  readonly #key: string
  #loading: Promise<void> | undefined
  #writes: Promise<unknown> = Promise.resolve()

  readonly #origin: string | undefined
  constructor(storage: Storage, key: string, origin?: string) { super({ready: false, closed: [], opened: []}); this.#storage = storage; this.#key = key; this.#origin = origin }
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
        this.replace({ready: true, closed, opened: [...new Set<string>(value.opened)].filter(id => !closed.includes(id)), ...(interfaces ? {interfaces} : {})})
      } catch (error) {
        this.replace({ready: true, closed: [], opened: [], error: error instanceof Error ? error.message : 'Could not read saved views'})
      }
    })()
  }
  open(id: string): Promise<void> { return this.#change((closed, opened) => {closed.delete(id); opened.add(id)}) }
  close(id: string): Promise<void> { return this.#change((closed, opened) => {closed.add(id); opened.delete(id)}) }
  interface(id: string, view: InterfaceView): Promise<void> { return this.#change(() => {}, {id, view: snapshot(readInterfaceView(view))}) }
  // Discover live observations once. A later completion keeps its existing view;
  // observation cannot reopen an explicitly closed view or execute anything.
  observe(ids: readonly string[]): Promise<void> {
    const captured = [...ids]
    return this.#change((closed, opened) => {for (const id of captured) if (!closed.has(id)) opened.add(id)})
  }
  #change(update: (closed: Set<string>, opened: Set<string>) => void, selected?: {id: string; view: InterfaceView}): Promise<void> {
    const change = this.#writes.then(async () => {
      await this.load()
      const closed = new Set(this.state.closed), opened = new Set(this.state.opened)
      update(closed, opened)
      const interfaces = selected ? {...this.state.interfaces, [selected.id]: selected.view} : this.state.interfaces
      const value = {closed: [...closed], opened: [...opened], ...(interfaces ? {interfaces} : {})}
      if (JSON.stringify(value) === JSON.stringify({closed: this.state.closed, opened: this.state.opened,
        ...(this.state.interfaces ? {interfaces: this.state.interfaces} : {})})) return
      await this.#storage.write(this.#key, JSON.stringify(value))
      this.replace({ready: true, ...value})
    }).catch(error => {
      this.replace({...this.state, error: error instanceof Error ? error.message : 'Could not save views'})
    })
    this.#writes = change
    return change
  }
}
