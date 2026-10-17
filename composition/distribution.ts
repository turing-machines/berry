import {readFileSync} from 'node:fs'
import {setImmediate as yieldToIO} from 'node:timers/promises'
import {fileURLToPath, pathToFileURL} from 'node:url'
import {dirname, resolve} from 'node:path'
import {parseYaml} from '../utils/yaml.ts'
import {Component} from '../machine/component.ts'
import {readComponentDescriptor} from '../machine/components.ts'
import {readManifest, type Manifest} from './manifest.ts'
import type {ComponentSource, ComponentType} from '../components/host.ts'
import type {ComponentProfile} from '../components/profile.ts'
import {address, immutable} from '../machine/memory/value.ts'
import {readMachineConfig, type HostConfiguration} from './machine-config.ts'

type Published = Readonly<{selector: string; path: string; manifest: Manifest}>

// This is an explicitly trusted distribution index, not an import path accepted
// from a remote package or machine configuration. Acquired code uses the retained
// host-module profile and its exact-release trust boundary.
export class Distribution {
  readonly #published: readonly Published[]
  readonly #types = new Map<string, ComponentSource>()
  readonly #profiles: ComponentProfile[] = []
  #opening: Promise<this> | undefined
  #turn: Promise<void> = Promise.resolve()
  constructor(path: string) {
    const value = parseYaml(readFileSync(path, 'utf8'), 'Invalid distribution index')
    if (!Array.isArray(value) || value.some(item => typeof item !== 'string' || !/^\.\.?\//.test(item)))
      throw new Error('Distribution index must be a list of relative package manifest paths')
    const published = value.map(location => {
      const manifestPath = resolve(dirname(path), location)
      const manifest = readManifest(parseYaml(readFileSync(manifestPath, 'utf8'), 'Invalid published package manifest'))
      return {selector: `${manifest.name}@${manifest.version}`, path: manifestPath, manifest}
    })
    if (new Set(published.map(item => item.selector)).size !== published.length) throw new Error('Duplicate distribution release')
    this.#published = immutable(published)
  }
  async #export(manifest: string, location: string): Promise<unknown> {
    const [path, name, extra] = location.split('#')
    if (!path || !name || extra || !path.startsWith('.')) throw new Error('Distribution module requires a relative path and named export')
    // Loading and evaluating a module graph is synchronous work. Begin one graph
    // per event-loop turn so requests arriving meanwhile are served in between;
    // a module still awaiting its own top-level work never delays the next.
    const turn = this.#turn.then(() => yieldToIO())
    this.#turn = turn
    await turn
    const module = await import(pathToFileURL(resolve(dirname(manifest), path)).href)
    if (!(name in module)) throw new Error('Distribution export is unavailable: ' + location)
    return module[name]
  }
  open(): Promise<this> {
    return this.#opening ??= this.#open()
  }
  async #open(): Promise<this> {
    const types = new Map<string, ComponentSource>(), profiles: ComponentProfile[] = []
    for (const item of this.#published) {
      const component = item.manifest.component
      if (component && 'module' in component) {
        const descriptor = readComponentDescriptor(component.descriptor)
        let loading: Promise<ComponentType> | undefined
        types.set(item.selector, Object.freeze({package: descriptor,
          ...(component.contributes ? {contributes: component.contributes} : {}), load: () => loading ??= (async () => {
          const Type = await this.#export(item.path, component.module) as ComponentType
          if (typeof Type !== 'function' || !(Type.prototype instanceof Component)) throw new Error('Published component must extend Component')
          if (address(readComponentDescriptor(Type.package)) !== address(descriptor))
            throw new Error('Component implementation differs from its captured package declaration: ' + item.selector)
          return Type
        })()}))
      }
      for (const path of component && 'module' in component ? component.profiles ?? [] : []) {
        const Profile = await this.#export(item.path, path) as new() => ComponentProfile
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
  get types(): readonly ComponentSource[] {return [...this.#types.values()]}
  get profiles(): readonly ComponentProfile[] {return Object.freeze([...this.#profiles])}
  get bundles(): readonly string[] {return this.#published.filter(item => !item.manifest.component).map(item => item.selector)}
  component(selector: string): ComponentSource | undefined {return this.#types.get(selector)}
  manifest(selector: string): string | undefined {
    const entry = this.#published.find(item => item.selector === selector)
    return entry && (!entry.manifest.component || !('module' in entry.manifest.component)) ? entry.path : undefined
  }
  // The published package of this name, whichever version an installation holds.
  named(name: string): string | undefined {
    const entry = this.#published.find(item => item.manifest.name === name)
    return entry ? this.manifest(entry.selector) : undefined
  }
  selector(id: string, revision: string): string | undefined {
    return [...this.#types].find(([, type]) => type.package.id === id && type.package.revision === revision)?.[0]
  }
}

export const distribution = await new Distribution(fileURLToPath(new URL('../distribution.yaml', import.meta.url))).open()

const defaults = readMachineConfig(parseYaml(readFileSync(fileURLToPath(new URL('../assemblies/assistant/machine.yaml', import.meta.url)), 'utf8'), 'Invalid default machine configuration'), process.platform)
export const defaultConfiguration: HostConfiguration = immutable({packages: defaults.packages,
  ...(defaults.capabilities ? {capabilities: defaults.capabilities} : {})})
