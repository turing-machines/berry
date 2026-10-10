import { compare } from '../utils/string.ts'
import { hasKeys, isObject } from '../utils/object.ts'
import { History, type Transaction } from './history/history.ts'
import { State, stateChange, type StateCondition, type StateWrite } from './history/state.ts'
import {reviewUpdate, requireUpdateReview, type UpdateReview, type UpdateOwner} from './updates.ts'
import { address, immutable, type Json } from './memory/value.ts'
import { reference, isReference, type Memory, type Reference } from './memory/memory.ts'
import { importBundle } from './memory/bundle.ts'
import { Bindings, UnavailableBinding } from './control/bindings.ts'
import {UnavailableTool} from './control/unavailable.ts'
import { targetOf, type Binding } from './control/step.ts'
import type { Target } from './control/call.ts'
import type {ExecutionView} from './control/execution.ts'
import { validateDefinition } from './control/tool-definition.ts'
import { validatePort } from './ports/port.ts'
import {packageContent, readPackage, type AgentDeclaration, type AgentDeclarations, type PackageDefinition} from './package.ts'
import type {ContentResource} from './content-resources.ts'
import type {InterfaceOffer} from './interfaces.ts'

export type Entry = Readonly<{ name: string; target: string; permissions: readonly string[]; conversation?: true }>
export type BoundComposition = Readonly<{ bindings: readonly Binding[]; exports: readonly Entry[]; captures?: readonly Json[] }>
export type CompositionDescription = Readonly<{entry?: string; resources?: readonly ContentResource[]; interfaces?: readonly InterfaceOffer[]}>
export type CompositionRequirements = Readonly<{
  permissions: readonly Readonly<{id: string; title: string; description: string; available: boolean; reason?: string}>[]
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
export type CompositionLoader = ((read: (ref: string) => Json, root: string, permissions: readonly string[], resources: readonly Binding[], expected?: readonly Target[], captures?: ReadonlyMap<string, Json>, connections?: InstallationConnections) => BoundComposition) & {
  // Presentation metadata comes from the retained composition, independently of
  // whether its resources can currently bind. Exports alone imply no launcher.
  describe?(read: (ref: string) => Json, root: string): CompositionDescription
  inspect?(read: (ref: string) => Json, root: string, resources: readonly Binding[], connections?: InstallationConnections): CompositionRequirements | undefined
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
type Installed = Readonly<{ root: string; installation: Installation; package?: PackageDefinition; agents: AgentDeclarations; description: CompositionDescription; available: boolean; reason?: string }>
type Observed = Readonly<{ installation: Installation; package?: PackageDefinition; description?: CompositionDescription; reason?: string; warning?: string }>
type RetainedExport = Readonly<{prepared: Installed; entry: Entry; agent?: AgentDeclaration & Readonly<{id: string}>}>
type Candidate = {memory: Memory; id: string; installed: Installation; content: ReturnType<typeof packageContent>;
  bound: BoundComposition; projection: {description: CompositionDescription}; publish(): void}

// A root opening pins its preparation when provenance is present. Older or
// explicitly technical openings can establish only matching bindings and grants;
// several matching preparations do not establish which package was invoked.
export function retainedExports(installed: readonly Installed[], opening: Pick<ExecutionView, 'target' | 'permissions' | 'origin'>): readonly RetainedExport[] {
  const {origin, target, permissions} = opening
  const matches = (prepared: Installed, entry: Entry) => entry.target === target.id
    && address(prepared.installation.bindings.find(binding => binding.id === target.id)) === address(target)
    && address(entry.permissions) === address(permissions)
  if (origin !== undefined) {
    if (!isObject(origin) || !hasKeys(origin, ['preparation', 'agent'], ['selection']) || !isReference(origin.preparation!)
      || typeof origin.agent !== 'string' || origin.selection !== undefined && typeof origin.selection !== 'string') return []
    const root = origin.preparation.$ref, prepared = installed.find(item => item.root === root)
    const agent = prepared && Object.hasOwn(prepared.agents, origin.agent) ? prepared.agents[origin.agent] : undefined
    const entry = agent && prepared!.installation.exports.find(entry => entry.name === agent.entry)
    return prepared && agent && entry && matches(prepared, entry) ? [{prepared, entry, agent: {...agent, id: origin.agent}}] : []
  }
  return installed.flatMap(prepared => prepared.installation.exports.filter(entry => matches(prepared, entry)).map(entry => ({prepared, entry})))
}

function resourceWarning(bindings: readonly Binding[]): string | undefined {
  const absent = bindings.flatMap(binding => 'tool' in binding && binding.tool.unavailable ? [binding.id] : [])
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

export function readAgentManifestMigration(value: Json): Readonly<{completed: boolean; unnamed: readonly Reference[]; pendingSource?: Reference}> {
  if (value === null) return {completed: false, unnamed: []}
  if (!isObject(value) || !hasKeys(value, ['completed', 'unnamed'], ['pendingSource']) || typeof value.completed !== 'boolean'
    || !Array.isArray(value.unnamed) || value.unnamed.some(item => !isReference(item))
    || value.pendingSource !== undefined && !isReference(value.pendingSource)) throw new Error('Invalid agent manifest migration record')
  return immutable(value) as Readonly<{completed: boolean; unnamed: readonly Reference[]; pendingSource?: Reference}>
}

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
      || !hasKeys(target, ['definition', 'id', 'kind', 'version', ...('port' in target ? ['port'] : [])])) throw new Error('Invalid installed target')
    targets.set(target.id, target)
    validateDefinition(target.definition)
    if (target.port) validatePort(target.port)
  }
  if (new Set(data.exports.map(entry => entry.name)).size !== data.exports.length) throw new Error('Duplicate installation export')
  for (const entry of data.exports) {
    if (!entry || !hasKeys(entry, ['name', 'permissions', 'target', ...('conversation' in entry ? ['conversation'] : [])])
      || typeof entry.name !== 'string' || !entry.name || targets.get(entry.target)?.kind !== 'step'
      || entry.conversation !== undefined && (entry.conversation !== true || !targets.get(entry.target)?.port?.input || !targets.get(entry.target)?.port?.output)
      || !strings(entry.permissions) || entry.permissions.some((id: string) => !targets.has(id))) throw new Error('Invalid installed export')
  }
  return data
}

