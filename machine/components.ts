import type {State, StateValue} from './history/state.ts'
import {address, immutable, type Json} from './memory/value.ts'
import {hasKeys, isObject} from '../utils/object.ts'
import {isReference, type Reference} from './memory/memory.ts'
import {validateDefinition, validateSchema, validateValue, type Schema} from './control/tool-definition.ts'
import {readPackageMetadata} from './package.ts'
import type {PermissionSelection} from './permissions.ts'
import type {InstalledComponentView} from './ui/components.ts'

export type ComponentPackage = Readonly<{
  id: string
  revision: string
  dependencies: readonly string[]
  capabilities: readonly string[]
  release?: Reference
  configuration?: Schema
}>
export type ComponentRequest = Readonly<{
  package: string
  revision: string
  enabled: boolean
  configuration?: Json
  dependencies?: Readonly<Record<string, string>>
}>
export type ComponentSelection = Readonly<{
  package: ComponentPackage
  enabled: boolean
  configuration?: Json
  dependencies: Readonly<Record<string, string>>
}>
export type ComponentRecord = Readonly<{id: string; version: number; selection: ComponentSelection | null}>
export type ComponentPlan = Readonly<{record: ComponentRecord; available: boolean; reason?: string}>
// Ready means that this revision's contributions were bound. Service health and
// operation results remain separate observations with their original owners.
export type ComponentObservation = {id: string; revision: string | null; appliedVersion: number;
  status: 'pending' | 'ready' | 'failed' | 'unavailable'; reason?: string}
export type ComponentActivation = Readonly<{bindings: readonly ComponentObservation[]; views: readonly InstalledComponentView[]; services: readonly Json[]}>
export type ComponentSnapshot = Readonly<{contract: 'components-v1'; packages: readonly ComponentPackage[]; selections: readonly ComponentRecord[];
  permissions: Readonly<{selected: PermissionSelection; applied: PermissionSelection}>;
  activation: ComponentActivation; application: 'next-host-open'}>
const namespace = 'machine.components'
const name = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9._:/-]{1,128}$/.test(value)
const names = (value: unknown): value is readonly string[] => Array.isArray(value) && value.every(name) && new Set(value).size === value.length

function readPackage(value: unknown): ComponentPackage {
  if (!isObject(value) || !hasKeys(value, ['id', 'revision', 'dependencies', 'capabilities', ...('release' in value ? ['release'] : []), ...('configuration' in value ? ['configuration'] : [])])
    || typeof value.revision !== 'string' || !value.revision.length || value.revision.length > 256
    || !names(value.dependencies) || !names(value.capabilities)
    || value.release !== undefined && (!isReference(value.release as Json) || (value.release as Reference).$ref !== value.revision)) throw new Error('Invalid component package')
  readPackageMetadata({name: value.id, version: '1'})
  if (value.configuration !== undefined) validateSchema(value.configuration as Schema)
  return immutable(value) as ComponentPackage
}

function selection(value: unknown): ComponentSelection {
  if (!isObject(value) || !hasKeys(value, ['package', 'enabled', 'dependencies', ...('configuration' in value ? ['configuration'] : [])])
    || typeof value.enabled !== 'boolean' || !isObject(value.dependencies)) throw new Error('Invalid retained component selection')
  const pkg = readPackage(value.package)
  if (Object.keys(value.dependencies).length !== pkg.dependencies.length
    || pkg.dependencies.some(role => !name((value.dependencies as Record<string, unknown>)[role]))) throw new Error('Component dependencies must bind every declared package requirement')
  return immutable(value) as ComponentSelection
}

function record(id: string, state: StateValue): ComponentRecord {
  return {id, version: state.version, selection: state.value === null ? null : selection(state.value)}
}

