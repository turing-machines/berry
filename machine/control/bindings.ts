import { address, immutable } from '../memory/value.ts'
import { targetOf, type Binding } from './step.ts'
import { validateDefinition } from './tool-definition.ts'
import { validatePort } from '../ports/port.ts'
import type { Target } from './call.ts'

type Configured = Readonly<{ target: Target; implementation: Binding }>

// A valid composition can outlive its configured resources. Keep this expected
// host mismatch distinct from malformed content or a broken loader.
export class UnavailableBinding extends Error {}

// A configured identity never changes meaning. Installations add distinct
// identities; recorded calls continue resolving to their accepted target.
export class Bindings {
  readonly #bindings = new Map<string, Configured>()
  constructor(bindings: readonly Binding[]) { this.prepare(bindings)() }
  has(id: string): boolean { return this.#bindings.has(id) }
  get(id: string): Configured | undefined { return this.#bindings.get(id) }
  get targets(): readonly Target[] { return [...this.#bindings.values()].map(binding => binding.target) }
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
      added.set(binding.id, previous ?? Object.freeze({ target, implementation: Object.freeze({ ...binding }) }))
    }
    return () => {
      for (const [id, binding] of added) {
        const current = this.#bindings.get(id)
        if (current && address(current.target) !== address(binding.target)) throw new Error('Stale binding publication')
      }
      for (const [id, binding] of added) this.#bindings.set(id, binding)
    }
  }
}
