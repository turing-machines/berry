import { hasKeys, isObject } from '../../utils/object.ts'
import { address, immutable, encode, type Json } from '../memory/value.ts'
import { isReference, type Reference } from '../memory/memory.ts'
import type { State } from '../history/state.ts'
import type { Clock } from '../control/clock.ts'
import { validateDefinition, validateInput, type ToolDefinition } from '../control/tool-definition.ts'
import { validateLimits, type Limits } from '../control/limits.ts'
import { readSurface, type SurfaceReference } from './content.ts'

export class UIRefusal extends Error {}
export type UIAction = Readonly<{
  name: string; root: Reference; target: string; permissions: readonly string[]; definition: ToolDefinition
  limits: Omit<Limits, 'deadline'> & {timeout: number}; uses: number
}>
export type UIDocument = Readonly<{format: string; content: Json}>
export type Publication = SurfaceReference & Readonly<{
  owner: string; request: string; title: string; fallback: string; document: UIDocument
  actions: readonly UIAction[]; active: boolean; instanceId?: string
}>
export type Interaction = Readonly<{
  id: string; source: SurfaceReference; action: string; input: Json; target: string
  permissions: readonly string[]; limits: Limits; executionId?: string
}>
type Ledger = Readonly<{publications: readonly Publication[]; interactions: readonly Interaction[]}>
type Definition = Pick<Publication, 'title' | 'fallback' | 'document' | 'actions' | 'active' | 'instanceId'>
const empty: Ledger = {publications: [], interactions: []}
const key = 'entries', namespace = 'machine.ui'
const maximum = {publications: 256, interactions: 512, queued: 32, inputBytes: 65536}

function validatePublication(value: unknown): asserts value is Publication {
  if (!isObject(value) || !hasKeys(value, ['surface', 'revision', 'owner', 'request', 'title', 'fallback', 'document', 'actions', 'active', ...(value.instanceId === undefined ? [] : ['instanceId'])])) throw new Error('Invalid UI publication')
  readSurface({surface: value.surface, revision: value.revision})
  if (typeof value.owner !== 'string' || !value.owner || typeof value.request !== 'string' || !value.request
    || value.instanceId !== undefined && (typeof value.instanceId !== 'string' || !value.instanceId || value.instanceId.length > 256)
    || typeof value.title !== 'string' || !value.title.trim() || value.title.length > 200
    || typeof value.fallback !== 'string' || value.fallback.length > 4000 || typeof value.active !== 'boolean'
    || !isObject(value.document) || !hasKeys(value.document, ['format', 'content']) || typeof value.document.format !== 'string'
    || !/^[a-z][a-z0-9.-]{0,63}$/.test(value.document.format)
    || !Array.isArray(value.actions) || value.actions.length > 16) throw new Error('Invalid UI definition')
  const names = new Set<string>()
  for (const item of value.actions) {
    const action = item as UIAction
    if (!action || !hasKeys(action, ['name', 'root', 'target', 'permissions', 'definition', 'limits', 'uses'])
      || typeof action.name !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(action.name) || names.has(action.name)
      || !isReference(action.root) || typeof action.target !== 'string' || !action.target
      || !Array.isArray(action.permissions) || action.permissions.some(id => typeof id !== 'string' || !id)
      || new Set(action.permissions).size !== action.permissions.length
      || !Number.isSafeInteger(action.uses) || action.uses < 1 || action.uses > 128
      || !isObject(action.limits) || !hasKeys(action.limits, ['calls', 'steps', 'concurrency', 'timeout'])) throw new Error('Invalid UI action binding')
    validateDefinition(action.definition)
    validateLimits({...action.limits, deadline: action.limits.timeout}, 0)
    names.add(action.name)
  }
}

// One bounded UI-domain ledger over History-backed State. It owns publication
// and interaction admission, never execution scheduling or renderer state.
export class Surfaces {
  readonly #state: Pick<State, 'get' | 'set'>
  readonly #clock: Clock
  readonly #dispatch: (interaction: Interaction) => Promise<string>
  #tail: Promise<unknown> = Promise.resolve()
  #queued = 0

  constructor(state: Pick<State, 'get' | 'set'>, clock: Clock, dispatch: (interaction: Interaction) => Promise<string>) {
    this.#state = state; this.#clock = clock; this.#dispatch = dispatch
  }

