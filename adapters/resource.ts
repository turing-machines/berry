import {capture} from '../runtime/memory/value.ts'

export type ResourceIdentity = Readonly<{package: string; id: string; identity: string}>
export type ResourceInterface = Readonly<{name: string; version: number}>
// Observation only: this description grants no access and is not a second
// inventory. Suppliers and their family contracts own the actual resources.
export type ResourceDescription<R extends ResourceIdentity = ResourceIdentity> = Readonly<{reference: R; interfaces: readonly ResourceInterface[]}>

// The supplying installation and its access identity are fixed for this object.
// A description can leave the supplier without lending the underlying capability.
export abstract class Resource<R extends ResourceIdentity = ResourceIdentity> {
  readonly #reference: R
  abstract readonly interfaces: readonly ResourceInterface[]

  protected constructor(reference: R) {
    this.#reference = capture(reference, 16384) as R
    for (const [field, limit] of [['package', 128], ['id', 512], ['identity', 512]] as const) {
      const value = this.#reference[field]
      if (typeof value !== 'string' || !value.trim() || value.length > limit) throw new Error('Invalid resource ' + field)
    }
  }

  get reference(): R {return this.#reference}
  get package(): string {return this.#reference.package}
  get id(): string {return this.#reference.id}
  get identity(): string {return this.#reference.identity}
  describe(): ResourceDescription<R> {
    return Object.freeze({reference: this.reference,
      interfaces: Object.freeze(this.interfaces.map(({name, version}) => Object.freeze({name, version})))})
  }
}
// Supplier-owned observation of its scope, not a promise about all hardware or
// remote objects. A failed scan must not turn an empty cache into known absence.
export type ResourceObservation = Readonly<{at: number | null; complete: boolean; scope: string; status: 'unobserved' | 'observed' | 'failed'}>
