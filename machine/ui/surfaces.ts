import {utf8Length} from '../../utils/utf8.ts'
import { hasKeys, isObject } from '../../utils/object.ts'
import { address, immutable, encode, type Json } from '../memory/value.ts'
import { isReference, type Reference } from '../memory/memory.ts'
import type { State } from '../history/state.ts'
import type { Clock } from '../control/clock.ts'
import { validateDefinition, validateInput, type ToolDefinition } from '../control/tool-definition.ts'
import { validateLimits, type Limits } from '../control/limits.ts'
import { readSurface, type SurfaceReference } from './content.ts'

export class UIRefusal extends Error {}

// One allowance contract for retained bindings and author-facing schemas.
export const actionUsesSchema = {type:'integer',minimum:1,maximum:128} as const
export type UIAccess = Readonly<{state?: 'instance'; input?: 'instance'; publication?: 'document'; files?: 'output'}>
export type UIAction = Readonly<{
  name: string; root: Reference; target: string; permissions: readonly string[]; definition: ToolDefinition
  limits: Omit<Limits, 'deadline'> & {timeout: number}; uses: number; access?: UIAccess
}>
export type UIDocument = Readonly<{format: string; content: Json}>
export type Publication = SurfaceReference & Readonly<{
  owner: string; request: string; title: string; fallback: string; document: UIDocument
  actions: readonly UIAction[]; active: boolean; instanceId?: string; allowanceRevision?: number
}>
export type Interaction = Readonly<{
  id: string; source: SurfaceReference; action: string; input: Json; target: string
  permissions: readonly string[]; limits: Limits; executionId?: string
}>
type Ledger = Readonly<{publications: readonly Publication[]; interactions: readonly Interaction[]}>
type Definition = Pick<Publication, 'title' | 'fallback' | 'document' | 'actions' | 'active' | 'instanceId' | 'allowanceRevision'>
const empty: Ledger = {publications: [], interactions: []}
const key = 'entries', namespace = 'machine.ui'
const maximum = {pending: 1024, queued: 32, inputBytes: 65536}

function validatePublication(value: unknown): asserts value is Publication {
  if (!isObject(value) || !hasKeys(value, ['surface', 'revision', 'owner', 'request', 'title', 'fallback', 'document', 'actions', 'active', ...(value.instanceId === undefined ? [] : ['instanceId']), ...(value.allowanceRevision === undefined ? [] : ['allowanceRevision'])])) throw new Error('Invalid UI publication')
  readSurface({surface: value.surface, revision: value.revision})
  if (typeof value.owner !== 'string' || !value.owner || typeof value.request !== 'string' || !value.request
    || value.instanceId !== undefined && (typeof value.instanceId !== 'string' || !value.instanceId || value.instanceId.length > 256)
    || value.allowanceRevision !== undefined && (!Number.isSafeInteger(value.allowanceRevision) || Number(value.allowanceRevision) < 1 || Number(value.allowanceRevision) > Number(value.revision))
    || typeof value.title !== 'string' || !value.title.trim() || value.title.length > 200
    || typeof value.fallback !== 'string' || value.fallback.length > 4000 || typeof value.active !== 'boolean'
    || !isObject(value.document) || !hasKeys(value.document, ['format', 'content']) || typeof value.document.format !== 'string'
    || !/^[a-z][a-z0-9.-]{0,63}$/.test(value.document.format)
    || !Array.isArray(value.actions) || value.actions.length > 16) throw new Error('Invalid UI definition')
  const names = new Set<string>()
  for (const item of value.actions) {
    const action = item as UIAction
    if (!action || !hasKeys(action, ['name', 'root', 'target', 'permissions', 'definition', 'limits', 'uses', ...(action.access === undefined ? [] : ['access'])])
      || typeof action.name !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(action.name) || names.has(action.name)
      || !isReference(action.root) || typeof action.target !== 'string' || !action.target
      || !Array.isArray(action.permissions) || action.permissions.some(id => typeof id !== 'string' || !id)
      || new Set(action.permissions).size !== action.permissions.length
      || !Number.isSafeInteger(action.uses) || action.uses < actionUsesSchema.minimum || action.uses > actionUsesSchema.maximum
      || !isObject(action.limits) || !hasKeys(action.limits, ['calls', 'steps', 'concurrency', 'timeout'])) throw new Error('Invalid UI action binding')
    if (action.access !== undefined && (!isObject(action.access) || !Object.keys(action.access).length
      || !hasKeys(action.access, [...(action.access.state === undefined ? [] : ['state']), ...(action.access.publication === undefined ? [] : ['publication']), ...(action.access.input === undefined ? [] : ['input']), ...(action.access.files === undefined ? [] : ['files'])])
      || action.access.state !== undefined && action.access.state !== 'instance'
      || action.access.input !== undefined && action.access.input !== 'instance'
      || action.access.publication !== undefined && action.access.publication !== 'document'
      || action.access.files !== undefined && action.access.files !== 'output'
      || (action.access.state || action.access.input) && !value.instanceId)) throw new Error('Invalid UI action access')
    validateDefinition(action.definition)
    validateLimits({...action.limits, deadline: action.limits.timeout}, 0)
    names.add(action.name)
  }
}

