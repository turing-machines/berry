import { compare } from '../utils/string.ts'
import { hasKeys, isObject } from '../utils/object.ts'
import { History, type Transaction } from './history/history.ts'
import { State, stateChange, type StateCondition, type StateWrite } from './history/state.ts'
import {reviewUpdate, requireUpdateReview, type UpdateReview, type UpdateOwner} from './updates.ts'
import { address, immutable, type Json } from './memory/value.ts'
import { reference, isReference, type Memory, type Reference } from './memory/memory.ts'
import { importBundle } from './memory/bundle.ts'
import { Bindings, UnavailableBinding } from './control/bindings.ts'
import { targetOf, type Binding } from './control/step.ts'
import type { Target } from './control/call.ts'
import {callablePresentation, type CallablePresentation} from './control/callable-presentation.ts'
import type {ExecutionView} from './control/execution.ts'
import { validateDefinition } from './control/tool-definition.ts'
import { validatePort } from './ports/port.ts'
import {Subscriptions} from './ports/subscriptions.ts'
import {validateDelegation, type ToolDelegation} from './control/tool.ts'
import {packageContent, readPackage, type AgentDeclaration, type AgentDeclarations, type PackageDefinition} from './package.ts'
import type {ContentResource} from './content-resources.ts'
import type {InterfaceOffer} from './interfaces.ts'
import {admits, grant, type Optional} from './permissions.ts'

export type Entry = Readonly<{ name: string; target: string; permissions: readonly string[]; conversation?: true }>
export function installedExport(installation: Readonly<{exports: readonly Entry[]}> | undefined, name: string): Entry {
  const entry = installation?.exports.find(entry => entry.name === name)
  if (!entry) throw new Error(installation
    ? `Unknown installed export: ${JSON.stringify(name)}. Public exports of this prepared root: ${installation.exports.map(item => item.name).join(', ') || 'none'}. A routine that is not exported is reached only through an export that calls it.`
    : 'Unknown installed export: no accepted preparation has this root')
  return entry
}
// Optional permissions are keyed by export name. The loader derives them from
// the retained content on every load; they are not part of the Installation.
export type BoundComposition = Readonly<{ bindings: readonly Binding[]; targets?: readonly Target[]; exports: readonly Entry[]; captures?: readonly Json[];
  optional?: Readonly<Record<string, Optional>>; supplied?: readonly string[] }>
export type CompositionDescription = Readonly<{entry?: string; resources?: readonly ContentResource[]; interfaces?: readonly InterfaceOffer[]}>
export type CompositionRequirements = Readonly<{
  permissions: readonly Readonly<{id: string; title: string; description: string; available: boolean; optional?: true; reason?: string; delegation?: ToolDelegation;
    presentation?: CallablePresentation}>[]
  problems: readonly string[]
  exports: readonly string[]
  requirements?: readonly Readonly<{name: string; binding: string}>[]
}>
export type InstallationConnections = Readonly<Record<string, string>>
export function readInstallationConnections(value: unknown): InstallationConnections | undefined {
  if (value === undefined) return undefined
  if (!isObject(value) || Object.keys(value).length > 128) throw new Error('Connections require at most 128 authored requirement names and bounded binding IDs')
  const selected = immutable(value)
  if (Object.entries(selected).some(([name, target]) =>
    !/^[a-zA-Z0-9_.-]{1,128}$/.test(name) || typeof target !== 'string' || !target.trim()
    || target.length > 512 || target.includes('\0'))) throw new Error('Connections require at most 128 authored requirement names and bounded binding IDs')
  if (!Object.keys(selected).length) return undefined
  return selected as InstallationConnections
}
export type CompositionLoader = ((read: (ref: string) => Json, root: string, permissions: readonly string[], resources: readonly Binding[], expected?: readonly Target[], captures?: ReadonlyMap<string, Json>, connections?: InstallationConnections, signal?: AbortSignal) => BoundComposition | Promise<BoundComposition>) & {
  // Presentation metadata comes from the retained composition, independently of
  // whether its resources can currently bind. Exports alone imply no launcher.
  describe?(read: (ref: string) => Json, root: string): CompositionDescription
  inspect?(read: (ref: string) => Json, root: string, resources: readonly Binding[], connections?: InstallationConnections): CompositionRequirements | undefined | Promise<CompositionRequirements | undefined>
}
export type Installation = Readonly<{
  implementation: 'installation-v1'
  composition: Reference
  permissions: readonly string[]
  bindings: readonly Target[]
  exports: readonly Entry[]
  package?: Reference
  connections?: InstallationConnections
}>
type Offer = Readonly<{optional?: Readonly<Record<string, Optional>>; supplied?: readonly string[]}>
type Installed = Offer & Readonly<{ root: string; installation: Installation; package?: PackageDefinition; agents: AgentDeclarations; description: CompositionDescription; available: boolean; preparing?: true; reason?: string }>
type Observed = Offer & Readonly<{ installation: Installation; package?: PackageDefinition; description?: CompositionDescription; reason?: string }>
// Loaded content declares every export's optional permissions; an export its
// loader declares none for has none. Only content that could not be loaded
// leaves them unknown.
const offer = (bound: BoundComposition): Offer => ({supplied: bound.supplied ?? [], optional: Object.fromEntries(bound.exports.map(entry =>
  [entry.name, bound.optional?.[entry.name] ?? {listed: [], granted: false}]))})
