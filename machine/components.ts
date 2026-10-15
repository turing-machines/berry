import type {State, StateValue, StateCondition, StateWrite} from './history/state.ts'
import {address, immutable, type Json} from './memory/value.ts'
import {hasKeys, isObject, mergeConfiguration} from '../utils/object.ts'
import {isReference, type Reference} from './memory/memory.ts'
import {validateDefinition, validateSchema, validateValue, type Schema} from './control/tool-definition.ts'
import {readPackageMetadata} from './package.ts'
import type {PermissionSelection} from './permissions.ts'
import type {InstalledComponentView} from './ui/components.ts'
import type {ResourceDescription, ResourceObservation} from './resource.ts'
import type {DeviceDescription} from './device.ts'
import type {ModelResourceDescription} from './models/resource.ts'
import {componentCapabilities} from './component-capabilities.ts'
import {reviewUpdate, requireUpdateReview, type UpdateOwner, type UpdateReview} from './updates.ts'

export type ComponentPresentation = Readonly<{
  name: string
  description: string
  publisher: string
  version: string
  family: string
}>
export type ComponentCredential = Readonly<{path: readonly string[]; destination: string; environment?: readonly string[]; managed?: boolean}>
export type ComponentPackage = Readonly<{
  id: string
  revision: string
  dependencies: readonly string[]
  optionalDependencies?: readonly string[]
  capabilities: readonly string[]
  release?: Reference
  configuration?: Schema
  presentation?: ComponentPresentation
  contracts?: readonly string[]
  credentials?: readonly ComponentCredential[]
  secretUses?: readonly string[]
  defaults?: Json
  execution?: 'host-module-v1'
}>
export type ComponentRequest = Readonly<{
  package: string
  revision: string
  enabled: boolean
  configuration?: Json
  dependencies?: Readonly<Record<string, string>>
  trusted?: boolean
}>
export type ComponentSelection = Readonly<{
  package: ComponentPackage
  enabled: boolean
  configuration?: Json
  dependencies: Readonly<Record<string, string>>
  trusted?: boolean
}>
export type ComponentRecord = Readonly<{id: string; version: number; selection: ComponentSelection | null}>
export type ComponentPlan = Readonly<{record: ComponentRecord; available: boolean; reason?: string}>
export type ComponentCheck = Readonly<{selection: ComponentRecord; revision: number;
  affected: readonly Readonly<{id: string; available: boolean; capabilities: readonly string[]; reason?: string}>[]}>
export type ComponentChange = Readonly<{id: string; version: number; selection: ComponentRequest | null}>
export type ComponentUpdate = ComponentCheck & UpdateReview
export type ComponentReview = ComponentUpdate & Readonly<{
  applications: readonly Readonly<{id: string; preparation: string; capabilities: readonly string[]; uncertain: boolean}>[];
  retainedPreparations: number}>
// Ready means that this revision's contributions were bound. Service health and
// operation results remain separate observations with their original owners.
export type ComponentObservation = {id: string; revision: string | null; appliedVersion: number;
  status: 'pending' | 'ready' | 'failed' | 'unavailable'; reason?: string;
  capabilities?: readonly string[]; providers?: readonly string[]; resources?: readonly (ResourceDescription | DeviceDescription | ModelResourceDescription)[];
  details?: readonly ({status: 'observed'; value: Json} | {status: 'unavailable'})[];
  resourceError?: string; refreshableResources?: boolean; resourceObservations?: readonly ResourceObservation[]}
export type ComponentActivation = Readonly<{bindings: readonly ComponentObservation[]; views: readonly InstalledComponentView[]; services: readonly Json[]}>
export type ComponentSnapshot = Readonly<{contract: 'components-v1'; packages: readonly ComponentPackage[]; selections: readonly ComponentRecord[];
  permissions: Readonly<{selected: PermissionSelection; applied: PermissionSelection}>;
  activation: ComponentActivation; application: 'next-host-open'}>
const namespace = 'machine.components'
const name = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9._:/-]{1,128}$/.test(value)
const names = (value: unknown): value is readonly string[] => Array.isArray(value) && value.every(name) && new Set(value).size === value.length

