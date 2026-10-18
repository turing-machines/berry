import type {Storage} from '../../shared/storage.ts'
import {ObservableState, snapshot} from '../../shared/state.ts'
import type {Service} from '../../../machine/services.ts'
import {threadAttention, type Attention, type OfferReference} from './presentation.ts'
import {serviceRecipient, type ServiceView} from '../../../server/presentation.ts'
import type {Session} from '../../../server/protocol.ts'

// Services owns liveness; saved open preferences cannot revive a terminated
// service. An unconfirmed termination still needs a visible observation.
export function serviceHasView(service: Pick<Service, 'status'>): boolean {
  return ['starting', 'running', 'unknown'].includes(service.status)
}

// A site joins the taskbar by itself only when it is meant to stay: a service,
// not a temporary use of one session, and, when it answers for an agent, only
// once that agent is installed. Until then it is work in progress: a failed
// build left its half-made site in the taskbar beside "Nothing was installed".
export function serviceJoins(service: ServiceView, installed: ReadonlySet<string>): boolean {
  const agent = serviceRecipient(service)
  return !service.sessionId && !service.temporary && serviceHasView(service) && (agent === undefined || installed.has(agent))
}

// A session joins the taskbar by itself unless another session's work opened
// it: that work stays with the conversation that delegated it, whose card opens
// it, and the person opening it is what puts it in the taskbar.
export function sessionJoins(session: Pick<Session, 'opening'>): boolean {
  return session.opening !== 'delegation'
}

// An open session whose work stopped after the person last looked at it, while
// they look elsewhere, asks for them; looking at it again clears that.
export function unseenAttention(item: Session, seen: Readonly<Record<string, number>> | undefined, watched: ReadonlySet<string>): Attention | undefined {
  const revision = seen?.[item.id]
  return watched.has(item.id) || revision === undefined || item.revision <= revision ? undefined : threadAttention(item)
}

// An open session's first observation is its baseline. A watched session is
// seen as it stands once its work stops; running work records nothing.
export function seenRevisions(items: readonly Session[], seen: Readonly<Record<string, number>> | undefined, watched: ReadonlySet<string>): Record<string, number> {
  const next: Record<string, number> = {}
  for (const item of items) {
    const revision = seen?.[item.id]
    if (revision === undefined || watched.has(item.id) && revision !== item.revision && threadAttention(item)) next[item.id] = item.revision
  }
  return next
}

export type InterfaceChoice = {kind: 'offer'; reference: OfferReference} | {kind: 'service'; id: string} | null
// The companion is the thread, or the technical execution, shown beside the
// conversation; a companion without a kind is a thread. Activity marks its
// account of work shown beside it instead.
export type InterfaceView = Readonly<{open: boolean; choice?: InterfaceChoice; companion?: string; companionKind?: 'execution'; activity?: true}>
// A workspace's pane as the person left it: its file tree shown or hidden, the
// folders opened in it, the files open as tabs, and the tab in front.
export type WorkspaceLayout = Readonly<{files: boolean; expanded: readonly string[]; tabs: readonly string[]; selected?: string}>
// Seen is the History revision of an open agent that the person last looked at.
type Saved = Readonly<{closed: readonly string[]; opened: readonly string[]; interfaces?: Readonly<Record<string, InterfaceView>>; seen?: Readonly<Record<string, number>>
  workspaces?: Readonly<Record<string, WorkspaceLayout>>}>
type Snapshot = Saved & Readonly<{ready: boolean; error?: string}>

function readInterfaceView(value: unknown): InterfaceView {
  if (!value || typeof value !== 'object' || !('open' in value) || typeof value.open !== 'boolean') throw new Error('Invalid saved interface view')
  if ('companion' in value && (typeof value.companion !== 'string' || !value.companion || value.companion.length > 1024)) throw new Error('Invalid saved agent workspace')
  if('companionKind' in value && (value.companionKind!=='execution' || !('companion' in value)))throw new Error('Invalid saved workspace kind')
  if ('activity' in value && value.activity !== true) throw new Error('Invalid saved activity view')
  const base = {open: value.open, ...('companion' in value ? {companion: value.companion as string} : {}),...('companionKind' in value?{companionKind:'execution' as const}:{}),
    ...('activity' in value ? {activity: true as const} : {})}
  if (!('choice' in value)) return base
  const choice = value.choice
  if (choice === null) return {...base, choice: null}
  if (!choice || typeof choice !== 'object' || !('kind' in choice)) throw new Error('Invalid saved interface choice')
  if (choice.kind === 'service' && 'id' in choice && typeof choice.id === 'string') return {...base, choice: {kind: 'service', id: choice.id}}
  if (choice.kind === 'offer' && 'reference' in choice && choice.reference && typeof choice.reference === 'object') {
    const reference = choice.reference as Record<string, unknown>
    if (['root', 'name', 'format'].every(key => typeof reference[key] === 'string')
      && ['sessionId', 'target', 'selectionId'].every(key => reference[key] === undefined || typeof reference[key] === 'string')
      && (reference.scope === undefined || reference.scope === 'session'))
      return {...base, choice: {kind: 'offer', reference: reference as OfferReference}}
  }
  throw new Error('Invalid saved interface choice')
}

// A view's client state on a machine lives in one scope: the machine, its
// generation and the view. Another machine, or the same machine after a reset,
// starts from nothing; nothing is cleared by hand.
export const viewScope = (machineId: string, generation: number, viewId: string): string => `${machineId}/${generation}/${viewId}`
// Under a machine only its connected generation's scope lives: anything else
// stored for that machine is never read again and goes once it is connected.
export async function retireGenerations(storage: Storage, machineId: string, generation: number): Promise<void> {
  if (!storage.keys || !storage.remove) return
  for (const key of await storage.keys()) {
    const [machine, scope] = key.split('/')
    if (machine === machineId && scope !== String(generation)) await storage.remove(key)
  }
}

