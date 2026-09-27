import { compare } from '../utils/string.ts'
import { hasKeys } from '../utils/object.ts'
import { History } from './history/history.ts'
import { address, immutable, type Json } from './memory/value.ts'
import { reference, isReference, type Reference } from './memory/memory.ts'
import { exportBundle, importBundle } from './memory/bundle.ts'
import { Bindings, UnavailableBinding } from './control/bindings.ts'
import { targetOf, type Binding } from './control/step.ts'
import type { Target } from './control/call.ts'
import { validateDefinition } from './control/tool-definition.ts'
import { validatePort } from './ports/port.ts'

export type Entry = Readonly<{ name: string; target: string; permissions: readonly string[]; conversation?: true }>
export type BoundComposition = Readonly<{ bindings: readonly Binding[]; exports: readonly Entry[] }>
export type CompositionLoader = (read: (ref: string) => Json, root: string, permissions: readonly string[], resources: readonly Binding[]) => BoundComposition
export type Installation = Readonly<{
  implementation: 'installation-v1'
  composition: Reference
  permissions: readonly string[]
  bindings: readonly Target[]
  exports: readonly Entry[]
}>
type Installed = Readonly<{ root: string; installation: Installation; available: boolean; reason?: string }>

function readInstallation(value: Json): Installation {
  const data = immutable(value) as Installation
  const strings = (value: unknown): value is readonly string[] => Array.isArray(value)
    && value.every(id => typeof id === 'string' && id.length > 0) && new Set(value).size === value.length
  if (!data || !hasKeys(data, ['bindings', 'composition', 'exports', 'implementation', 'permissions'])
    || data.implementation !== 'installation-v1' || !isReference(data.composition)
    || !strings(data.permissions) || !Array.isArray(data.bindings) || !Array.isArray(data.exports)) throw new Error('Invalid installation')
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

function description(root: string, permissions: readonly string[], bound: BoundComposition): Installation {
  return readInstallation({ implementation: 'installation-v1', composition: reference(root),
    permissions: [...permissions].sort(), bindings: bound.bindings.map(targetOf).sort((a, b) => compare(a.id, b.id)),
    exports: [...bound.exports].sort((a, b) => compare(a.name, b.name)) } as Json)
}

// This is a projection of admitted roots, not a second installation store.
export class Installations {
  readonly #history: History
  readonly #bindings: Bindings
  #load: CompositionLoader | undefined
  readonly #installed = new Map<string, Readonly<{ installation: Installation; reason?: string }>>()
  #entries: readonly Installed[] | undefined

  private constructor(history: History, bindings: Bindings) {
    this.#history = history
    this.#bindings = bindings
  }

  static async open(history: History, bindings: Bindings): Promise<Installations> {
    const installations = new Installations(history, bindings)
    for (const root of history.roots) {
      const value = await history.value(root)
      if (!value || typeof value !== 'object' || !('implementation' in value) || value.implementation !== 'installation-v1') continue
      const installed = readInstallation(value)
      installations.#installed.set(root, { installation: installed })
    }
    return installations
  }

  async bind(load: CompositionLoader): Promise<void> {
    await this.#history.transaction(async () => {
      if (this.#load) throw new Error('Composition loader is already configured')
      const candidates = new Bindings(this.#bindings.implementations)
      const observations = new Map<string, Readonly<{ installation: Installation; reason?: string }>>()
      for (const [root, { installation }] of this.#installed) {
        try {
          const content = await this.#history.load(installation.composition.$ref)
          const bound = load(ref => content.get(ref), installation.composition.$ref, installation.permissions, Object.freeze(candidates.implementations))
          const rebound = new Map(bound.bindings.map(binding => [binding.id, targetOf(binding)]))
          for (const target of installation.bindings) {
            if (!rebound.has(target.id) || address(rebound.get(target.id)) !== address(target)) throw new UnavailableBinding(`Installed resource is unavailable or changed: ${target.id}`)
          }
          if (address(description(installation.composition.$ref, installation.permissions, bound)) !== root) throw new UnavailableBinding('Installed composition bindings are unavailable or changed')
          candidates.prepare(bound.bindings)()
          observations.set(root, { installation })
        } catch (error) {
          if (!(error instanceof UnavailableBinding)) throw error
          observations.set(root, { installation, reason: error.message })
        }
      }
      this.#bindings.prepare(candidates.implementations)()
      for (const [root, observed] of observations) this.#installed.set(root, observed)
      this.#load = load
      this.#entries = undefined
    })
  }

  get entries() {
    return this.#entries ??= Object.freeze([...this.#installed].map(([root, observed]) => {
      const reason = this.#load ? observed.reason : 'Composition loader is not configured'
      return Object.freeze({ root, installation: observed.installation, available: reason === undefined, ...(reason === undefined ? {} : { reason }) })
    }))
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
      const bound = this.#load(ref => memory.get(ref), root, grants, Object.freeze(this.#bindings.implementations))
      const installed = description(root, grants, bound), id = memory.put(installed)
      const publish = this.#bindings.prepare(bound.bindings)
      if (!this.#installed.has(id)) await transaction.admit(exportBundle(memory, id))
      publish()
      this.#installed.set(id, { installation: installed })
      this.#entries = undefined
      return id
    })
  }

  entry(root: string, name: string): Entry {
    if (!this.#load) throw new Error('Installed execution requires a configured composition loader')
    const installed = this.#installed.get(root)
    if (installed?.reason !== undefined) throw new UnavailableBinding(installed.reason)
    const entry = installed?.installation.exports.find(entry => entry.name === name)
    if (!entry) throw new Error('Unknown installed export')
    return entry
  }
}