type RetainedExport = Readonly<{prepared: Installed; entry: Entry; agent?: AgentDeclaration & Readonly<{id: string}>}>

// What an installed export is granted now: its pinned permissions plus its
// optional permissions among the Tools the machine supplies. Earlier preparations
// also captured the Tools present then; those no longer supplied are not granted.
// A preparation whose content could not be loaded grants only what it pins.
export function exportGrant(prepared: Offer & Pick<Installed, 'installation'>, entry: Entry, targets: readonly Target[], within?: readonly string[]): readonly string[] {
  const known = new Set([...prepared.installation.bindings, ...targets].map(target => target.id))
  return grant(entry.permissions.filter(id => known.has(id)), prepared.optional?.[entry.name], lent(prepared), targets, within)
}
const lent = (prepared: Offer & Pick<Installed, 'installation'>) => (prepared.supplied ?? []).filter(id => prepared.installation.permissions.includes(id))
// Several packages can export the same exact callable. Presentation names all
// known owners; it never chooses one as authority or changes the Target.
export function preparedCallablePresentation(target: Target, preparations: readonly Installed[]): CallablePresentation {
  const presentation = callablePresentation(target)
  if (presentation.category !== 'compositions') return presentation
  const key = address(target)
  const packages = preparations.flatMap(item => item.package
    && item.installation.bindings.some(binding => address(binding) === key)
    && item.installation.exports.some(entry => {
      const exported = item.installation.bindings.find(binding => binding.id === entry.target)
      return entry.target === target.id || exported?.kind === 'step' && exported.version === target.version
        && target.id.startsWith(target.version + '/') && exported.id.startsWith(target.version + '/')
    }) ? [`${item.package.name}@${item.package.version}`] : [])
  return {...presentation, group: [...new Set(packages)].sort(compare).join(', ') || presentation.group}
}
type Candidate = {memory: Memory; id: string; installed: Installation; content: ReturnType<typeof packageContent>;
  bound: BoundComposition; projection: {description: CompositionDescription}; publish(): void}

// A root opening pins its preparation when provenance is present. Older or
// explicitly technical openings can establish only matching bindings and grants;
// several matching preparations do not establish which package was invoked.
// Grants are computed at admission, so an opening holds at most the export's
// pinned and optional permissions; unknown optional permissions (content that
// could not be loaded) leave the exact Target and provenance to decide. Which
// export an opening belongs to follows from what its preparation declares and
// was granted, never from what the machine supplies now: a Tool the opening
// held may be absent at this start, and is then only no longer granted.
export function retainedExports(installed: readonly Installed[], opening: Pick<ExecutionView, 'target' | 'permissions' | 'origin'>): readonly RetainedExport[] {
  const {origin, target, permissions} = opening
  const matches = (prepared: Installed, entry: Entry) => entry.target === target.id
    && address(prepared.installation.bindings.find(binding => binding.id === target.id)) === address(target)
    && permissions.every(id => entry.permissions.includes(id) || admits(prepared.optional?.[entry.name], prepared.installation.permissions, id))
  if (origin !== undefined) {
    const declared = openingDeclaration(installed, origin)
    return declared && matches(declared.prepared, declared.entry) ? [declared] : []
  }
  return installed.flatMap(prepared => prepared.installation.exports.filter(entry => matches(prepared, entry)).map(entry => ({prepared, entry})))
}

// The agent an opening's provenance names in its retained preparation: what the
// instance is, such as a conversation, and its public labels. Only an exact
// match in retainedExports lends that export's grant; a conversation without
// one continues by following its agent's current preparation.
export function openingDeclaration(installed: readonly Installed[], origin: Json): (RetainedExport & {agent: NonNullable<RetainedExport['agent']>}) | undefined {
  if (!isObject(origin) || !hasKeys(origin, ['preparation', 'agent'], ['selection']) || !isReference(origin.preparation!)
    || typeof origin.agent !== 'string' || origin.selection !== undefined && typeof origin.selection !== 'string') return undefined
  const root = origin.preparation.$ref, prepared = installed.find(item => item.root === root)
  const agent = prepared && Object.hasOwn(prepared.agents, origin.agent) ? prepared.agents[origin.agent] : undefined
  const entry = agent && prepared!.installation.exports.find(entry => entry.name === agent.entry)
  return prepared && agent && entry ? {prepared, entry, agent: {...agent, id: origin.agent}} : undefined
}

function resourceWarning(targets: readonly Target[], bindings: Bindings): string | undefined {
  const absent = targets.filter(target => {
    if (target.kind !== 'tool' || bindings.preparing(target)) return false
    // A loaded preparation binds its model connections by ID; their description
    // may have changed since acceptance while the same contract stays supplied.
    const current = bindings.get(target) ?? bindings.get(target.id)
    const binding = current && address(current.target.definition) === address(target.definition) ? current.implementation : undefined
    return !binding || 'tool' in binding && !!binding.tool.unavailable
  }).map(target => target.id)
  return absent.length ? 'Work may be incomplete. Unavailable resources: ' + absent.join(', ') + '. Available capabilities remain usable; missing operations refuse before dispatch.' : undefined
}