  async #read(): Promise<{version: number; ledger: Ledger}> {
    const saved = await this.#state.get(namespace, key)
    if (saved.value === null) return {version: saved.version, ledger: empty}
    const value = saved.value
    if (!isObject(value) || !hasKeys(value, ['publications', 'interactions']) || !Array.isArray(value.publications)
      || !Array.isArray(value.interactions) || value.publications.length > maximum.publications || value.interactions.length > maximum.interactions) throw new Error('Invalid retained UI ledger')
    const heads = new Map<string, Publication>(), requests = new Set<string>(), ids = new Set<string>()
    for (const publication of value.publications) {
      validatePublication(publication)
      const previous = heads.get(publication.surface)
      if (publication.revision !== (previous?.revision ?? 0) + 1 || previous && (previous.owner !== publication.owner || previous.instanceId !== publication.instanceId) || requests.has(publication.request)) throw new Error('Invalid retained UI lineage')
      heads.set(publication.surface, publication); requests.add(publication.request)
    }
    for (const item of value.interactions) {
      const interaction = item as Interaction
      if (!interaction || !hasKeys(interaction, ['id', 'source', 'action', 'input', 'target', 'permissions', 'limits', ...(interaction.executionId === undefined ? [] : ['executionId'])])
        || typeof interaction.id !== 'string' || !/^ui:[a-f0-9]{64}$/.test(interaction.id) || ids.has(interaction.id)
        || interaction.executionId !== undefined && typeof interaction.executionId !== 'string') throw new Error('Invalid retained UI interaction')
      readSurface(interaction.source)
      const publication = (value.publications as readonly Publication[]).find(p => p.surface === interaction.source.surface && p.revision === interaction.source.revision)
      const action = publication?.actions.find(a => a.name === interaction.action)
      if (!action || action.target !== interaction.target || address(action.permissions) !== address(interaction.permissions)) throw new Error('Invalid retained UI recipient')
      validateLimits(interaction.limits, 0)
      if (interaction.limits.calls !== action.limits.calls || interaction.limits.steps !== action.limits.steps || interaction.limits.concurrency !== action.limits.concurrency) throw new Error('Invalid retained UI allowance')
      validateInput(action.definition, interaction.input)
      ids.add(interaction.id)
    }
    return {version: saved.version, ledger: value as Ledger}
  }

  async list(): Promise<readonly Publication[]> {
    const {ledger} = await this.#read(), latest = new Map<string, Publication>()
    for (const publication of ledger.publications) latest.set(publication.surface, publication)
    return [...latest.values()]
  }

  async pending(): Promise<readonly Interaction[]> {
    const {ledger} = await this.#read()
    return ledger.interactions.filter(item => !item.executionId)
  }

  async published(owner: string, requestId: string): Promise<Publication | undefined> {
    const {ledger} = await this.#read(), request = address([owner, requestId])
    return ledger.publications.find(item => item.request === request)
  }

  // An admitted action may be running before its execution acknowledgement was
  // written. Its request identity, not the optional executionId, is the join.
  async context(requestId: string): Promise<{interaction: Interaction; publication: Publication} | undefined> {
    const {ledger} = await this.#read(), interaction = ledger.interactions.find(item => item.id === requestId)
    if (!interaction) return undefined
    const publication = ledger.publications.find(item => item.surface === interaction.source.surface && item.revision === interaction.source.revision)!
    return {interaction, publication}
  }

  async resolve(source: SurfaceReference): Promise<Publication> {
    source = immutable(readSurface(source))
    const {ledger} = await this.#read()
    const found = ledger.publications.find(p => p.surface === source.surface && p.revision === source.revision)
    if (!found) throw new UIRefusal('Unknown published surface revision')
    return found
  }

  async publish(owner: string, requestId: string, definition: Definition, previous?: SurfaceReference, signal?: AbortSignal): Promise<Publication> {
    const held = immutable(definition)
    if (!owner || !requestId) throw new UIRefusal('Publication requires an owner and request identity')
    if (previous) previous = immutable(readSurface(previous))
    const publication: Publication = immutable({...held, owner, request: address([owner, requestId]),
      surface: previous?.surface ?? `surface:${address([owner, requestId]).slice(7)}`, revision: (previous?.revision ?? 0) + 1})
    try { validatePublication(publication) } catch (error) { throw new UIRefusal(error instanceof Error ? error.message : 'Invalid publication') }
    return this.#serialize(async () => {
      signal?.throwIfAborted()
      const {version, ledger} = await this.#read()
      const prior = ledger.publications.find(p => p.request === publication.request)
      if (prior) {
        if (address(prior) !== address(publication)) throw new UIRefusal('Publication request was reused with different content')
        return prior
      }
      const head = ledger.publications.findLast(p => p.surface === publication.surface)
      if (head && head.instanceId !== publication.instanceId) throw new UIRefusal('A surface cannot change its attached instance')
      if (previous && (!head || head.owner !== owner || head.revision !== previous.revision)
        || !previous && head) throw new UIRefusal('Surface owner or revision conflict')
      if (ledger.publications.length >= maximum.publications) throw new UIRefusal('UI publication capacity reached')
      await this.#state.set(namespace, key, version, {...ledger, publications: [...ledger.publications, publication]}, signal)
      return publication
    })
  }

  async accept(source: SurfaceReference, actionName: string, input: Json, requestId: string, signal?: AbortSignal): Promise<Interaction> {
    source = immutable(readSurface(source))
    const held = immutable(input)
    if (!/^[a-zA-Z0-9._:-]{1,128}$/.test(requestId) || new TextEncoder().encode(encode(held)).length > maximum.inputBytes) throw new UIRefusal('Invalid UI action request')
    const id = `ui:${address([source.surface, requestId]).slice(7)}`
    return this.#serialize(async () => {
      signal?.throwIfAborted()
      const {version, ledger} = await this.#read()
      const prior = ledger.interactions.find(i => i.id === id)
      if (prior) {
        if (address([prior.source, prior.action, prior.input]) !== address([source, actionName, held])) throw new UIRefusal('Interaction request was reused with different input or revision')
        return this.#deliver(prior)
      }
      const publication = ledger.publications.findLast(p => p.surface === source.surface)
      if (!publication?.active || publication.revision !== source.revision) throw new UIRefusal('Surface is retired or its revision has changed')
      const action = publication.actions.find(a => a.name === actionName)
      if (!action) throw new UIRefusal('UI action is not granted')
      try { validateInput(action.definition, held) } catch (error) { throw new UIRefusal(error instanceof Error ? error.message : 'Invalid action input') }
      if (ledger.interactions.length >= maximum.interactions || ledger.interactions.filter(i => i.source.surface === source.surface && i.source.revision === source.revision && i.action === actionName).length >= action.uses) throw new UIRefusal('UI action allowance exhausted')
      const {timeout, ...limits} = action.limits
      const accepted: Interaction = immutable({id, source, action: actionName, input: held, target: action.target,
        permissions: action.permissions, limits: {...limits, deadline: this.#clock.now() + timeout}})
      validateLimits(accepted.limits, this.#clock.now())
      await this.#state.set(namespace, key, version, {...ledger, interactions: [...ledger.interactions, accepted]}, signal)
      // Cancellation of the HTTP observation after this point does not undo admission.
      return this.#deliver(accepted)
    })
  }

  async interaction(source: SurfaceReference, id: string): Promise<Interaction> {
    source = immutable(readSurface(source))
    return this.#serialize(async () => {
      const {ledger} = await this.#read()
      const found = ledger.interactions.find(i => i.id === id && i.source.surface === source.surface && i.source.revision === source.revision)
      if (!found) throw new UIRefusal('Interaction is outside this surface revision')
      return this.#deliver(found)
    })
  }

  async recover(): Promise<readonly {id: string; error: string}[]> {
    return this.#serialize(async () => {
      const {ledger} = await this.#read()
      const pending: {id: string; error: string}[] = []
      for (const interaction of ledger.interactions) if (!interaction.executionId) {
        try { await this.#deliver(interaction) }
        catch (error) { pending.push({id: interaction.id, error: error instanceof Error ? error.message : 'Delivery is unresolved'}) }
      }
      return pending
    })
  }

  async #deliver(interaction: Interaction): Promise<Interaction> {
    if (interaction.executionId) return interaction
    const executionId = await this.#dispatch(interaction)
    const accepted = immutable({...interaction, executionId})
    const {version, ledger} = await this.#read()
    await this.#state.set(namespace, key, version, {...ledger, interactions: ledger.interactions.map(i => i.id === interaction.id ? accepted : i)})
    return accepted
  }

  #serialize<T>(operation: () => Promise<T>): Promise<T> {
    // A concurrent retry may already be admitted in this queue. Saturation is
    // an uncertain observation, never a definitive rejection of that request.
    if (this.#queued >= maximum.queued) return Promise.reject(new Error('UI admission queue is full; delivery is unconfirmed'))
    this.#queued++
    const next = this.#tail.then(operation)
    this.#tail = next.catch(() => {}).finally(() => { this.#queued-- })
    return next
  }
}
