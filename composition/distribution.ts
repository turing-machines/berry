import {readFileSync} from 'node:fs'
import {fileURLToPath, pathToFileURL} from 'node:url'
import {dirname, resolve} from 'node:path'
import {parseYaml} from '../utils/yaml.ts'
import {isObject, hasKeys} from '../utils/object.ts'
import {Component} from '../machine/component.ts'
import {readComponentDescriptor} from '../machine/components.ts'
import {readPackageMetadata} from '../machine/package.ts'
import type {ComponentType} from '../components/host.ts'
import type {ComponentProfile} from '../components/profile.ts'
import {immutable, type Json} from '../machine/memory/value.ts'
import type {Reference} from '../machine/memory/memory.ts'
import type {ChildLimits} from '../machine/control/limits.ts'

export type PackageRequest = Readonly<{package: string; id?: string; config?: Json;
  enabled?: boolean; dependencies?: Readonly<Record<string, string>>; trusted?: boolean}>
export type HostConfiguration = Readonly<{packages: readonly (PackageRequest & Readonly<{content?: Reference}>)[]; capabilities?: readonly string[]; limits?: ChildLimits}>
type Published = Readonly<{package: string; module?: string; manifest?: string; profiles?: readonly string[]}>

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

// This is an explicitly trusted distribution index, not an import path accepted
// from a remote package or machine configuration. Acquired code uses the retained
// host-module profile and its exact-release trust boundary.
export class Distribution {
  readonly #directory: string
  readonly #published: readonly Published[]
  readonly #types = new Map<string, ComponentType>()
  readonly #profiles: ComponentProfile[] = []
  #opening: Promise<this> | undefined
  constructor(path: string) {
    this.#directory = dirname(path)
    const value = parseYaml(readFileSync(path, 'utf8'), 'Invalid distribution index')
    if (!Array.isArray(value)) throw new Error('Distribution index must be a list of package manifests')
    for (const item of value) {
      if (!isObject(item) || !hasKeys(item, ['package'], ['module', 'manifest', 'profiles'])
        || typeof item.package !== 'string' || (typeof item.module === 'string') === (typeof item.manifest === 'string')
        || item.profiles !== undefined && (!Array.isArray(item.profiles) || item.profiles.some(path => typeof path !== 'string')))
        throw new Error('Invalid published package manifest')
      const at = item.package.lastIndexOf('@')
      readPackageMetadata({name: item.package.slice(0, at), version: item.package.slice(at + 1)})
    }
    if (new Set(value.map(item => item.package)).size !== value.length) throw new Error('Duplicate distribution release')
    this.#published = immutable(value) as readonly Published[]
  }
  async #export(location: string): Promise<unknown> {
    const [path, name, extra] = location.split('#')
    if (!path || !name || extra || !path.startsWith('.')) throw new Error('Distribution module requires a relative path and named export')
    const module = await import(pathToFileURL(resolve(this.#directory, path)).href)
    if (!(name in module)) throw new Error('Distribution export is unavailable: ' + location)
    return module[name]
  }
  open(): Promise<this> {
    return this.#opening ??= this.#open()
  }
  async #open(): Promise<this> {
    const types = new Map<string, ComponentType>(), profiles: ComponentProfile[] = []
    for (const item of this.#published) {
      if (item.module) {
        const Type = await this.#export(item.module) as ComponentType
        if (typeof Type !== 'function' || !(Type.prototype instanceof Component)) throw new Error('Published component must extend Component')
        readComponentDescriptor(Type.package)
        types.set(item.package, Type)
      }
      for (const path of item.profiles ?? []) {
        const Profile = await this.#export(path) as new() => ComponentProfile
        const profile = new Profile()
        if (!profile.id || typeof profile.validate !== 'function' || typeof profile.bind !== 'function') throw new Error('Invalid component capability profile')
        profiles.push(profile)
      }
    }
    if (new Set(profiles.map(profile => profile.id)).size !== profiles.length) throw new Error('Duplicate distribution capability profile')
    // A failed or concurrent open must never expose a partially loaded catalog.
    for (const [selector, type] of types) this.#types.set(selector, type)
    this.#profiles.push(...profiles)
    return this
  }
  get types(): readonly ComponentType[] {return [...this.#types.values()]}
  get profiles(): readonly ComponentProfile[] {return Object.freeze([...this.#profiles])}
  get bundles(): readonly string[] {return this.#published.filter(item => item.manifest).map(item => item.package)}
  component(selector: string): ComponentType | undefined {return this.#types.get(selector)}
  manifest(selector: string): string | undefined {
    const entry = this.#published.find(item => item.package === selector)
    return entry?.manifest ? resolve(this.#directory, entry.manifest) : undefined
  }
  selector(id: string, revision: string): string | undefined {
    return [...this.#types].find(([, type]) => type.package.id === id && type.package.revision === revision)?.[0]
  }
}

export const distribution = await new Distribution(fileURLToPath(new URL('../assemblies/packages.yaml', import.meta.url))).open()

const defaults = parseYaml(readFileSync(fileURLToPath(new URL('../assemblies/assistant.yaml', import.meta.url)), 'utf8'), 'Invalid default machine configuration') as {packages?: unknown; capabilities?: readonly string[]}
export const defaultConfiguration: HostConfiguration = immutable({packages: readPackageRequests(defaults.packages ?? [], process.platform),
  ...(defaults.capabilities ? {capabilities: defaults.capabilities} : {})})