export function readComponentDescriptor(value: unknown): ComponentPackage {
  if (!isObject(value) || !hasKeys(value, ['id', 'revision', 'dependencies', 'capabilities',
    ...['release', 'configuration', 'presentation', 'contracts', 'defaults', 'execution', 'optionalDependencies', 'credentials', 'secretUses'].filter(key => key in value)])
    || typeof value.revision !== 'string' || !value.revision.length || value.revision.length > 256
    || !names(value.dependencies) || !Array.isArray(value.capabilities)
    || new Set(value.capabilities).size !== value.capabilities.length
    || value.capabilities.some(capability => !name(capability) && !(typeof capability === 'string'
      && capability.startsWith('{id}.') && name(capability.slice(5)) && (!value.release || value.execution === 'host-module-v1')))
    || value.release !== undefined && (!isReference(value.release as Json) || (value.release as Reference).$ref !== value.revision)) throw new Error('Invalid component package')
  readPackageMetadata({name: value.id, version: '1'})
  if (value.configuration !== undefined) validateSchema(value.configuration as Schema)
  if (value.contracts !== undefined && !names(value.contracts)) throw new Error('Invalid component contract declarations')
  if (value.optionalDependencies !== undefined && (!names(value.optionalDependencies) || value.optionalDependencies.some(role => (value.dependencies as string[]).includes(role))))
    throw new Error('Optional component dependencies must be distinct from required dependencies')
  if (value.execution !== undefined && (value.execution !== 'host-module-v1' || !value.release)) throw new Error('Unsupported acquired component execution profile')
  if (value.presentation !== undefined) {
    const fields = ['name', 'description', 'publisher', 'version', 'family']
    if (!isObject(value.presentation) || !hasKeys(value.presentation, fields)
      || fields.some(key => typeof (value.presentation as Record<string, unknown>)[key] !== 'string'
        || !(value.presentation as Record<string, string>)[key]!.trim()
        || (value.presentation as Record<string, string>)[key]!.length > (key === 'description' ? 4096 : 256)))
      throw new Error('Component presentation requires a name, description, publisher, version and family')
  }
  if (value.secretUses !== undefined && (!Array.isArray(value.secretUses) || value.secretUses.some(use => typeof use !== 'string' || !use || use.length > 512
    || use === '*' || use.slice(0, -1).includes('*')))) throw new Error('Invalid runtime secret destinations')
  if (value.credentials !== undefined && (!Array.isArray(value.credentials) || value.credentials.length > 32 || value.credentials.some(field => !isObject(field)
    || !hasKeys(field, ['path', 'destination'], ['environment', 'managed']) || field.managed !== undefined && typeof field.managed !== 'boolean' || !Array.isArray(field.path) || !field.path.length || field.path.length > 32
    || field.path.some(key => typeof key !== 'string' || !key || key.length > 128) || typeof field.destination !== 'string' || !field.destination || field.destination.includes('*')
    || field.environment !== undefined && (!Array.isArray(field.environment) || field.environment.some(name => typeof name !== 'string' || !/^[A-Z][A-Z0-9_]*$/.test(name))))))
    throw new Error('Invalid component credential fields')
  if (value.defaults !== undefined) {
    if (!value.configuration) throw new Error('Component defaults require a configuration schema')
    validateValue(value.defaults, value.configuration as Schema, '$.defaults')
  }
  return immutable(value) as ComponentPackage
}

// Presentation may improve without substituting an executable revision or
// rewriting a retained selection. All behavioral declarations remain exact.
export function componentMeaning(pkg: ComponentPackage): string {
  const {presentation: _presentation, ...meaning} = pkg
  return address(meaning)
}

function selection(value: unknown): ComponentSelection {
  if (!isObject(value) || !hasKeys(value, ['package', 'enabled', 'dependencies', ...['configuration', 'trusted'].filter(key => key in value)])
    || typeof value.enabled !== 'boolean' || !isObject(value.dependencies)
    || value.trusted !== undefined && typeof value.trusted !== 'boolean') throw new Error('Invalid retained component selection')
  const pkg = readComponentDescriptor(value.package)
  if (Object.keys(value.dependencies).some(role => ![...pkg.dependencies, ...pkg.optionalDependencies ?? []].includes(role))
    || Object.values(value.dependencies).some(id => !name(id))
    || pkg.dependencies.some(role => !name((value.dependencies as Record<string, unknown>)[role]))) throw new Error('Component dependencies must bind every required role and only declared optional roles')
  return immutable(value) as ComponentSelection
}