function description(root: string, permissions: readonly string[], bound: BoundComposition, packaged?: string, connections?: InstallationConnections): Installation {
  return readInstallation({ implementation: 'installation-v1', composition: reference(root),
    permissions: [...permissions].sort(), bindings: bound.bindings.map(targetOf).sort((a, b) => compare(a.id, b.id)),
    exports: [...bound.exports].sort((a, b) => compare(a.name, b.name)), ...(packaged === undefined ? {} : {package: reference(packaged)}),
    ...(connections ? {connections} : {}) } as Json)
}

// Installation acceptance and current selection are recorded through State.
// Merely retaining installation-shaped content grants no executable authority.
export class Installations implements UpdateOwner<InstallationChange, InstallationReview, InstallationSelection> {
  readonly #history: History
  readonly #state: State
  readonly #bindings: Bindings
  #load: CompositionLoader | undefined
  readonly #installed = new Map<string, Observed>()
  #entries: readonly Installed[] | undefined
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

  static async open(history: History, bindings: Bindings, state = new State(history)): Promise<Installations> {
    const installations = new Installations(history, bindings, state)
    for (let sequence = history.generation; sequence < history.revision; sequence++) for (const event of history.at(sequence).events) {
      const change = stateChange(event)
      if (!change || !['installations', 'selected.installations'].includes(change.namespace)) continue
      const value = await history.value(change.value.$ref)
      if (change.namespace === 'installations') {
        if (change.previous !== 0 || !isReference(value) || change.key !== value.$ref) throw new Error('Invalid installation acceptance')
        const installation = readInstallation(await history.value(value.$ref))
        const packaged = installation.package ? readPackage(await history.value(installation.package.$ref)) : undefined
        if (packaged && packaged.content.$ref !== installation.composition.$ref) throw new Error('Prepared package content does not match its composition')
        installations.#installed.set(value.$ref, {installation, ...(packaged ? {package: packaged} : {})})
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
    return installations
  }

  async bind(load: CompositionLoader): Promise<void> {
    await this.#history.transaction(async transaction => {
      if (this.#load) throw new Error('Composition loader is already configured')
      const candidates = new Bindings(this.#bindings.implementations)
      candidates.prepare(this.#bindings.retained, true)()
      const observations = new Map<string, Observed>()
      for (const [root, observed] of this.#installed) {
        const {installation} = observed
        const content = await this.#history.load(installation.composition.$ref)
        const projection = describe(load, ref => content.get(ref), installation, observed.package)
        try {
          const captures = new Map<string, Json>()
          for (const target of installation.bindings) if (this.#history.has(target.version)) captures.set(target.version, await this.#history.value(target.version))
          const missing = installation.bindings.filter(target => {
            if (target.kind !== 'tool' || !installation.permissions.includes(target.id) || candidates.get(target)) return false
            const current = candidates.get(target.id)?.implementation
            return !current || 'tool' in current && current.tool.unavailable
          })
            .map(target => ({id: target.id, version: target.version, ...(target.port ? {port: target.port} : {}), tool: new UnavailableTool(target)}))
          const expected = new Map(installation.bindings.map(target => [target.id, target]))
          const resources = candidates.implementations.filter(binding => !missing.some(item => item.id === binding.id)).map(binding => {
            const target = expected.get(binding.id)
            return target ? candidates.get(target)?.implementation ?? binding : binding
          })
          const bound = load(ref => content.get(ref), installation.composition.$ref, installation.permissions, Object.freeze([...resources, ...missing]), installation.bindings, captures, installation.connections)
          const rebound = new Map(bound.bindings.map(binding => [binding.id, targetOf(binding)]))
          const changed = installation.bindings.filter(target => !rebound.has(target.id) || address(rebound.get(target.id)) !== address(target))
          // A derived Step identity can change with its dependencies. Prefer a
          // replaced Tool that still has the same ID over the derived mismatch.
          const unavailable = changed.find(target => target.kind === 'tool' && rebound.has(target.id)) ?? changed[0]
          if (unavailable) throw new UnavailableBinding(`Installed resource is unavailable or changed: ${unavailable.id}`)
          if (address(description(installation.composition.$ref, installation.permissions, bound, installation.package?.$ref, installation.connections)) !== root) throw new UnavailableBinding('Installed composition bindings are unavailable or changed')
          const captured = (bound.captures ?? []).filter(value => !this.#history.has(address(value)))
          if (captured.length) await transaction.commit(this.#history.revision,
            captured.map(value => ({type: 'content.added', root: reference(address(value))})), captured)
          candidates.prepare(bound.bindings, true)()
          const warning = resourceWarning(bound.bindings)
          observations.set(root, { installation, ...(observed.package ? {package: observed.package} : {}), ...projection,
            ...(warning ? {warning} : {}) })
        } catch (error) {
          if (!(error instanceof UnavailableBinding)) throw error
          observations.set(root, { installation, ...(observed.package ? {package: observed.package} : {}), ...projection, reason: error.message })
        }
      }
      this.#bindings.prepare(candidates.retained, true)()
      for (const [root, observed] of observations) this.#installed.set(root, observed)
      await this.#migrateAgentDeclarations(transaction)
      this.#load = load
      this.#entries = undefined
    })
  }

  get entries() {
    return this.#entries ??= Object.freeze([...this.#installed].map(([root, observed]) => {
      const reason = this.#load ? observed.reason : 'Composition loader is not configured'
      const message = reason ?? observed.warning
      const description = observed.description ?? {}
      return Object.freeze({ root, installation: observed.installation, description, agents: observed.package?.agents ?? {}, ...(observed.package ? {package: observed.package} : {}),
        available: reason === undefined, ...(message === undefined ? {} : { reason: message }) })
    }))
  }

  get selections(): readonly InstallationSelection[] { return this.#selected ??= Object.freeze([...this.#selections.values()]) }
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

  // Upgrade only selections present at the first opening of this contract.
  // The original content, accepted bindings, grants and executions stay exact;
  // subsequent builds and selections have no routine-to-agent fallback.
  async #migrateAgentDeclarations(transaction: Transaction): Promise<void> {
    let marker = await this.#state.get('machine.migrations', 'agent-manifests')
    const progress = readAgentManifestMigration(marker.value)
    if (progress.completed) return
    const unnamed = [...progress.unnamed]
    // Selection and retained host-source upgrades can run through different
    // openings. Capture only a source that predates this migration record;
    // completing selections must not claim that its owner converted it too.
    let pendingSource = progress.pendingSource
    if (!marker.version) {
      const source = await this.#state.get('machine.configuration', 'source')
      if (source.version) {
        if (!isReference(source.value)) throw new Error('Invalid retained machine configuration source')
        pendingSource = source.value
      }
    }
    const pending = pendingSource === undefined ? {} : {pendingSource}
    // Validate every deterministic conversion before admitting the first one.
    const upgrades = [...this.#selections.values()].flatMap(selection => {
      const previous = selection.preparation && this.#installed.get(selection.preparation)
      if (!previous || previous.package?.agents || !previous.description?.entry) return []
      const entry = previous.installation.exports.find(entry => entry.name === previous.description!.entry)!
      const definition = previous.installation.bindings.find(binding => binding.id === entry.target)!.definition
      const packaged = readPackage({...previous.package,
        name: previous.package?.name ?? `local/agent-${address(selection.id).slice(7, 23)}`,
        version: previous.package?.version ?? '1', implementation: 'package-v1', content: previous.installation.composition,
        agents: {[entry.name]: {title: definition.title ?? definition.name, description: definition.description, entry: entry.name}}})
      const packageRoot = address(packaged), installation = readInstallation({...previous.installation, package: reference(packageRoot)} as Json)
      const preparation = address(installation)
      return [{selection, previous, packaged, packageRoot, installation, preparation}]
    })
    for (const {selection, previous, packaged, packageRoot, installation, preparation} of upgrades) {
      if (!previous.package && !unnamed.some(item => isReference(item) && item.$ref === packageRoot)) unnamed.push(reference(packageRoot))
      const accepted = this.#installed.has(preparation)
      const writes = [
        ...(!accepted ? [{namespace: 'installations', key: preparation, version: 0, value: reference(preparation)}] : []),
        {namespace: 'selected.installations', key: selection.id, version: selection.version,
          value: {content: reference(packageRoot), preparation: reference(preparation)}},
        {namespace: 'machine.migrations', key: 'agent-manifests', version: marker.version, value: {completed: false, unnamed, ...pending}},
      ]
      const results = await this.#state.commitBatch(transaction, writes, [packaged, installation] as Json[])
      marker = results.at(-1)!
      const selected = results.at(-2)!
      this.#installed.set(preparation, {...previous, installation, package: packaged})
      this.#selections.set(selection.id, immutable({id: selection.id, version: selected.version, root: packageRoot, preparation}))
    }
    await this.#state.commit(transaction, 'machine.migrations', 'agent-manifests', marker.version, {completed: true, unnamed, ...pending})
    this.#selected = undefined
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
      if (previous && packaged?.name !== previous.name) {
        const migration = await this.#state.get('machine.migrations', 'agent-manifests')
        const unnamed = readAgentManifestMigration(migration.value).unnamed.some(root => root.$ref === current.root)
        // A historical unnamed installation can adopt its first distribution
        // identity explicitly. The exact retained migration witness limits this
        // exception; selecting a named release restores ordinary name checking.
        if (!packaged || !unnamed) throw new Error('An installed package update must retain its distribution name; use a separate selection for another package')
      }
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
      generation: this.#history.generation, activation: selection.permissions === undefined ? 'new-instances' : 'next-host-open', conditions}, held, evidence)})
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
      return result
  }

  async prepare(bytes: Uint8Array, permissions: readonly string[], connections?: InstallationConnections): Promise<string> {
    const held = bytes.slice(), grants = immutable(permissions), selected = readInstallationConnections(connections)
    const {memory, root} = importBundle(held)
    return this.#history.transaction(transaction => this.#accept(transaction, this.#candidate(memory, root, grants, selected)))
  }

  #candidate(memory: Memory, root: string, grants: readonly string[], selected?: InstallationConnections): Candidate {
      if (!this.#load) throw new Error('No composition loader is configured')
      const content = packageContent(ref => memory.get(ref), root)
      const bound = this.#load(ref => memory.get(ref), content.root, grants, Object.freeze(this.#bindings.implementations), undefined, undefined, selected)
      const installed = description(content.root, grants, bound, content.package ? root : undefined, selected), id = memory.put(installed)
      const projection = describe(this.#load, ref => memory.get(ref), installed, content.package)
      const publish = this.#bindings.prepare(bound.bindings)
      return {memory, id, installed, content, bound, projection, publish}
  }

  async #accept(transaction: Transaction, candidate: Candidate): Promise<string> {
      const {memory, id, installed, content, bound, projection, publish} = candidate
      if (!this.#installed.has(id)) await this.#state.commit(transaction, 'installations', id, 0, reference(id),
        [...Array.from(memory.closure(id), ref => memory.get(ref)), ...bound.captures ?? []])
      publish()
      const warning = resourceWarning(bound.bindings)
      this.#installed.set(id, { installation: installed, ...(content.package ? {package: content.package} : {}), ...projection,
        ...(warning ? {warning} : {}) })
      this.#entries = undefined
      return id
  }

  // Host opening retries only selected content preparation, which performs no
  // external work. Every request uses its saved ceiling and the current loader's
  // authority checks. A removal/edited request wins before this transaction.
  async prepareRequested(): Promise<void> {
    for (const selected of this.selections.filter(item => item.permissions !== undefined)) {
      await this.#history.transaction(async transaction => {
        if (this.#selections.get(selected.id)?.version !== selected.version) return
        const memory = await this.#history.load(selected.root!)
        let candidate
        try {candidate = this.#candidate(memory, selected.root!, selected.permissions!, selected.connections)}
        catch (error) {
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
    const inspected = this.#load?.inspect?.(ref => content.get(ref), packaged.root, this.#bindings.implementations, selected)
    const needs = inspected ?? (!packaged.package.agents && !selected ? {permissions: [], problems: [], exports: []} : undefined)
    if (!needs) throw new Error('This machine cannot inspect the composition’s installation requirements')
    const missing = Object.entries(packaged.package.agents ?? {}).filter(([, agent]) => !needs.exports.includes(agent.entry))
    return immutable({root, package: packaged.package, permissions: needs.permissions, exports: needs.exports,
      ...(needs.requirements ? {requirements: needs.requirements} : {}),
      problems: [...needs.problems, ...missing.map(([id, agent]) => `Agent ${id} requires an exported entry: ${agent.entry}`)]})
  }

  entry(root: string, name: string): Entry {
    if (!this.#load) throw new Error('Installed execution requires a configured composition loader')
    const installed = this.#installed.get(root)
    if (installed?.reason !== undefined) throw new UnavailableBinding(installed.reason)
    const entry = installed?.installation.exports.find(entry => entry.name === name)
    // Name what the root does export: an internal routine of a composition is reached only through an export.
    if (!entry) throw new Error(installed
      ? `Unknown installed export: ${JSON.stringify(name)}. Public exports of this prepared root: ${installed.installation.exports.map(item => item.name).join(', ') || 'none'}. A routine that is not exported is reached only through an export that calls it.`
      : 'Unknown installed export: no accepted preparation has this root')
    return entry
  }
}
