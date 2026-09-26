import { History } from './history/history.ts'
import { address, immutable, type Json } from './memory/value.ts'
import { reference, isReference, type Reference } from './memory/memory.ts'
import { exportBundle, importBundle } from './memory/bundle.ts'
import { Bindings } from './control/bindings.ts'
import { targetOf, type Binding } from './control/step.ts'
import type { Target } from './control/call.ts'
import { validateDefinition } from './control/tool-definition.ts'
import { validatePort } from './ports/port.ts'

export type Entry = Readonly<{ name: string; target: string; permissions: readonly string[]; conversation?: true }>
export type BoundComposition = Readonly<{ bindings: readonly Binding[]; exports: readonly Entry[] }>
export type CompositionLoader = (read: (ref: string) => Json, root: string, permissions: readonly string[], resources: Bindings) => BoundComposition
export type Installation = Readonly<{
  implementation: 'installation-v1'
  composition: Reference
  permissions: readonly string[]
  bindings: readonly Target[]
  exports: readonly Entry[]
}>

function readInstallation(value: Json): Installation {
  const data = immutable(value) as Installation
  const strings = (value: unknown): value is readonly string[] => Array.isArray(value)
    && value.every(id => typeof id === 'string' && id.length > 0) && new Set(value).size === value.length
  if (!data || Object.keys(data).sort().join() !== 'bindings,composition,exports,implementation,permissions'
    || data.implementation !== 'installation-v1' || !isReference(data.composition)
    || !strings(data.permissions) || !Array.isArray(data.bindings) || !Array.isArray(data.exports)) throw new Error('Invalid installation')
  const targets = new Map<string, Target>()
  for (const target of data.bindings) {
    if (!target || typeof target.id !== 'string' || !target.id || typeof target.version !== 'string' || !target.version
      || !['tool', 'step'].includes(target.kind) || targets.has(target.id)
      || Object.keys(target).sort().join() !== ['definition', 'id', 'kind', 'version', ...('port' in target ? ['port'] : [])].sort().join()) throw new Error('Invalid installed target')
    targets.set(target.id, target)
    validateDefinition(target.definition)
    if (target.port) validatePort(target.port)
  }
  if (new Set(data.exports.map(entry => entry.name)).size !== data.exports.length) throw new Error('Duplicate installation export')
  for (const entry of data.exports) {
    if (!entry || Object.keys(entry).sort().join() !== ['name', 'permissions', 'target', ...('conversation' in entry ? ['conversation'] : [])].sort().join()
      || typeof entry.name !== 'string' || !entry.name || targets.get(entry.target)?.kind !== 'step'
      || entry.conversation !== undefined && (entry.conversation !== true || !targets.get(entry.target)?.port?.input || !targets.get(entry.target)?.port?.output)
      || !strings(entry.permissions) || entry.permissions.some((id: string) => !targets.has(id))) throw new Error('Invalid installed export')
  }
  return data
}

function description(root: string, permissions: readonly string[], bound: BoundComposition): Installation {
  return readInstallation({ implementation: 'installation-v1', composition: reference(root),
    permissions: [...permissions].sort(), bindings: bound.bindings.map(targetOf).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    exports: [...bound.exports].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0) } as Json)
}

// This is a projection of admitted roots, not a second installation store.
export class Installations {
  readonly #history: History
  readonly #bindings: Bindings
  #load: CompositionLoader | undefined
  readonly #installed = new Map<string, Installation>()

  constructor(history: History, bindings: Bindings) {
    this.#history = history
    this.#bindings = bindings
    for (const root of history.roots) {
      const value = history.value(root)
      if (!value || typeof value !== 'object' || !('implementation' in value) || value.implementation !== 'installation-v1') continue
      const installed = readInstallation(value)
      this.#installed.set(root, installed)
    }
  }

  bind(load: CompositionLoader): void {
    if (this.#load) throw new Error('Composition loader is already configured')
    const candidates = new Bindings(this.#bindings.implementations)
    for (const [root, installed] of this.#installed) {
      const bound = load(ref => this.#history.value(ref), installed.composition.$ref, installed.permissions, candidates)
      if (address(description(installed.composition.$ref, installed.permissions, bound)) !== root) throw new Error('Installed composition bindings are unavailable or changed')
      candidates.prepare(bound.bindings)()
    }
    this.#bindings.prepare(candidates.implementations)()
    this.#load = load
  }

  get entries(): readonly Readonly<{ root: string; installation: Installation }>[] {
    return [...this.#installed].map(([root, installation]) => Object.freeze({ root, installation }))
  }

  async admit(bytes: Uint8Array): Promise<string> {
    const { memory, root } = importBundle(bytes)
    const value = memory.get(root)
    if (value && typeof value === 'object' && 'implementation' in value && value.implementation === 'installation-v1') {
      throw new Error('Installation roots require resource binding and grants')
    }
    return this.#history.admit(bytes)
  }

  async install(bytes: Uint8Array, permissions: readonly string[]): Promise<string> {
    const held = bytes.slice(), grants = immutable(permissions)
    return this.#history.transaction(async transaction => {
      if (!this.#load) throw new Error('No composition loader is configured')
      const { memory, root } = importBundle(held)
      const bound = this.#load(ref => memory.get(ref), root, grants, this.#bindings)
      const installed = description(root, grants, bound), id = memory.put(installed)
      if (this.#installed.has(id)) return id
      const publish = this.#bindings.prepare(bound.bindings)
      await transaction.admit(exportBundle(memory, id))
      publish()
      this.#installed.set(id, installed)
      return id
    })
  }

  entry(root: string, name: string): Entry {
    if (!this.#load) throw new Error('Installed execution requires a configured composition loader')
    const entry = this.#installed.get(root)?.exports.find(entry => entry.name === name)
    if (!entry) throw new Error('Unknown installed export')
    return entry
  }
}
