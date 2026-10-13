import {modelConnection, modelDefaults, readModelRoles} from './model-defaults.ts'
import {readPackageMetadata} from '../machine/package.ts'
import {hasKeys, isObject} from '../utils/object.ts'
import {immutable, type Json} from '../machine/memory/value.ts'
import type {Reference} from '../machine/memory/memory.ts'
import {validateLimits, type Limits, type ChildLimits} from '../machine/control/limits.ts'

export type PackageRequest = Readonly<{package: string; id?: string; config?: Json;
  enabled?: boolean; dependencies?: Readonly<Record<string, string>>; trusted?: boolean}>
export type HostConfiguration = Readonly<{packages: readonly (PackageRequest & Readonly<{content?: Reference; component?: Reference}>)[]; capabilities?: readonly string[]; limits?: ChildLimits; models?: NonNullable<MachineConfig['models']>}>

// Platform conditions belong to authoring configuration and are resolved once.
// Saved selections contain concrete packages; reopening never reselects a backend.
export function readPackageRequests(value: unknown, platform?: string): readonly PackageRequest[] {
  if (!Array.isArray(value)) throw new Error('Machine packages must be a list')
  for (const item of value) {
    if (!isObject(item) || !hasKeys(item, ['package'], ['id', 'config', 'enabled', 'dependencies', 'trusted', 'platforms'])
      || typeof item.package !== 'string' || !item.package.trim()
      || item.id !== undefined && (typeof item.id !== 'string' || !item.id.trim())
      || item.enabled !== undefined && typeof item.enabled !== 'boolean'
      || item.trusted !== undefined && typeof item.trusted !== 'boolean'
      || item.platforms !== undefined && (!Array.isArray(item.platforms) || !item.platforms.length
        || item.platforms.some(platform => typeof platform !== 'string' || !/^[a-z0-9_-]+$/.test(platform)) || new Set(item.platforms).size !== item.platforms.length)
      || item.dependencies !== undefined && (!isObject(item.dependencies) || Object.values(item.dependencies).some(id => typeof id !== 'string' || !id)))
      throw new Error('A package selection requires package and optional id, config, enabled, dependencies, trust and host platforms')
    if (item.platforms !== undefined && platform === undefined)
      throw new Error('Host platform conditions are resolved during assembly construction; select one concrete package when editing an existing machine')
  }
  return immutable(value.filter(item => item.platforms === undefined || item.platforms.includes(platform))
    .map(({platforms: _platforms, ...request}) => request)) as readonly PackageRequest[]
}

export type MachineConfig = Readonly<{
  models?: Readonly<{preference: readonly string[]; account?: readonly string[]}>
  capabilities?: readonly string[]
  packages: readonly (Omit<PackageRequest, 'id'> & Readonly<{source?: string}>)[]
  entry: string | null
  startup?: true
  permissions: readonly string[]
  limits: Omit<Limits, 'deadline'> & Readonly<{ timeout: number }>
}>

const strings = (value: unknown): value is readonly string[] => Array.isArray(value)
  && value.every(item => typeof item === 'string' && item.trim()) && new Set(value).size === value.length

export function validateMachineConfiguration(data: Pick<MachineConfig, 'entry' | 'startup' | 'permissions' | 'limits' | 'capabilities'> & {
  packages?: readonly Readonly<{package: string; id?: string; content?: Reference}>[]
}): void {
  if (data.entry !== null && (typeof data.entry !== 'string' || !data.entry.trim()) || !strings(data.permissions)
    || data.capabilities !== undefined && !strings(data.capabilities)
    || data.startup !== undefined && data.startup !== true
    || data.startup && data.entry === null
    || !data.limits || !hasKeys(data.limits, ['calls', 'concurrency', 'steps', 'timeout'])) throw new Error('Invalid assembly declaration')
  const { timeout, ...limits } = data.limits
  validateLimits({ ...limits, deadline: timeout }, 0)
  for (const {id, content} of data.packages ?? []) if (content && id && data.capabilities?.includes(id))
    throw new Error('Assembly installation and component names collide: ' + id)
  const ids = data.packages?.flatMap(item => item.id ? [item.id] : []) ?? []
  if (new Set(ids).size !== ids.length) throw new Error('Duplicate machine package instance')
}

export function readMachineConfig(value: unknown, platform: string): MachineConfig {
  if (!isObject(value) || !hasKeys(value, ['permissions', 'limits'], ['packages', 'models', 'capabilities', 'entry', 'startup'])) throw new Error('Invalid machine configuration')
  if (value.packages !== undefined && !isObject(value.packages)) throw new Error('Machine packages must be a map keyed by package name')
  const packages = Object.entries(value.packages ?? {}).flatMap(([name, item]) => {
    if (!isObject(item) || !hasKeys(item, ['version'], ['source', 'config', 'enabled', 'dependencies', 'trusted', 'platforms']))
      throw new Error('A machine package requires version and optional source, config, enabled, dependencies, trusted and platforms; no separate id')
    readPackageMetadata({name, version: item.version})
    if (item.source !== undefined && (typeof item.source !== 'string' || !item.source.trim())) throw new Error('Package source must be a path to package.yaml')
    const {version, source, ...settings} = item
    return readPackageRequests([{package: name + '@' + version, ...settings}], platform).map(request => ({...request,
      ...(source === undefined ? {} : {source: source as string})}))
  })
  const authoredModels = value.models
  if (authoredModels !== undefined && (!isObject(authoredModels) || !hasKeys(authoredModels, ['preference'], ['roles', 'account']))) throw new Error('Invalid authored model policy')
  const roles = isObject(authoredModels) && authoredModels.roles !== undefined ? readModelRoles(authoredModels.roles) : modelDefaults
  const resolve = (items: unknown) => {
    if (!strings(items)) throw new Error('Machine selections require unique nonempty names')
    // A role may select a connection already present as an optional explicit
    // choice. Resolve that overlap once, without accepting duplicate authoring.
    return [...new Set(items.map(item => modelConnection(item, roles)))]
  }
  const data = {...value, entry: value.entry ?? null, packages, permissions: resolve(value.permissions),
    ...(isObject(authoredModels) ? {models: {preference: resolve(authoredModels.preference), ...(authoredModels.account === undefined ? {} : {account: resolve(authoredModels.account)})}} : {})} as unknown as MachineConfig
  validateMachineConfiguration(data)
  if (data.entry?.includes('#')) throw new Error('Machine entry names one package, without a separate agent id')
  if (data.models !== undefined) readModelPreference(data.models)
  if (data.models?.account?.some(id => !data.permissions.includes(id))) throw new Error('Initial account models must be included in the machine permissions')
  return immutable(data)
}

export function readModelPreference(value: unknown): NonNullable<MachineConfig['models']> {
  if (!isObject(value) || !hasKeys(value, ['preference'], ['account']) || !strings(value.preference) || value.preference.some(id => id.startsWith('@'))
    || value.account !== undefined && (!strings(value.account) || !value.account.length || value.account.some(id => id.startsWith('@') || !(value.preference as readonly string[]).includes(id)))) throw new Error('Invalid assembly model preference')
  return immutable(value) as NonNullable<MachineConfig['models']>
}