function describe(load: CompositionLoader, read: (ref: string) => Json, installation: Installation, packaged?: PackageDefinition): {description: CompositionDescription} {
  const description = immutable(load.describe?.(read, installation.composition.$ref) ?? {})
  if (description.entry !== undefined && !installation.exports.some(entry => entry.name === description.entry)) throw new Error('Composition entry is not a prepared export')
  for (const [id, agent] of Object.entries(packaged?.agents ?? {})) if (!installation.exports.some(entry => entry.name === agent.entry)) {
    throw new Error(`Agent ${JSON.stringify(id)} requires a prepared callable export: ${agent.entry}`)
  }
  return {description}
}
export type InstallationSelection = Readonly<{ id: string; version: number; root: string | null; preparation?: string; permissions?: readonly string[]; connections?: InstallationConnections }>
export type InstallationChange = Readonly<{id: string; version: number; root: string | null; permissions?: readonly string[]; connections?: InstallationConnections}>
export type PendingInstallation = Readonly<{selection: InstallationSelection; agents: AgentDeclarations; reason: string}>
function requestedPermissions(value: unknown): readonly string[] {
  if (!Array.isArray(value) || value.length > 4096 || value.some(id => typeof id !== 'string' || !id || id.length > 512)
    || new Set(value).size !== value.length) throw new Error('Installation permissions must be distinct nonempty capability names')
  return immutable([...value].sort()) as readonly string[]
}
export type InstallationReview = UpdateReview & Readonly<{
  selection: InstallationSelection
  packages: Readonly<{before: Pick<PackageDefinition, 'name' | 'version'> | null; after: Pick<PackageDefinition, 'name' | 'version'> | null}>
  agents: Readonly<{before: AgentDeclarations; after: AgentDeclarations}>
  bindings: Readonly<{added: readonly string[]; removed: readonly string[]; changed: readonly string[]}>
  permissions: Readonly<{before: readonly string[]; after: readonly string[]}>
}>

function readInstallation(value: Json): Installation {
  const data = immutable(value) as Installation
  const strings = (value: unknown): value is readonly string[] => Array.isArray(value)
    && value.every(id => typeof id === 'string' && id.length > 0) && new Set(value).size === value.length
  if (!data || !hasKeys(data, ['bindings', 'composition', 'exports', 'implementation', 'permissions', ...(data.package === undefined ? [] : ['package']), ...(data.connections === undefined ? [] : ['connections'])])
    || data.implementation !== 'installation-v1' || !isReference(data.composition)
    || data.package !== undefined && !isReference(data.package)
    || !strings(data.permissions) || !Array.isArray(data.bindings) || !Array.isArray(data.exports)) throw new Error('Invalid installation')
  if (data.connections !== undefined && !readInstallationConnections(data.connections)) throw new Error('Empty installation connections must be omitted')
  const targets = new Map<string, Target>()
  for (const target of data.bindings) {
    if (!target || typeof target.id !== 'string' || !target.id || typeof target.version !== 'string' || !target.version
      || !['tool', 'step'].includes(target.kind) || targets.has(target.id)
      || !hasKeys(target, ['definition', 'id', 'kind', 'version'], ['port', 'delegation', 'selection'])) throw new Error('Invalid installed target')
    targets.set(target.id, target)
    validateDefinition(target.definition)
    if (target.delegation !== undefined) {
      if (target.kind !== 'tool') throw new Error('Only a Tool can hold independent delegation authority')
      validateDelegation(target.delegation)
    }
    if (target.port) validatePort(target.port)
  }
  if (new Set(data.exports.map(entry => entry.name)).size !== data.exports.length) throw new Error('Duplicate installation export')
  for (const entry of data.exports) {
    if (!entry || !hasKeys(entry, ['name', 'permissions', 'target', ...('conversation' in entry ? ['conversation'] : [])])
      || typeof entry.name !== 'string' || !entry.name || targets.get(entry.target)?.kind !== 'step'
      || entry.conversation !== undefined && (entry.conversation !== true || !targets.get(entry.target)?.port?.input || !targets.get(entry.target)?.port?.output)
      || !strings(entry.permissions) || entry.permissions.some((id: string) => !targets.has(id) && !data.permissions.includes(id))) throw new Error('Invalid installed export')
  }
  return data
}

function boundTargets(bound: BoundComposition): readonly Target[] {
  const targets = bound.targets ?? bound.bindings.map(targetOf)
  const indexed = new Map(targets.map(target => [target.id, target]))
  if (indexed.size !== targets.length) throw new Error('Duplicate composition Target')
  for (const binding of bound.bindings) if (address(indexed.get(binding.id)) !== address(targetOf(binding)))
    throw new Error('Composition implementation differs from its declared Target: ' + binding.id)
  return targets
}

function description(root: string, permissions: readonly string[], bound: BoundComposition, packaged?: string, connections?: InstallationConnections): Installation {
  return readInstallation({ implementation: 'installation-v1', composition: reference(root),
    permissions: [...permissions].sort(), bindings: [...boundTargets(bound)].sort((a, b) => compare(a.id, b.id)),
    exports: [...bound.exports].sort((a, b) => compare(a.name, b.name)), ...(packaged === undefined ? {} : {package: reference(packaged)}),
    ...(connections ? {connections} : {}) } as Json)
}