// Publication and admission records use existing State names and transactions.
// No global growing value, second journal or execution registry is involved.
export class Surfaces {
  readonly #state: Pick<State, 'get' | 'set' | 'setBatch' | 'keys'>
  readonly #clock: Clock
  readonly #dispatch: (interaction: Interaction) => Promise<string>
  #tail: Promise<unknown> = Promise.resolve()
  #queued = 0

  constructor(state: Pick<State, 'get' | 'set' | 'setBatch' | 'keys'>, clock: Clock, dispatch: (interaction: Interaction) => Promise<string>) {
    this.#state = state; this.#clock = clock; this.#dispatch = dispatch
  }

  async #legacy(): Promise<{version: number; ledger: Ledger}> {
    const saved = await this.#state.get(namespace, key)
    if (saved.value === null) return {version: saved.version, ledger: empty}
    const value = saved.value
    if (!isObject(value) || !hasKeys(value, ['publications', 'interactions']) || !Array.isArray(value.publications)
      || !Array.isArray(value.interactions) || value.publications.length > 256 || value.interactions.length > 512) throw new Error('Invalid retained UI ledger')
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

  async #records(prefix: string): Promise<Json[]> {
    const records: Json[] = []
    let after = ''
    for (;;) {
      const keys = this.#state.keys(namespace, prefix, after, 128)
      for (const key of keys) records.push((await this.#state.get(namespace, key)).value)
      if (keys.length < 128) return records
      after = keys.at(-1)!
    }
  }

  async list(): Promise<readonly Publication[]> {
    const {ledger} = await this.#legacy(), latest = new Map<string, Publication>()
    for (const publication of ledger.publications) latest.set(publication.surface, publication)
    for (const value of await this.#records('head:')) {
      validatePublication(value)
      latest.set(value.surface, value)
    }
    const ordered = await Promise.all([...latest.values()].map(async publication => ({publication,
      version: (await this.#state.get(namespace, `publication:${publication.surface}:1`)).version,
      position: ledger.publications.findIndex(item => item.surface === publication.surface)})))
    return ordered.sort((a, b) => a.version - b.version || a.position - b.position).map(item => item.publication)
  }

  async #pendingIndex() {
    const saved = await this.#state.get(namespace, 'pending')
    if (!saved.version) return {version: 0, ids: (await this.#legacy()).ledger.interactions.filter(item => !item.executionId).map(item => item.id)}
    if (!Array.isArray(saved.value) || saved.value.length > maximum.pending || saved.value.some(id => typeof id !== 'string' || !/^ui:[a-f0-9]{64}$/.test(id))
      || new Set(saved.value).size !== saved.value.length) throw new Error('Invalid UI pending index')
    return {version: saved.version, ids: saved.value as readonly string[]}
  }

  async pending(): Promise<readonly Interaction[]> {
    const items: Interaction[] = []
    for (const id of (await this.#pendingIndex()).ids) {
      const item = await this.#interaction(id)
      if (!item || item.executionId) throw new Error('Invalid UI pending receipt')
      items.push(item)
    }
    return items
  }

  async published(owner: string, requestId: string): Promise<Publication | undefined> {
    const request = address([owner, requestId]), saved = await this.#state.get(namespace, `request:${request}`)
    if (saved.version) return this.resolve(readSurface(saved.value))
    return (await this.#legacy()).ledger.publications.find(item => item.request === request)
  }

  async #interaction(id: string): Promise<Interaction | undefined> {
    const saved = await this.#state.get(namespace, `interaction:${id}`)
    if (saved.version) return this.#validateInteraction(saved.value)
    return (await this.#legacy()).ledger.interactions.find(item => item.id === id)
  }

  async #validateInteraction(value: unknown): Promise<Interaction> {
    const item = value as Interaction
    if (!isObject(value) || !hasKeys(value, ['id', 'source', 'action', 'input', 'target', 'permissions', 'limits', ...(item.executionId === undefined ? [] : ['executionId'])])
      || typeof item.id !== 'string' || !/^ui:[a-f0-9]{64}$/.test(item.id)
      || item.executionId !== undefined && typeof item.executionId !== 'string') throw new Error('Invalid retained UI interaction')
    const publication = await this.resolve(readSurface(item.source)), action = publication.actions.find(action => action.name === item.action)
    if (!action || action.target !== item.target || address(action.permissions) !== address(item.permissions)) throw new Error('Invalid retained UI recipient')
    validateLimits(item.limits, 0)
    if (item.limits.calls !== action.limits.calls || item.limits.steps !== action.limits.steps || item.limits.concurrency !== action.limits.concurrency) throw new Error('Invalid retained UI allowance')
    validateInput(action.definition, item.input)
    return item
  }

  // The accepted request, not its later execution acknowledgement, is the join.
  async context(requestId: string): Promise<{interaction: Interaction; publication: Publication} | undefined> {
    const interaction = await this.#interaction(requestId)
    return interaction ? {interaction, publication: await this.resolve(interaction.source)} : undefined
  }

  async #head(surface: string) {
    const saved = await this.#state.get(namespace, `head:${surface}`)
    if (saved.version) {
      validatePublication(saved.value)
      return {version: saved.version, publication: saved.value}
    }
    return {version: 0, publication: (await this.#legacy()).ledger.publications.findLast(p => p.surface === surface)}
  }

  async head(source: SurfaceReference): Promise<Publication> {
    const {surface} = readSurface(source), head = (await this.#head(surface)).publication
    if (!head) throw new UIRefusal('Unknown published surface')
    return head
  }

  async resolve(source: SurfaceReference): Promise<Publication> {
    source = immutable(readSurface(source))
    const saved = await this.#state.get(namespace, `publication:${source.surface}:${source.revision}`)
    if (saved.version) {
      validatePublication(saved.value)
      if (saved.value.surface !== source.surface || saved.value.revision !== source.revision) throw new Error('Invalid retained UI publication location')
      return saved.value
    }
    const found = (await this.#legacy()).ledger.publications.find(p => p.surface === source.surface && p.revision === source.revision)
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
      const prior = await this.published(owner, requestId)
      if (prior) {
        if (address(prior) !== address(publication)) throw new UIRefusal('Publication request was reused with different content')
        return prior
      }
      const {version, publication: head} = await this.#head(publication.surface)
      if (head && head.instanceId !== publication.instanceId) throw new UIRefusal('A surface cannot change its attached instance')
      if (previous && (!head || head.owner !== owner || head.revision !== previous.revision)
        || !previous && head) throw new UIRefusal('Surface owner or revision conflict')
      if (publication.allowanceRevision !== undefined) {
        const origin = await this.resolve({surface: publication.surface, revision: publication.allowanceRevision})
        if (origin.allowanceRevision !== undefined || address(origin.actions) !== address(publication.actions)) throw new UIRefusal('A delegated revision must preserve its original action allowance')
      }
      await this.#state.setBatch([
        {namespace, key: `publication:${publication.surface}:${publication.revision}`, version: 0, value: publication},
        {namespace, key: `head:${publication.surface}`, version, value: publication},
        {namespace, key: `request:${publication.request}`, version: 0, value: {surface: publication.surface, revision: publication.revision}},
      ], signal)
      return publication
    })
  }

  async accept(source: SurfaceReference, actionName: string, input: Json, requestId: string, signal?: AbortSignal): Promise<Interaction> {
    source = immutable(readSurface(source))
    const held = immutable(input)
    if (!/^[a-zA-Z0-9._:-]{1,128}$/.test(requestId) || utf8Length(encode(held)) > maximum.inputBytes) throw new UIRefusal('Invalid UI action request')
    const id = `ui:${address([source.surface, requestId]).slice(7)}`
    return this.#serialize(async () => {
      signal?.throwIfAborted()
      const prior = await this.#interaction(id)
      if (prior) {
        if (address([prior.source, prior.action, prior.input]) !== address([source, actionName, held])) throw new UIRefusal('Interaction request was reused with different input or revision')
        return this.#deliver(prior)
      }
      const head = await this.#head(source.surface), publication = head.publication
      if (!publication?.active || publication.revision !== source.revision) throw new UIRefusal('Surface is retired or its revision has changed')
      const action = publication.actions.find(a => a.name === actionName)
      if (!action) throw new UIRefusal('UI action is not granted')
      try { validateInput(action.definition, held) } catch (error) { throw new UIRefusal(error instanceof Error ? error.message : 'Invalid action input') }
      const allowanceRevision = publication.allowanceRevision ?? source.revision
      const key = `uses:${source.surface}:${allowanceRevision}:${actionName}`, count = await this.#state.get(namespace, key)
      const used = count.version ? count.value : (await this.#legacy()).ledger.interactions.filter(i => i.source.surface === source.surface && i.source.revision === allowanceRevision && i.action === actionName).length
      if (!Number.isSafeInteger(used) || Number(used) < 0) throw new Error('Invalid retained UI use count')
      if (Number(used) >= action.uses) throw new UIRefusal('UI action allowance exhausted')
      const pending = await this.#pendingIndex()
      if (pending.ids.length >= maximum.pending) throw new UIRefusal('Unacknowledged UI admission capacity reached; reconcile pending work')
      const {timeout, ...limits} = action.limits
      const accepted: Interaction = immutable({id, source, action: actionName, input: held, target: action.target,
        permissions: action.permissions, limits: {...limits, deadline: this.#clock.now() + timeout}})
      validateLimits(accepted.limits, this.#clock.now())
      await this.#state.setBatch([
        // CAS the observed head together with allowance and receipt, so another
        // publisher/host cannot admit across retirement or exceed the allowance.
        {namespace, key: `head:${source.surface}`, version: head.version, value: publication},
        {namespace, key, version: count.version, value: Number(used) + 1},
        {namespace, key: `interaction:${id}`, version: 0, value: accepted},
        {namespace, key: 'pending', version: pending.version, value: [...pending.ids, id]},
        {namespace, key: `accepted:${source.surface}:${source.revision}:${id}`, version: 0, value: id},
      ], signal)
      return this.#deliver(accepted)
    })
  }

  // Drafts are explicit presentation data, never accepted work or domain data.
  // Every revision owns its keys; clients compare versions instead of merging.
  async draft(source: SurfaceReference, name: string, write?: {version: number; value: Json}, signal?: AbortSignal) {
    source = immutable(readSurface(source))
    const held = write === undefined ? undefined : immutable(write)
    if (!/^[a-zA-Z][a-zA-Z0-9._-]{0,63}$/.test(name)) throw new UIRefusal('Invalid UI draft name')
    await this.resolve(source)
    const prefix = `draft:${source.surface}:${source.revision}:`, key = prefix + name
    if (!held) return this.#state.get(namespace, key)
    if (utf8Length(encode(held.value)) > maximum.inputBytes) throw new UIRefusal('UI draft exceeds 64 KiB')
    return this.#serialize(async () => {
      const head = await this.#head(source.surface)
      if (!head.publication?.active || head.publication.revision !== source.revision) throw new UIRefusal('Historical UI drafts are read-only')
      if (!(await this.#state.get(namespace, key)).version && this.#state.keys(namespace, prefix, '', 32).length >= 32) throw new UIRefusal('UI draft key allowance exhausted')
      const results = await this.#state.setBatch([
        {namespace, key: `head:${source.surface}`, version: head.version, value: head.publication},
        {namespace, key, version: held.version, value: held.value},
      ], signal)
      return results[1]!
    })
  }

  async interactions(source: SurfaceReference, after = '', limit = 32): Promise<{items: readonly Interaction[]; cursor: string; more: boolean}> {
    source = immutable(readSurface(source))
    await this.resolve(source)
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 64 || after && !/^ui:[a-f0-9]{64}$/.test(after)) throw new UIRefusal('Invalid UI interaction page')
    const prefix = `accepted:${source.surface}:${source.revision}:`
    const keys = this.#state.keys(namespace, prefix, after ? prefix + after : '', limit + 1)
    const legacy = (await this.#legacy()).ledger.interactions.filter(item => item.source.surface === source.surface && item.source.revision === source.revision && item.id > after)
    const ids = [...new Set([...keys.map(key => key.slice(prefix.length)), ...legacy.map(item => item.id)])].sort().slice(0, limit + 1)
    const items: Interaction[] = []
    for (const id of ids.slice(0,limit)) {
      const found = await this.#interaction(id)
      if (!found || address(found.source) !== address(source)) throw new Error('Invalid UI interaction index')
      items.push(found)
    }
    return {items, cursor: items.at(-1)?.id ?? after, more: ids.length > limit}
  }

  async interaction(source: SurfaceReference, id: string): Promise<Interaction> {
    source = immutable(readSurface(source))
    return this.#serialize(async () => {
      const found = await this.#interaction(id)
      if (!found || found.source.surface !== source.surface || found.source.revision !== source.revision) throw new UIRefusal('Interaction is outside this surface revision')
      return this.#deliver(found)
    })
  }

  async recover(): Promise<readonly {id: string; error: string}[]> {
    return this.#serialize(async () => {
      const pending: {id: string; error: string}[] = []
      for (const interaction of await this.pending()) {
        try { await this.#deliver(interaction) }
        catch (error) { pending.push({id: interaction.id, error: error instanceof Error ? error.message : 'Delivery is unresolved'}) }
      }
      return pending
    })
  }

  async #deliver(interaction: Interaction): Promise<Interaction> {
    if (interaction.executionId) return interaction
    const executionId = await this.#dispatch(interaction)
    const key = `interaction:${interaction.id}`, current = await this.#state.get(namespace, key)
    const accepted = immutable({...interaction, executionId})
    if (current.version && address(current.value) === address(accepted)) return accepted
    if (isObject(current.value) && current.value.executionId !== undefined) throw new Error('Conflicting UI execution acknowledgement')
    const pending = await this.#pendingIndex()
    await this.#state.setBatch([{namespace, key, version: current.version, value: accepted},
      {namespace, key: 'pending', version: pending.version, value: pending.ids.filter(id => id !== interaction.id)}])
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
