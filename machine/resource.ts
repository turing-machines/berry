// A supplied object, not an installed package or an authority grant. Operation
// contracts belong to resource families; the root imposes no universal lifecycle.
// id is local to the supplying component. identity pins that implementation's
// concrete scope, not a global UUID, an external ownership claim or permission.
// Placement and transport belong to implementations, never a local/cloud split
// or a mandatory address on this root. Access does not imply deployment ownership.
export type ResourceInterface = Readonly<{name: string; version: number}>
// Observation only: this description grants no access and is not a second
// inventory. Suppliers and their family contracts own the actual resources.
export type ResourceDescription = Readonly<{component: string; id: string; identity: string; interfaces: readonly ResourceInterface[]}>
// Supplier-owned observation of its scope, not a promise about all hardware or
// remote objects. A failed scan must not turn an empty cache into known absence.
export type ResourceObservation = Readonly<{at: number | null; complete: boolean; scope: string; status: 'unobserved' | 'observed' | 'failed'}>

export abstract class Resource {
  readonly #component: string
  readonly #id: string
  readonly #identity: string

  protected constructor(component: string, id: string, identity: string) {
    if (typeof identity !== 'string' || !identity.trim() || identity.length > 512) {
      throw new Error('Resource requires its implementation-owned identity')
    }
    if (typeof component !== 'string' || !component.trim() || typeof id !== 'string' || !id.trim())
      throw new Error('Resource requires its supplying component and local ID')
    this.#component = component
    this.#id = id
    this.#identity = identity
  }

  get component(): string {return this.#component}
  get id(): string {return this.#id}
  get identity(): string {return this.#identity}
  // Current work that would end if its host slept, such as a running command.
  // A host that puts idle machines to sleep keeps this machine awake instead.
  get resident(): boolean {return false}
  abstract get interfaces(): readonly ResourceInterface[]
}
