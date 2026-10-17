import { address, immutable } from '../memory/value.ts'
import { targetOf, type Binding } from './step.ts'
import { validateDefinition } from './tool-definition.ts'
import { validatePort } from '../ports/port.ts'
import type { Target } from './call.ts'
import {validateDelegation} from './tool.ts'

type Configured = Readonly<{ target: Target; implementation: Binding }>

// Validation is a pure function of an immutable snapshot: a definition every
// activation shares, such as a module's declared Tool, is validated once.
const validated = new WeakSet<object>()

function contract(value: Target): Target {
  const target = immutable(value)
  if (!target.id || !target.version || !['tool', 'step'].includes(target.kind)) throw new Error('Invalid binding contract')
  if (target.selection !== undefined && (target.kind !== 'tool' || typeof target.selection !== 'string' || !target.selection || target.selection.length > 4096)) throw new Error('Invalid Tool selection')
  if (!validated.has(target.definition)) {validateDefinition(target.definition); validated.add(target.definition)}
  if (target.delegation !== undefined) {
    if (target.kind !== 'tool') throw new Error('Only a Tool can hold delegation authority')
    validateDelegation(target.delegation)
  }
  if (target.port) validatePort(target.port)
  return target
}

// Only preparation pins a callable surface. A pinned implementation is frozen
// with the contract it was validated against, so preparing it again reuses that
// contract and surface instead of validating and wrapping it anew.
const pinned = new WeakMap<Binding, Readonly<{key: string; configured: Configured}>>()

// A valid composition can outlive its resources or supported execution profile. Keep this expected
// host mismatch distinct from malformed content or a broken loader.
export class UnavailableBinding extends Error {}
// Missing resources may become available after explicit host configuration.
// Invalid authority or incompatible authored structure must not be deferred as setup.
export class UnavailableResource extends UnavailableBinding {}