const paths = (value: unknown, limit: number) => Array.isArray(value) && value.length <= limit && value.every(path => typeof path === 'string' && path.length > 0 && path.length <= 4096)
function readWorkspaceLayout(value: unknown): WorkspaceLayout {
  if (!value || typeof value !== 'object' || !('files' in value) || typeof value.files !== 'boolean' || !('expanded' in value) || !paths(value.expanded, 512)
    || !('tabs' in value) || !paths(value.tabs, 64) || 'selected' in value && (typeof value.selected !== 'string' || value.selected.length > 4096))
    throw new Error('Invalid saved workspace layout')
  return {files: value.files, expanded: [...value.expanded as string[]], tabs: [...value.tabs as string[]], ...('selected' in value ? {selected: value.selected as string} : {})}
}

// These are presentation preferences only. Launch receipts remain the source of
// sessions/resources; closing a view never stops work or changes installation.
export class Views extends ObservableState<Snapshot> {
  readonly #storage: Storage
  readonly #key: string
  #loading: Promise<void> | undefined
  #writes: Promise<unknown> = Promise.resolve()

  constructor(storage: Storage, scope: string) { super({ready: false, closed: [], opened: []}); this.#storage = storage; this.#key = `${scope}/views` }
  load(): Promise<void> {
    return this.#loading ??= (async () => {
      try {
        const text = await this.#storage.read(this.#key)
        const value: unknown = text === null ? {closed: [], opened: []} : JSON.parse(text)
        if (!value || typeof value !== 'object' || !('closed' in value) || !('opened' in value)
          || !Array.isArray(value.closed) || !Array.isArray(value.opened)
          || [...value.closed, ...value.opened].some(id => typeof id !== 'string')) throw new Error('Invalid saved views')
        const closed = [...new Set<string>(value.closed)]
        let interfaces: Record<string, InterfaceView> | undefined
        if ('interfaces' in value) {
          if (!value.interfaces || typeof value.interfaces !== 'object' || Array.isArray(value.interfaces)) throw new Error('Invalid saved interfaces')
          interfaces = Object.fromEntries(Object.entries(value.interfaces).map(([id, view]) => [id, readInterfaceView(view)]))
        }
        let workspaces: Record<string, WorkspaceLayout> | undefined
        if ('workspaces' in value) {
          if (!value.workspaces || typeof value.workspaces !== 'object' || Array.isArray(value.workspaces)) throw new Error('Invalid saved workspaces')
          workspaces = Object.fromEntries(Object.entries(value.workspaces).map(([id, layout]) => [id, readWorkspaceLayout(layout)]))
        }
        let seen: Record<string, number> | undefined
        if ('seen' in value) {
          if (!value.seen || typeof value.seen !== 'object' || Array.isArray(value.seen)
            || Object.values(value.seen).some(revision => !Number.isSafeInteger(revision) || revision < 0)) throw new Error('Invalid saved seen revisions')
          seen = {...value.seen as Record<string, number>}
        }
        this.replace({ready: true, closed, opened: [...new Set<string>(value.opened)].filter(id => !closed.includes(id)),
          ...(interfaces ? {interfaces} : {}), ...(seen ? {seen} : {}), ...(workspaces ? {workspaces} : {})})
      } catch (error) {
        this.replace({ready: true, closed: [], opened: [], error: error instanceof Error ? error.message : 'Could not read saved views'})
      }
    })()
  }
  open(id: string): Promise<void> { return this.#change(value => ({...value, closed: value.closed.filter(item => item !== id), opened: [...new Set([...value.opened, id])]})) }
  // A closed view forgets what was seen in it; opening it again starts afresh.
  close(id: string): Promise<void> {
    return this.#change(({seen, ...value}) => {
      const {[id]: _closed, ...rest} = seen ?? {}
      return {...value, closed: [...new Set([...value.closed, id])], opened: value.opened.filter(item => item !== id), ...(seen ? {seen: rest} : {})}
    })
  }
  interface(id: string, view: InterfaceView): Promise<void> {
    const captured = snapshot(readInterfaceView(view))
    return this.#change(value => ({...value, interfaces: {...value.interfaces, [id]: captured}}))
  }
  workspace(id: string, layout: WorkspaceLayout): Promise<void> {
    const captured = snapshot(readWorkspaceLayout(layout))
    return this.#change(value => ({...value, workspaces: {...value.workspaces, [id]: captured}}))
  }
  see(revisions: Readonly<Record<string, number>>): Promise<void> {
    const captured = {...revisions}
    return this.#change(value => ({...value, seen: {...value.seen, ...captured}}))
  }
  // Discover live observations once. A later completion keeps its existing view;
  // observation cannot reopen an explicitly closed view or execute anything.
  observe(ids: readonly string[]): Promise<void> {
    const captured = [...ids]
    return this.#change(value => ({...value, opened: [...new Set([...value.opened, ...captured.filter(id => !value.closed.includes(id))])]}))
  }
  #change(update: (value: Saved) => Saved): Promise<void> {
    const change = this.#writes.then(async () => {
      await this.load()
      const {ready: _ready, error: _error, ...current} = this.state
      const value = update(current)
      if (JSON.stringify(value) === JSON.stringify(current)) return
      await this.#storage.write(this.#key, JSON.stringify(value))
      this.replace({ready: true, ...value})
    }).catch(error => {
      this.replace({...this.state, error: error instanceof Error ? error.message : 'Could not save views'})
    })
    this.#writes = change
    return change
  }
}