// State is authoritative for installed instances. This owner stores no process
// handles or observed readiness; those belong to the selected implementation.
export class ComponentManager {
  readonly #state: State
  readonly #packages: ComponentPackage[]
  #opening: Promise<this> | undefined
  get packages(): readonly ComponentPackage[] {return Object.freeze([...this.#packages])}

  constructor(state: State, packages: readonly ComponentPackage[]) {
    this.#state = state
    this.#packages = packages.map(readPackage)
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
          const item = readPackage((await this.#state.get('machine.component-packages', key)).value)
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
    await this.open()
    const item = readPackage(input)
    if (!item.release || this.#packages.some(pkg => pkg.id === item.id && !pkg.release)) throw new Error('Acquired packages cannot replace a shipped component identity')
    const key = address([item.id, item.revision]), held = await this.#state.get('machine.component-packages', key)
    if (held.version) {
      if (address(held.value) !== address(item)) throw new Error('Component package revision cannot change meaning')
    } else await this.#state.set('machine.component-packages', key, 0, item as Json, signal)
    if (!this.#packages.some(pkg => pkg.id === item.id && pkg.revision === item.revision)) this.#packages.push(item)
  }

  async defaults(instances: readonly Readonly<{id: string; selection: ComponentRequest}>[]): Promise<void> {
    for (const instance of instances) {
      const current = await this.read(instance.id)
      // A removal is a real selection. A changed distribution never resurrects it.
      if (!current.version) await this.select(instance.id, 0, instance.selection)
    }
  }

  async read(id: string): Promise<ComponentRecord> {
    if (!name(id)) throw new Error('Invalid component installation identity')
    return record(id, await this.#state.get(namespace, id))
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

  async select(id: string, version: number, request: ComponentRequest | null, signal?: AbortSignal): Promise<ComponentRecord> {
    await this.open()
    if (!name(id)) throw new Error('Invalid component installation identity')
    let value: ComponentSelection | null = null
    if (request !== null) {
      if (!isObject(request) || !hasKeys(request, ['package', 'revision', 'enabled',
        ...('configuration' in request ? ['configuration'] : []), ...('dependencies' in request ? ['dependencies'] : [])])
        || typeof request.package !== 'string' || typeof request.revision !== 'string' || typeof request.enabled !== 'boolean'
        || request.dependencies !== undefined && !isObject(request.dependencies)) throw new Error('Select an exact package, revision, enabled state and optional configuration and dependency bindings')
      const pkg = this.#packages.find(item => item.id === request.package && item.revision === request.revision)
      if (!pkg) throw new Error('Exact component package revision is not available')
      if (pkg.release) for (const capability of pkg.capabilities) validateDefinition({name: id + '.' + capability, description: ''})
      if (pkg.configuration) validateValue(request.configuration ?? null, pkg.configuration, '$.configuration')
      value = selection({package: pkg, enabled: request.enabled,
        dependencies: request.dependencies ?? Object.fromEntries(pkg.dependencies.map(role => [role, role])),
        ...('configuration' in request ? {configuration: request.configuration} : {})})
      if (Object.values(value.dependencies).includes(id)) throw new Error('A component installation cannot depend on itself')
    }
    return record(id, await this.#state.set(namespace, id, version, value as Json, signal))
  }

  async plan(): Promise<ReadonlyMap<string, ComponentPlan>> {
    await this.open()
    const selections = new Map((await this.list()).map(item => [item.id, item]))
    const result = new Map<string, ComponentPlan>(), visiting = new Set<string>()
    const visit = (id: string): boolean => {
      if (visiting.has(id)) return false
      if (result.has(id)) return result.get(id)!.available
      const record = selections.get(id)
      if (!record) return false
      const chosen = record.selection
      let reason = chosen === null ? 'Component was removed' : !chosen.enabled ? 'Component is disabled'
        : !this.#packages.some(item => item.id === chosen.package.id && item.revision === chosen.package.revision
          && address(item) === address(chosen.package)) ? 'Selected package revision is unavailable' : undefined
      visiting.add(id)
      if (!reason) for (const [role, dependency] of Object.entries(chosen!.dependencies)) {
        if (!visit(dependency) || selections.get(dependency)?.selection?.package.id !== role) {
          reason = 'Required component is unavailable or incompatible: ' + dependency; break
        }
      }
      visiting.delete(id)
      result.set(id, {record, available: reason === undefined, ...(reason ? {reason} : {})})
      return reason === undefined
    }
    for (const id of selections.keys()) visit(id)
    return result
  }
}