// A configured identity never changes meaning. Installations add distinct
// identities; recorded calls continue resolving to their accepted target.
export class Bindings {
  readonly #bindings = new Map<string, Configured>()
  readonly #selected = new Map<string, string>()
  readonly #contracts = new Map<string, Target>()
  readonly #names = new Map<string, Set<string>>()
  readonly #preparing = new Map<string, number>()
  readonly #watchers = new Set<() => void>()
  #revision = 0
  #targets: readonly Target[] | undefined
  constructor(bindings: readonly Binding[]) { this.prepare(bindings)() }
  get revision(): number {return this.#revision}
  // Admission waits on this instead of sampling: an arriving or released
  // implementation can make a planned call dispatchable.
  watch(notify: () => void): () => void {
    this.#watchers.add(notify)
    return () => {this.#watchers.delete(notify)}
  }
  #changed(): void {
    this.#revision++
    for (const notify of [...this.#watchers]) notify()
  }
  has(id: string): boolean { return this.#names.has(id) }
  // Accepted descriptions can be used to plan a call before its implementation
  // arrives. Ambiguous historical names never select a version; an exact Target
  // is required. Neither description nor a name grant can dispatch an effect.
  describe(target: string | Target): Target | undefined {
    const configured = this.get(target)
    if (configured) return configured.target
    if (typeof target !== 'string') return this.#contracts.get(address(target))
    const names = this.#names.get(target)
    return names?.size === 1 ? this.#contracts.get(names.values().next().value!) : undefined
  }
  #declare(target: Target, key = address(target)): void {
    if (this.#contracts.has(key)) return
    this.#contracts.set(key, target)
    this.#changed()
    const names = this.#names.get(target.id) ?? new Set<string>()
    names.add(key); this.#names.set(target.id, names)
  }
  preparing(target: Target): boolean {return !this.get(target) && this.#preparing.has(address(target))}
  // A retained Target can await its original implementation. This records no
  // callable, replacement identity or authority; resolution still requires get.
  defer(targets: readonly Target[]): () => void {
    const captured = targets.map(contract), keys = [...new Set(captured.map(target => address(target)))]
    for (const target of captured) this.#declare(target)
    for (const key of keys) this.#preparing.set(key, (this.#preparing.get(key) ?? 0) + 1)
    if (keys.length) this.#changed()
    let released = false
    return () => {
      if (released) return
      released = true
      for (const key of keys) {
        const remaining = this.#preparing.get(key)! - 1
        if (remaining) this.#preparing.set(key, remaining)
        else this.#preparing.delete(key)
      }
      if (keys.length) this.#changed()
    }
  }
  get(target: string | Target): Configured | undefined {
    const key = typeof target === 'string' ? this.#selected.get(target) : address(target)
    const known = key === undefined ? undefined : this.#bindings.get(key)
    if (known || typeof target === 'string' || target.selection === undefined) return known
    const owner = this.get(target.id)
    if (!owner || owner.target.version !== target.version || target.kind !== 'tool' || !('tool' in owner.implementation)) return undefined
    const tool = owner.implementation.tool.catalog?.resolve(target.selection, target.definition)
    if (!tool) return undefined
    const binding = {id: target.id, version: target.version, selection: target.selection, ...(owner.target.port ? {port: owner.target.port} : {}), tool}
    if (address(targetOf(binding)) !== address(target)) throw new Error('Tool selection changed its captured Target')
    return new Bindings([binding]).get(target)
  }
  get targets(): readonly Target[] { return this.#targets ??= Object.freeze([...this.#selected.values()].map(key => this.#bindings.get(key)!.target)) }
  get implementations(): readonly Binding[] { return [...this.#selected.values()].map(key => this.#bindings.get(key)!.implementation) }
  get retained(): readonly Binding[] { return [...this.#bindings.values()].map(binding => binding.implementation) }

  prepare(bindings: readonly Binding[], retained = false, descriptions: readonly Target[] = []): () => void {
    const added = new Map<string, Configured>()
    const contracts = descriptions.map(contract)
    const names = new Set<string>()
    for (const binding of bindings) {
      if (!binding.id || !binding.version || !retained && names.has(binding.id)) throw new Error('Invalid or duplicate binding')
      names.add(binding.id)
      const known = pinned.get(binding)
      const target = known?.configured.target ?? contract(targetOf(binding))
      const key = known?.key ?? address(target)
      const previous = this.#bindings.get(key)
      if (!retained && this.#selected.has(binding.id) && this.#selected.get(binding.id) !== key) throw new Error('Configured binding identity cannot change')
      if (known) {added.set(key, previous ?? added.get(key) ?? known.configured); continue}
      const common = { id: target.id, version: target.version, ...(target.selection === undefined ? {} : {selection: target.selection}), ...(target.port ? { port: target.port } : {}),
        ...(binding.supplier === undefined ? {} : {supplier: Object.freeze({component: binding.supplier.component, configured: binding.supplier.configured})}) }
      // Pin the callable surface without freezing a stateful host adapter.
      const implementation: Binding = 'tool' in binding
        ? Object.freeze({ ...common, tool: Object.freeze({ definition: target.definition, execute: binding.tool.execute.bind(binding.tool),
          ...(target.delegation === undefined ? {} : {delegation: target.delegation}),
          ...(binding.tool.unavailable === undefined ? {} : {unavailable: binding.tool.unavailable}),
          ...(binding.tool.content ? {content:Object.freeze({root:binding.tool.content.root,get:binding.tool.content.get.bind(binding.tool.content),
            ...(binding.tool.content.retained ? {retained:Object.freeze(binding.tool.content.retained.map(content=>Object.freeze({root:content.root,get:content.get.bind(content)})))} : {})})} : {}),
          ...(binding.tool.metering ? {metering: Object.freeze({descriptor: immutable(binding.tool.metering.descriptor),
            estimate: binding.tool.metering.estimate.bind(binding.tool.metering), measure: binding.tool.metering.measure.bind(binding.tool.metering)})} : {}),
          ...(binding.tool.catalog ? {catalog: Object.freeze({...(binding.tool.catalog.ready ? {ready: binding.tool.catalog.ready.bind(binding.tool.catalog)} : {}),
            list: binding.tool.catalog.list.bind(binding.tool.catalog), resolve: binding.tool.catalog.resolve.bind(binding.tool.catalog)})} : {}),
          ...(binding.tool.observe ? {observe: binding.tool.observe.bind(binding.tool)} : {}),
          ...(binding.tool.recover ? {recover: binding.tool.recover.bind(binding.tool)} : {}),
          ...(binding.tool.release ? {release: binding.tool.release.bind(binding.tool)} : {}) }) })
        : Object.freeze({ ...common, definition: target.definition, step: binding.step.bind(binding),
          ...(binding.interrupt ? {interrupt: binding.interrupt.bind(binding)} : {}),
          ...(binding.describeState ? { describeState: binding.describeState.bind(binding) } : {}),
          ...(binding.tools ? {tools: immutable(binding.tools)} : {}),
          ...(binding.resume ? { resume: binding.resume.bind(binding), ...(binding.sourceUpdates ? {sourceUpdates: binding.sourceUpdates} : {}) } : {}) })
      const configured = Object.freeze({ target, implementation })
      pinned.set(implementation, {key, configured})
      added.set(key, previous ?? added.get(key) ?? configured)
    }
    return () => {
      for (const [key, binding] of added) {
        const current = this.#selected.get(binding.target.id)
        if (!retained && current && current !== key) throw new Error('Stale binding publication')
      }
      for (const [key, binding] of added) {
        if (!this.#bindings.has(key)) {this.#bindings.set(key, binding); this.#changed()}
        this.#declare(binding.target, key)
        if (!this.#selected.has(binding.target.id)) {
          this.#selected.set(binding.target.id, key)
          this.#targets = undefined
        }
      }
      for (const target of contracts) this.#declare(target)
    }
  }
}
