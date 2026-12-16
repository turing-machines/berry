import {Content} from '../../runtime/memory/content.ts'
import {Resource, type ResourceInterface} from '../resource.ts'

export type SecretMetadata = Readonly<{name: string; uses: readonly string[]; hint: string; origin?: string}>
export type SecretValue = Readonly<{value: string; uses: readonly string[]; hint: string; origin?: string}>
// The storage owner supplies an opaque revision for this value, independently
// of unrelated writes and presentation metadata. It is not an upstream account ID.
// The store returns metadata, value identity and its mutation revision from one
// snapshot. Consumers must not assemble a credential from separate observations.
export type SecretRead = SecretValue & Readonly<{version: string; revision: string}>
export type SecretStoreSnapshot = Readonly<{revision: string; entries: readonly SecretMetadata[]}>
export type SecretWrite = Readonly<{action: 'create' | 'replace'; name: string; entry: SecretValue}> | Readonly<{action: 'remove'; name: string}>

export interface SecretKeyProtection {
  readonly id: string
  seal(key: Uint8Array): Promise<Uint8Array>
  open(sealed: Uint8Array): Promise<Uint8Array>
}
const storeInterfaces = Object.freeze([Object.freeze({name: 'berry.secret-store', version: 1})])
// Optional mutation is a supported-method contract, not an abstract member that
// read-only implementations must implement or a default throwing writer.
export interface SecretStore {
  write?(revision: string, change: SecretWrite): Promise<SecretStoreSnapshot>
}
// The provider owns values, destination grants, revisions and atomic writes.
// storeIdentity preserves the custody namespace captured by references; it is
// not a value revision or proof of a backing store/account's incarnation.
// Resource identity additionally pins the supplying package and local ID.
// Read-only stores omit write; closing provider access must not delete custody.
export abstract class SecretStore extends Resource {
  readonly #storeIdentity: string
  protected constructor(installedPackage: string, id: string, storeIdentity: string) {
    if (!storeIdentity.trim() || storeIdentity.length > 512) throw new Error('Secret store requires its custody namespace')
    super({package: installedPackage, id, identity: new Content({component: installedPackage, id, store: storeIdentity}, 8192).ref})
    this.#storeIdentity = storeIdentity
  }
  get storeIdentity(): string {return this.#storeIdentity}
  get interfaces(): readonly ResourceInterface[] {return storeInterfaces}
  abstract inspect(): Promise<SecretStoreSnapshot>
  abstract read(name: string): Promise<SecretRead | null>
}
