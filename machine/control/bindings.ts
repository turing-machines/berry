import { address, immutable } from '../memory/value.ts'
import { targetOf, type Binding } from './step.ts'
import { validateDefinition } from './tool-definition.ts'
import { validatePort } from '../ports/port.ts'
import type { Target } from './call.ts'

type Configured = Readonly<{ target: Target; implementation: Binding }>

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
  #targets: readonly Target[] | undefined
  constructor(bindings: readonly Binding[]) { this.prepare(bindings)() }
  has(id: string): boolean { return this.#bindings.has(id) }
  get(id: string): Configured | undefined { return this.#bindings.get(id) }
  get targets(): readonly Target[] { return this.#targets ??= Object.freeze([...this.#bindings.values()].map(binding => binding.target)) }
  get implementations(): readonly Binding[] { return [...this.#bindings.values()].map(binding => binding.implementation) }

  prepare(bindings: readonly Binding[]): () => void {
    const added = new Map<string, Configured>()
    for (const binding of bindings) {
      if (!binding.id || !binding.version || added.has(binding.id)) throw new Error('Invalid or duplicate binding')
      const target = immutable(targetOf(binding))
      validateDefinition(target.definition)
      if (target.port) validatePort(target.port)
      const previous = this.#bindings.get(binding.id)
      if (previous && address(previous.target) !== address(target)) throw new Error('Configured binding identity cannot change')
      const common = { id: target.id, version: target.version, ...(target.port ? { port: target.port } : {}) }
      // Pin the callable surface without freezing a stateful host adapter.
      const implementation: Binding = 'tool' in binding
        ? Object.freeze({ ...common, tool: Object.freeze({ definition: target.definition, execute: binding.tool.execute.bind(binding.tool),
          ...(binding.tool.unavailable === undefined ? {} : {unavailable: binding.tool.unavailable}),
          ...(binding.tool.content ? {content:Object.freeze({root:binding.tool.content.root,get:binding.tool.content.get.bind(binding.tool.content)})} : {}),
          ...(binding.tool.observe ? {observe: binding.tool.observe.bind(binding.tool)} : {}),
          ...(binding.tool.recover ? {recover: binding.tool.recover.bind(binding.tool)} : {}) }) })
        : Object.freeze({ ...common, definition: target.definition, step: binding.step.bind(binding),
          ...(binding.describeState ? { describeState: binding.describeState.bind(binding) } : {}),
          ...(binding.resume ? { resume: binding.resume.bind(binding) } : {}) })
      added.set(binding.id, previous ?? Object.freeze({ target, implementation }))
    }
    return () => {
      for (const [id, binding] of added) {
        const current = this.#bindings.get(id)
        if (current && address(current.target) !== address(binding.target)) throw new Error('Stale binding publication')
      }
      for (const [id, binding] of added) if (!this.#bindings.has(id)) {
        this.#bindings.set(id, binding)
        this.#targets = undefined
      }
    }
  }
}