function record(id: string, state: StateValue): ComponentRecord {
  return {id, version: state.version, selection: state.value === null ? null : selection(state.value)}
}

// State is authoritative for installed instances. This owner stores no process
// handles or observed readiness; those belong to the selected implementation.
export class ComponentManager implements UpdateOwner<ComponentChange, ComponentUpdate, ComponentRecord> {
  readonly #state: State
  readonly #packages: ComponentPackage[]
  #opening: Promise<this> | undefined
  get packages(): readonly ComponentPackage[] {return Object.freeze([...this.#packages])}

  constructor(state: State, packages: readonly ComponentPackage[]) {
    this.#state = state
    this.#packages = packages.map(readComponentDescriptor)
    const identities = new Set<string>()
    for (const item of this.#packages) {
      const key = address([item.id, item.revision])
      if (identities.has(key)) throw new Error('Duplicate component package revision')
      identities.add(key)
    }
  }

  open(): Promise<this> {
    return this.#opening ??= (async () => {
      let after = ''
      for (;;) {
        const keys = this.#state.keys('machine.component-packages', '', after, 256)
        for (const key of keys) {
          const item = readComponentDescriptor((await this.#state.get('machine.component-packages', key)).value)
          if (!item.release || key !== address([item.id, item.revision])
            || this.#packages.some(pkg => pkg.id === item.id && !pkg.release)) throw new Error('Invalid acquired component package')
          if (!this.#packages.some(pkg => pkg.id === item.id && pkg.revision === item.revision)) this.#packages.push(item)
        }
        if (keys.length < 256) break
        after = keys.at(-1)!
      }
      return this
    })()
  }

  async publish(input: ComponentPackage, signal?: AbortSignal): Promise<void> {
    const item = readComponentDescriptor(input)
    await this.open()
    if (!item.release || this.#packages.some(pkg => pkg.id === item.id && !pkg.release)) throw new Error('Acquired packages cannot replace a shipped component identity')
    const key = address([item.id, item.revision]), held = await this.#state.get('machine.component-packages', key)
    if (held.version) {
      if (address(held.value) !== address(item)) throw new Error('Component package revision cannot change meaning')
    } else await this.#state.set('machine.component-packages', key, 0, item as Json, signal)
    if (!this.#packages.some(pkg => pkg.id === item.id && pkg.revision === item.revision)) this.#packages.push(item)
  }

  async initialize(instances: readonly Readonly<{id: string; selection: ComponentRequest}>[]): Promise<void> {
    instances = immutable(instances)
    let initialization = await this.#state.get('machine.configuration', 'components')
    if (initialization.value === true) return
    if (!initialization.version || initialization.value === false) {
      // Existing machines retain their exact installed set. For a new machine,
      // retain an interrupted initialization before selecting any of its parts.
      // Reset may retain account custody installations while explicitly asking
      // to initialize fresh distribution defaults. Existing selections, including
      // tombstones, still win over every proposed default.
      const pending = initialization.value !== false && (await this.list()).length ? [] : instances
      initialization = await this.#state.set('machine.configuration', 'components', initialization.version, pending as Json)
    }
    if (!Array.isArray(initialization.value)) throw new Error('Invalid component initialization record')
    for (const instance of initialization.value as unknown as typeof instances) {
      const current = await this.read(instance.id)
      // A removal is a real selection. A changed distribution never resurrects it.
      if (!current.version) await this.select(instance.id, 0, instance.selection)
    }
    await this.#state.set('machine.configuration', 'components', initialization.version, true)
  }

  async read(id: string): Promise<ComponentRecord> {
    if (!name(id)) throw new Error('Invalid component installation identity')
    return record(id, await this.#state.get(namespace, id))
  }

  // The History version since which this instance has selected the same
  // package and configuration. A new package revision is software; another
  // configuration can name another account, mailbox or path.
  async configured(id: string): Promise<number> {
    const current = await this.read(id), resource = (value: ComponentSelection | null) =>
      address({package: value?.package.id ?? null, configuration: value?.configuration ?? null})
    let since = current.version
    try {
      for await (const prior of this.#state.versions(namespace, id)) {
        if (resource(record(id, prior).selection) !== resource(current.selection)) break
        since = prior.version
      }
    } catch {
      // An earlier generation or an unreadable predecessor bounds the proof.
    }
    return since
  }

  async list(): Promise<readonly ComponentRecord[]> {
    const result: ComponentRecord[] = []
    let after = ''
    for (;;) {
      const keys = this.#state.keys(namespace, '', after, 256)
      for (const key of keys) result.push(await this.read(key))
      if (keys.length < 256) return result
      after = keys.at(-1)!
    }
  }

  async select(id: string, version: number, request: ComponentRequest | null, signal?: AbortSignal, conditions: readonly StateCondition[] = []): Promise<ComponentRecord> {
    conditions = immutable(conditions)
    const write = await this.selectionWrite(id, version, request)
    return record(id, await this.#state.set(namespace, id, version, write.value, signal,
      [{namespace: 'selected.installations', key: id, version: 0}, ...conditions]))
  }

  // The same validation can participate in an existing State batch alongside
  // public package selection. It does not admit or activate a component itself.
  async selectionWrite(id: string, version: number, request: ComponentRequest | null): Promise<StateWrite> {
    request = immutable(request)
    await this.open()
    if (!name(id)) throw new Error('Invalid component installation identity')
    if ((await this.#state.get('selected.installations', id)).version) throw new Error('Package instance identity belongs to a behavioral installation: ' + id)
    const value = this.#selection(id, request)
    return immutable({namespace, key: id, version, value: value as Json})
  }

  async reviewUpdate(request: ComponentChange): Promise<ComponentUpdate> {
    const held = immutable(request)
    const conditions = ['machine.components', 'machine.component-packages', 'selected.installations', 'installations']
      .map(namespace => ({namespace, version: this.#state.version(namespace)}))
    const check = await this.check(held.id, held.version, held.selection)
    if (conditions.some(condition => this.#state.version(condition.namespace) !== condition.version))
      throw new Error('The configuration changed during review; review again before applying')
    return immutable({...check, ...reviewUpdate({owner: 'component', machineId: this.#state.machineId,
      generation: this.#state.generation, activation: 'next-host-open', conditions}, held, check)})
  }

  async applyUpdate(request: ComponentChange, review: string): Promise<ComponentRecord> {
    const held = immutable(request), current = await this.reviewUpdate(held)
    requireUpdateReview(review, current)
    return this.select(held.id, held.version, held.selection, undefined, current.update.conditions)
  }

  #selection(id: string, request: ComponentRequest | null): ComponentSelection | null {
    let value: ComponentSelection | null = null
    if (request !== null) {
      if (!isObject(request) || !hasKeys(request, ['package', 'revision', 'enabled',
        ...['configuration', 'dependencies', 'trusted'].filter(key => key in request)])
        || typeof request.package !== 'string' || typeof request.revision !== 'string' || typeof request.enabled !== 'boolean'
        || request.dependencies !== undefined && !isObject(request.dependencies)
        || request.trusted !== undefined && typeof request.trusted !== 'boolean') throw new Error('Select an exact package, revision, enabled state and optional configuration, trust and dependency bindings')
      const pkg = this.#packages.find(item => item.id === request.package && item.revision === request.revision)
      if (!pkg) throw new Error('Exact component package revision is not available')
      if (pkg.execution && request.enabled && request.trusted !== true) throw new Error('This exact release executes host code. Explicitly trust it before enabling the installation')
      const capabilities = componentCapabilities(pkg, id)
      if (new Set(capabilities).size !== capabilities.length) throw new Error('Component capability names collide in this installation')
      for (const capability of capabilities) validateDefinition({name: capability, description: ''})
      const effective = mergeConfiguration(pkg.defaults, request.configuration)
      if (pkg.configuration) validateValue(effective ?? null, pkg.configuration, '$.configuration')
      value = selection({package: pkg, enabled: request.enabled,
        dependencies: request.dependencies ?? Object.fromEntries(pkg.dependencies.map(role => [role, role])),
        ...(request.trusted === undefined ? {} : {trusted: request.trusted}),
        ...(request.configuration !== undefined ? {configuration: request.configuration} : {})})
      if (Object.values(value.dependencies).includes(id)) throw new Error('A component installation cannot depend on itself')
    }
    return value
  }

  // Dry-run uses exactly the selection and dependency laws used by activation.
  // It neither imports a release nor runs a constructor or external operation.
  async check(id: string, version: number, request: ComponentRequest | null): Promise<ComponentCheck> {
    request = immutable(request)
    await this.open()
    if (!name(id)) throw new Error('Invalid component installation identity')
    if ((await this.#state.get('selected.installations', id)).version) throw new Error('Package instance identity belongs to a behavioral installation: ' + id)
    const revision = this.#state.version(namespace), records = new Map((await this.list()).map(item => [item.id, item]))
    if (!Number.isSafeInteger(version) || version < 0 || (records.get(id)?.version ?? 0) !== version || revision !== this.#state.version(namespace))
      throw new Error('Component version conflict: read the current selection before reviewing changes')
    const proposed: ComponentRecord = {id, version, selection: this.#selection(id, request)}
    const next = new Map(records).set(id, proposed), plan = this.#plan(next)
    const affected = new Set([id])
    // Include consumers on either side of a changed dependency edge.
    for (let changed = true; changed;) {
      changed = false
      for (const item of [...records.values(), ...next.values()]) if (!affected.has(item.id)
        && Object.values(item.selection?.dependencies ?? {}).some(dependency => affected.has(dependency))) {
        affected.add(item.id); changed = true
      }
    }
    return immutable({selection: proposed, revision, affected: [...affected].sort().map(id => {
      const after = plan.get(id)!
      const capabilities = new Set([records.get(id), next.get(id)].flatMap(item => item?.selection
        ? componentCapabilities(item.selection.package, item.id) : []))
      return {id, available: after.available, capabilities: [...capabilities].sort(), ...(after.reason ? {reason: after.reason} : {})}
    })})
  }

  async plan(): Promise<ReadonlyMap<string, ComponentPlan>> {
    await this.open()
    const selections = new Map((await this.list()).map(item => [item.id, item]))
    return this.#plan(selections)
  }

  #plan(selections: ReadonlyMap<string, ComponentRecord>): ReadonlyMap<string, ComponentPlan> {
    const result = new Map<string, ComponentPlan>(), visiting = new Set<string>()
    const visit = (id: string): boolean => {
      if (visiting.has(id)) return false
      if (result.has(id)) return result.get(id)!.available
      const record = selections.get(id)
      if (!record) return false
      const chosen = record.selection
      let reason = chosen === null ? 'Component was removed' : !chosen.enabled ? 'Component is disabled'
        : chosen.package.execution && chosen.trusted !== true ? 'Selected host code is not trusted'
        : !this.#packages.some(item => item.id === chosen.package.id && item.revision === chosen.package.revision
          && componentMeaning(item) === componentMeaning(chosen.package)) ? 'Selected package revision is unavailable' : undefined
      visiting.add(id)
      if (!reason) for (const [role, dependency] of Object.entries(chosen!.dependencies)) {
        const provider = selections.get(dependency)?.selection?.package
        if (!visit(dependency) || provider?.id !== role && !provider?.contracts?.includes(role)) {
          reason = 'Required component is unavailable or incompatible: ' + dependency; break
        }
      }
      visiting.delete(id)
      const configuration = chosen ? mergeConfiguration(chosen.package.defaults, chosen.configuration) : undefined
      result.set(id, {record: chosen ? {...record, selection: {...chosen, ...(configuration === undefined ? {} : {configuration})}} : record,
        available: reason === undefined, ...(reason ? {reason} : {})})
      return reason === undefined
    }
    for (const id of selections.keys()) visit(id)
    return result
  }
}