// Installation acceptance and current selection are recorded through State.
// Merely retaining installation-shaped content grants no executable authority.
export class Installations implements UpdateOwner<InstallationChange, InstallationReview, InstallationSelection> {
  readonly #subscriptions = new Subscriptions()
  readonly #history: History
  readonly #state: State
  readonly #bindings: Bindings
  #load: CompositionLoader | undefined
  readonly #lifetime = new AbortController()
  readonly #loading = new Map<string, ReturnType<typeof Promise.withResolvers<void>> & {release(): void}>()
  #binding: Promise<void> | undefined
  readonly #installed = new Map<string, Observed>()
  #entries: readonly Installed[] | undefined
  #bindingsRevision = -1
  readonly #selections = new Map<string, InstallationSelection>()
  #selected: readonly InstallationSelection[] | undefined
  // Rebuilt observations of selected, unprepared content. Selection remains
  // authoritative in State; readiness errors are neither grants nor a journal.
  readonly #pending = new Map<string, PendingInstallation>()

  private constructor(history: History, bindings: Bindings, state: State) {
    this.#history = history
    this.#bindings = bindings
    this.#state = state
  }

  static async open(history: History, bindings: Bindings, state = new State(history), preparing = false): Promise<Installations> {
    const installations = new Installations(history, bindings, state)
    const changes: {sequence: number; change: NonNullable<ReturnType<typeof stateChange>>}[] = []
    for (let sequence = history.generation; sequence < history.revision; sequence++) for (const event of history.at(sequence).events) {
      const change = stateChange(event)
      if (change && ['installations', 'selected.installations'].includes(change.namespace)) changes.push({sequence, change})
    }
    // Retained records are independent reads: keep a few in flight, well within
    // History's read capacity, and apply them in their original order.
    const read = async ({change}: (typeof changes)[number]) => {
      const value = await history.value(change.value.$ref)
      if (change.namespace !== 'installations') return {value, installation: undefined, packaged: undefined}
      if (change.previous !== 0 || !isReference(value) || change.key !== value.$ref) throw new Error('Invalid installation acceptance')
      const installation = readInstallation(await history.value(value.$ref))
      const packaged = installation.package ? readPackage(await history.value(installation.package.$ref)) : undefined
      return {value, installation, packaged}
    }
    const loaded: Awaited<ReturnType<typeof read>>[] = []
    let next = 0
    await Promise.all(Array.from({length: Math.min(8, changes.length)}, async () => {
      while (next < changes.length) {const index = next++; loaded[index] = await read(changes[index]!)}
    }))
    for (const [index, {sequence, change}] of changes.entries()) {
      const {value, installation, packaged} = loaded[index]!
      if (installation) {
        if (packaged && packaged.content.$ref !== installation.composition.$ref) throw new Error('Prepared package content does not match its composition')
        installations.#installed.set((value as Reference).$ref, {installation, ...(packaged ? {package: packaged} : {})})
      } else {
        // Earlier journal entries named an accepted preparation. Project those
        // facts without rewriting history or reinterpreting their authority.
        const selection = value === null ? {root: null} : isReference(value)
          ? installations.#selectedPreparation(value.$ref)
          : isObject(value) && hasKeys(value, ['content'], ['preparation', 'permissions', 'connections']) && isReference(value.content!)
            && (value.preparation === undefined || isReference(value.preparation))
            && !(value.preparation !== undefined && value.permissions !== undefined)
            && (value.connections === undefined || value.permissions !== undefined)
            ? {root: value.content.$ref, ...(value.preparation ? {preparation: (value.preparation as Reference).$ref} : {}),
              ...(value.permissions === undefined ? {} : {permissions: requestedPermissions(value.permissions)}),
              ...(value.connections === undefined ? {} : {connections: readInstallationConnections(value.connections)!})}
            : undefined
        if (!selection || selection.root !== null && !history.has(selection.root, sequence + 1)) throw new Error('Invalid selected content')
        if ('preparation' in selection && selection.preparation && installations.#selectedPreparation(selection.preparation).root !== selection.root) throw new Error('Selected preparation does not match its content')
        installations.#selections.set(change.key, immutable({id: change.key, version: sequence, ...selection}))
      }
    }
    for (const selected of installations.#selections.values()) await installations.#observeRequest(selected)
    if (preparing) installations.#begin()
    return installations
  }

  #begin(): void {
    for (const root of this.#installed.keys()) if (!this.#loading.has(root)) {
      const pending = Promise.withResolvers<void>()
      void pending.promise.catch(() => {})
      this.#loading.set(root, {...pending, release: this.#bindings.defer(this.#installed.get(root)!.installation.bindings)})
    }
    this.#entries = undefined
  }

  bind(load: CompositionLoader): Promise<void> {
    if (this.#load || this.#binding) return Promise.reject(new Error('Composition loader is already configured'))
    this.#lifetime.signal.throwIfAborted()
    this.#begin()
    this.#load = load
    // Loading and dependency waits borrow retained content without holding the
    // journal writer. Each exact preparation publishes independently; only its
    // captured-value commit and binding publication use a History transaction.
    const opening = [...this.#installed].map(async ([root, observed]) => {
      const pending = this.#loading.get(root)!
      try {
        const {installation} = observed
        const content = await this.#history.load(installation.composition.$ref)
        const projection = describe(load, ref => content.get(ref), installation, observed.package)
        let next: Observed
        try {
          const captures = new Map<string, Json>()
          for (const target of installation.bindings) if (this.#history.has(target.version)) captures.set(target.version, await this.#history.value(target.version))
          const expected = new Map(installation.bindings.map(target => [target.id, target]))
          const resources = this.#bindings.implementations.map(binding => {
            const target = expected.get(binding.id)
            return target ? this.#bindings.get(target)?.implementation ?? binding : binding
          })
          let bound: Awaited<ReturnType<typeof load>>
          try {bound = await load(ref => content.get(ref), installation.composition.$ref, installation.permissions, Object.freeze(resources), installation.bindings, captures, installation.connections, this.#lifetime.signal)}
          catch (error) {
            // A package recorded under an earlier vocabulary no longer reads on
            // this runtime: it is unavailable, never the machine's failure.
            if (this.#lifetime.signal.aborted) throw error
            throw new UnavailableBinding(`Installed package does not load on this runtime: ${error instanceof Error ? error.message : String(error)}`)
          }
          this.#lifetime.signal.throwIfAborted()
          const rebound = new Map(boundTargets(bound).map(target => [target.id, target]))
          const changed = installation.bindings.filter(target => !rebound.has(target.id) || address(rebound.get(target.id)) !== address(target))
          // A derived Step identity can change with its dependencies. Prefer a
          // replaced Tool that still has the same ID over the derived mismatch.
          const unavailable = changed.find(target => target.kind === 'tool' && rebound.has(target.id)) ?? changed[0]
          if (unavailable) throw new UnavailableBinding(`Installed resource is unavailable or changed: ${unavailable.id}`)
          if (address(description(installation.composition.$ref, installation.permissions, bound, installation.package?.$ref, installation.connections)) !== root) throw new UnavailableBinding('Installed composition bindings are unavailable or changed')
          const publish = this.#bindings.prepare(bound.bindings, true, bound.targets)
          await this.#history.transaction(async transaction => {
            this.#lifetime.signal.throwIfAborted()
            const captured = (bound.captures ?? []).filter(value => !this.#history.has(address(value)))
            if (captured.length) await transaction.commit(this.#history.revision,
              captured.map(value => ({type: 'content.added', root: reference(address(value))})), captured)
            publish()
          })
          next = {installation, ...(observed.package ? {package: observed.package} : {}), ...projection, ...offer(bound)}
        } catch (error) {
          if (!(error instanceof UnavailableBinding)) throw error
          next = {installation, ...(observed.package ? {package: observed.package} : {}), ...projection, reason: error.message}
        }
        this.#lifetime.signal.throwIfAborted()
        this.#installed.set(root, next)
        this.#loading.delete(root)
        this.#entries = undefined
        pending.resolve()
        this.#subscriptions.notify('selection')
      } catch (error) {
        pending.reject(error)
        this.#lifetime.abort(error)
        throw error
      } finally {pending.release()}
    })
    return this.#binding = Promise.allSettled(opening).then(results => {
      const failed = results.find(result => result.status === 'rejected')
      if (failed?.status === 'rejected') throw failed.reason
    })
  }

  async ready(root: string, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted()
    const pending = this.#loading.get(root)
    if (!pending) return
    const lifetime = signal ? AbortSignal.any([this.#lifetime.signal, signal]) : this.#lifetime.signal
    lifetime.throwIfAborted()
    const cancelled = Promise.withResolvers<never>()
    const abort = () => cancelled.reject(lifetime.reason)
    lifetime.addEventListener('abort', abort, {once: true})
    try {await Promise.race([pending.promise, cancelled.promise]); lifetime.throwIfAborted()}
    finally {lifetime.removeEventListener('abort', abort)}
  }

  async close(): Promise<void> {
    const error = new Error('Installation preparation is closing')
    this.#lifetime.abort(error)
    this.#subscriptions.close(error)
    for (const pending of this.#loading.values()) {pending.reject(error); pending.release()}
    await this.#binding?.catch(() => {})
  }

  get entries() {
    if (this.#bindingsRevision !== this.#bindings.revision) {
      this.#bindingsRevision = this.#bindings.revision
      this.#entries = undefined
    }
    return this.#entries ??= Object.freeze([...this.#installed].map(([root, observed]) => {
      const preparing = this.#loading.has(root)
      const reason = preparing ? undefined : this.#load ? observed.reason : 'Composition loader is not configured'
      const message = reason ?? (preparing ? undefined : resourceWarning(observed.installation.bindings, this.#bindings))
      const description = observed.description ?? {}
      return Object.freeze({ root, installation: observed.installation, description, agents: observed.package?.agents ?? {}, ...(observed.package ? {package: observed.package} : {}),
        ...(observed.optional ? {optional: observed.optional, supplied: observed.supplied ?? []} : {}),
        available: !preparing && reason === undefined, ...(preparing ? {preparing: true as const} : {}),
        ...(message === undefined ? {} : { reason: message }) })
    }))
  }

  get selections(): readonly InstallationSelection[] { return this.#selected ??= Object.freeze([...this.#selections.values()]) }
  watch(notify: (error?: Error) => void): () => void {return this.#subscriptions.watch('selection', notify)}
  get pending(): readonly PendingInstallation[] { return Object.freeze([...this.#pending.values()]) }

  // Reset keeps current configuration, not every preparation ever accepted.
  // Captured implementation inputs are part of an exact selected preparation;
  // Target.version is deliberately not a general Content reference.
  async retainConfiguration(): Promise<Readonly<{entries: readonly Omit<StateWrite, 'version'>[]; values: readonly Json[]}>> {
    const entries: Omit<StateWrite, 'version'>[] = [], values = new Map<string, Json>(), prepared = new Set<string>()
    for (const selection of this.selections) {
      if (selection.preparation && !prepared.has(selection.preparation)) {
        prepared.add(selection.preparation)
        const root = selection.preparation, installation = this.#installed.get(root)!.installation
        entries.push({namespace: 'installations', key: root, value: reference(root)})
        for (const target of installation.bindings) if (this.#history.has(target.version))
          values.set(target.version, await this.#history.value(target.version))
      }
    }
    // Acceptance precedes membership, including legacy selections that name an
    // accepted preparation directly. Keep tombstones and pending requests exact.
    for (const selection of this.selections) entries.push({namespace: 'selected.installations', key: selection.id,
      value: (await this.#state.get('selected.installations', selection.id)).value})
    return {entries, values: [...values.values()]}
  }

  async #observeRequest(selection: InstallationSelection): Promise<void> {
    if (selection.permissions === undefined) {this.#pending.delete(selection.id); return}
    const packaged = selection.root === null ? undefined : await this.#package(selection.root)
    if (!packaged?.agents || selection.preparation !== undefined) throw new Error('A pending installation requires public package content and explicit permissions')
    this.#pending.set(selection.id, immutable({selection, agents: packaged.agents,
      reason: 'Installation is selected. Reopen the machine to prepare its configured connections and tools.'}))
  }

  #selectedPreparation(root: string): Readonly<{root: string; preparation: string}> {
    const prepared = this.#installed.get(root)
    if (!prepared) throw new Error('Unknown accepted preparation')
    return {root: prepared.installation.package?.$ref ?? prepared.installation.composition.$ref, preparation: root}
  }

  // Declaring public agents requires an accepted preparation. Ordinary callable
  // libraries remain selectable content and never acquire an inferred launcher.
  #refuseRunnableContent(packaged: PackageDefinition | undefined): void {
    if (!packaged?.agents) return
    const root = address(packaged)
    const prepared = [...this.#installed].filter(([, item]) => item.installation.package?.$ref === root).map(([id]) => id)
    throw new Error(`Package ${packaged.name} declares public agents; selecting content installs no launcher. `
      + (prepared.length ? `Install its accepted preparation instead: ${prepared.join(', ')}.` : 'Prepare it first and install the prepared root from that receipt.')
      + ' Libraries expose exports without declaring agents.')
  }

  async #package(root: string): Promise<PackageDefinition | undefined> {
    const value = await this.#history.value(root)
    return isObject(value) && value.implementation === 'package-v1' ? readPackage(value) : undefined
  }

  // What a selection would select, by the rules that admit it. `select` and
  // `check` share them, so a checked selection is refused for the same reasons
  // an installation would be.
  async #target(id: string, root: string | null, permissions?: readonly string[], connections?: InstallationConnections): Promise<Readonly<{root: string | null; preparation?: string; permissions?: readonly string[]; connections?: InstallationConnections}>> {
    permissions = permissions === undefined ? undefined : requestedPermissions(permissions)
    const selected = readInstallationConnections(connections)
    if ((await this.#state.get('machine.components', id)).version) throw new Error('Package instance identity belongs to a component installation: ' + id)
    if (selected && permissions === undefined) throw new Error('Connections on a deferred selection require explicit permissions')
    const target = root !== null && this.#installed.has(root) ? this.#selectedPreparation(root) : {root}
    if (target.root !== null) reference(target.root)
    const packaged = target.root === null ? undefined : await this.#package(target.root)
    const current = this.#selections.get(id)
    if (permissions !== undefined) {
      // A reviewed component change may need host reopening before the new
      // preparation exists. Retain that intent on the same selection; prior
      // preparations and accepted instances remain immutable and readable.
      if (!packaged?.agents || 'preparation' in target)
        throw new Error('Deferred installation requires unprepared public package content')
    } else if (target.root !== null && !('preparation' in target)) this.#refuseRunnableContent(packaged)
    if (target.root !== null && current?.root) {
      const previous = await this.#package(current.root)
      if (previous && packaged?.name !== previous.name)
        throw new Error('An installed package update must retain its distribution name; use a separate selection for another package')
    }
    return {...target, ...(permissions === undefined ? {} : {permissions}), ...(selected ? {connections: selected} : {})}
  }

  // Validates a selection without changing membership. A builder that may not
  // install had no act for "install the agent" and spent a dozen turns on
  // substitute calls; a proposed selection with a stale version or a content
  // root otherwise fails only after it was accepted.
  async check(id: string, version: number, root: string | null, permissions?: readonly string[], connections?: InstallationConnections): Promise<InstallationSelection> {
    const target = await this.#target(id, root, permissions, connections)
    const current = (await this.#state.get('selected.installations', id)).version
    if (current !== version) throw new Error(`Selection ${JSON.stringify(id)} is at version ${current}, not ${version}; `
      + (current === 0 ? 'it does not exist yet, so a new selection uses version 0.' : 'an update names the current version.'))
    return immutable({id, version, ...target}) as InstallationSelection
  }

  async reviewUpdate(request: InstallationChange): Promise<InstallationReview> {
    const held = immutable({...request, ...(request.permissions === undefined ? {} : {permissions: requestedPermissions(request.permissions)})})
    // Discovery reads these collections. Their existing versions cover changes
    // during the asynchronous checks and before final durable selection.
    const conditions = ['selected.installations', 'installations', 'machine.components', 'machine.permissions'].map(namespace =>
      ({namespace, version: this.#state.version(namespace)}))
    const selection = await this.check(held.id, held.version, held.root, held.permissions, held.connections)
    const current = this.#selections.get(held.id)
    const before = this.entries.find(item => item.root === current?.preparation)
    const after = this.entries.find(item => item.root === selection.preparation)
    const beforePackage = current?.root ? await this.#package(current.root) : undefined
    const afterPackage = selection.root ? await this.#package(selection.root) : undefined
    const previous = new Map(before?.installation.bindings.map(target => [target.id, target]) ?? [])
    const candidate = new Map(after?.installation.bindings.map(target => [target.id, target]) ?? [])
    const evidence = {selection,
      packages: {before: beforePackage ? {name: beforePackage.name, version: beforePackage.version} : null,
        after: afterPackage ? {name: afterPackage.name, version: afterPackage.version} : null},
      agents: {before: beforePackage?.agents ?? {}, after: afterPackage?.agents ?? {}},
      bindings: {added: [...candidate.keys()].filter(id => !previous.has(id)).sort(),
        removed: [...previous.keys()].filter(id => !candidate.has(id)).sort(),
        changed: [...candidate.keys()].filter(id => previous.has(id) && address(candidate.get(id)) !== address(previous.get(id))).sort()},
      permissions: {before: before?.installation.permissions ?? current?.permissions ?? [], after: after?.installation.permissions ?? selection.permissions ?? []}}
    if (conditions.some(condition => this.#state.version(condition.namespace) !== condition.version))
      throw new Error('The configuration changed during review; review again before applying')
    return immutable({...evidence, ...reviewUpdate({owner: 'bundle', machineId: this.#history.machineId,
      generation: this.#history.generation, activation: selection.permissions === undefined ? 'new-sessions' : 'next-host-open', conditions}, held, evidence)})
  }

  async applyUpdate(request: InstallationChange, review: string): Promise<InstallationSelection> {
    const held = immutable(request), current = await this.reviewUpdate(held)
    requireUpdateReview(review, current)
    return this.select(held.id, held.version, held.root, current.update.conditions, held.permissions, held.connections)
  }

  select(id: string, version: number, root: string | null, conditions: readonly StateCondition[] = [], permissions?: readonly string[], connections?: InstallationConnections, related: readonly StateWrite[] = []): Promise<InstallationSelection> {
    const checked = immutable(conditions), grants = permissions === undefined ? undefined : requestedPermissions(permissions), selected = readInstallationConnections(connections), writes = immutable(related)
    return this.#history.transaction(transaction => this.#select(transaction, id, version, root, checked, grants, selected, writes))
  }

  async #select(transaction: Transaction, id: string, version: number, root: string | null, checked: readonly StateCondition[], permissions?: readonly string[], connections?: InstallationConnections, related: readonly StateWrite[] = []): Promise<InstallationSelection> {
      const target = await this.#target(id, root, permissions, connections)
      this.#state.assertConditions(transaction, checked)
      const current = this.#selections.get(id)
      if (!related.length && current?.version === version && current.root === target.root && current.preparation === target.preparation
        && address(current.permissions ?? null) === address(target.permissions ?? null)
        && address(current.connections ?? null) === address(target.connections ?? null)) return current
      const value = target.root === null ? null : {content: reference(target.root),
        ...(target.preparation === undefined ? {} : {preparation: reference(target.preparation)}),
        ...(target.permissions === undefined ? {} : {permissions: target.permissions}),
        ...(target.connections ? {connections: target.connections} : {})}
      // Composition may coordinate already validated owner proposals in this
      // same acceptance. No intermediate component/grant/public-agent state is
      // exposed, and an uncertain acknowledgement cannot replay acquisition.
      const selected = related.length ? (await this.#state.commitBatch(transaction,
        [...related, {namespace: 'selected.installations', key: id, version, value}])).at(-1)!
        : await this.#state.commit(transaction, 'selected.installations', id, version, value, [], undefined, checked)
      const result = immutable({id, version: selected.version, ...target})
      this.#selections.set(id, result)
      this.#selected = undefined
      await this.#observeRequest(result)
      this.#subscriptions.notify('selection')
      return result
  }

  async prepare(bytes: Uint8Array, permissions: readonly string[], connections?: InstallationConnections): Promise<string> {
    const grants = immutable(permissions), selected = readInstallationConnections(connections)
    const {memory, root} = importBundle(bytes)
    return this.#history.transaction(async transaction => this.#accept(transaction, await this.#candidate(memory, root, grants, selected)))
  }

  async #candidate(memory: Memory, root: string, grants: readonly string[], selected?: InstallationConnections): Promise<Candidate> {
      if (!this.#load) throw new Error('No composition loader is configured')
      const content = packageContent(ref => memory.get(ref), root)
      const bound = await this.#load(ref => memory.get(ref), content.root, grants, Object.freeze(this.#bindings.implementations), undefined, undefined, selected)
      const installed = description(content.root, grants, bound, content.package ? root : undefined, selected), id = memory.put(installed)
      const projection = describe(this.#load, ref => memory.get(ref), installed, content.package)
      const publish = this.#bindings.prepare(bound.bindings, false, bound.targets)
      return {memory, id, installed, content, bound, projection, publish}
  }

  async #accept(transaction: Transaction, candidate: Candidate): Promise<string> {
      const {memory, id, installed, content, bound, projection, publish} = candidate
      if (!this.#installed.has(id)) await this.#state.commit(transaction, 'installations', id, 0, reference(id),
        [...Array.from(memory.closure(id), ref => memory.get(ref)), ...bound.captures ?? []])
      publish()
      this.#installed.set(id, {installation: installed, ...(content.package ? {package: content.package} : {}), ...projection, ...offer(bound)})
      this.#entries = undefined
      return id
  }

  // Host opening retries only selected content preparation, which performs no
  // external work. Every request uses its saved ceiling and the current loader's
  // authority checks. A removal/edited request wins before this transaction.
  // A selected preparation whose captured Tool now has another contract under
  // the same ID (the distribution changed it) is prepared again from the same
  // content, grants and connections. A missing Tool is not retried. Accepted
  // History and existing instances keep their own preparation.
  async prepareRequested(): Promise<void> {
    // New component software may change a Tool an agent was granted; the agent
    // is then prepared again with the same grants. Only an accepted Tool that
    // can no longer be bound exactly counts, and only when its component
    // supplier kept the configuration the agent was selected with: another
    // configuration may name another account, mailbox or path. Tools without a
    // supplier (machine, model catalog) wait for explicit preparation.
    const renewable = (installation: Installation, selected: number) => {
      const changed = installation.bindings.flatMap(target => {
        const current = target.kind === 'tool' && !this.#bindings.get(target) ? this.#bindings.get(target.id) : undefined
        return current && address(current.target) !== address(target) ? [current.implementation] : []
      })
      return changed.length > 0 && changed.every(binding => binding.supplier !== undefined && binding.supplier.configured <= selected)
    }
    for (const selected of this.selections) {
      const retained = selected.preparation === undefined ? undefined : this.entries.find(item => item.root === selected.preparation)
      const grants = selected.permissions !== undefined ? {permissions: selected.permissions, connections: selected.connections}
        : retained?.reason !== undefined && !retained.preparing && selected.root !== null && renewable(retained.installation, selected.version)
          ? {permissions: retained.installation.permissions, connections: retained.installation.connections} : undefined
      if (!grants) continue
      await this.#history.transaction(async transaction => {
        if (this.#selections.get(selected.id)?.version !== selected.version) return
        const memory = await this.#history.load(selected.root!)
        let candidate
        try {candidate = await this.#candidate(memory, selected.root!, grants.permissions, grants.connections)}
        catch (error) {
          // The retained preparation keeps reporting its own reason.
          if (selected.permissions === undefined) return
          const pending = this.#pending.get(selected.id)!
          this.#pending.set(selected.id, immutable({...pending, reason: error instanceof Error ? error.message : 'Installation could not be prepared'}))
          return
        }
        const prepared = await this.#accept(transaction, candidate)
        await this.#select(transaction, selected.id, selected.version, prepared, [])
      })
    }
  }

  // Reading a proposal neither accepts executable bindings nor selects an
  // installation. Requirements are interpreted by the composition's loader.
  async inspect(root: string, connections?: InstallationConnections) {
    const selected = readInstallationConnections(connections)
    const content = await this.#history.load(root)
    const packaged = packageContent(ref => content.get(ref), root)
    if (!packaged.package) throw new Error('Choose a packaged Berry bundle with a name and version')
    const inspected = await this.#load?.inspect?.(ref => content.get(ref), packaged.root, this.#bindings.implementations, selected)
    const needs = inspected ?? (!packaged.package.agents && !selected ? {permissions: [], problems: [], exports: []} : undefined)
    if (!needs) throw new Error('This machine cannot inspect the composition’s installation requirements')
    const missing = Object.entries(packaged.package.agents ?? {}).filter(([, agent]) => !needs.exports.includes(agent.entry))
    const permissions = needs.permissions.map(choice => {
      const target = this.#bindings.targets.find(target => target.id === choice.id)
      return target && choice.presentation?.category === 'compositions'
        ? {...choice, presentation: preparedCallablePresentation(target, this.entries)} : choice
    })
    return immutable({root, package: packaged.package, permissions, exports: needs.exports,
      ...(needs.requirements ? {requirements: needs.requirements} : {}),
      problems: [...needs.problems, ...missing.map(([id, agent]) => `Agent ${id} requires an exported entry: ${agent.entry}`)]})
  }

  entry(root: string, name: string, within?: readonly string[]): Entry {
    if (!this.#load) throw new Error('Installed execution requires a configured composition loader')
    if (this.#loading.has(root)) throw new Error('Installed preparation is still loading')
    const installed = this.#installed.get(root)
    if (installed?.reason !== undefined) throw new UnavailableBinding(installed.reason)
    const entry = installedExport(installed?.installation, name)
    return {...entry, permissions: exportGrant(installed!, entry, this.#bindings.targets, within)}
  }
}
