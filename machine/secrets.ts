export type Environment = readonly Readonly<{name: string; value?: string; secret?: string}>[]

import type {ComponentRecord} from './components.ts'
import type {State} from './history/state.ts'
import type {Tool} from './control/tool.ts'
import {address, immutable, type Json} from './memory/value.ts'
import {isObject, hasKeys, mergeConfiguration} from '../utils/object.ts'
import {Resource, type ResourceInterface} from './resource.ts'
import {secretName} from './secret-names.ts'
export {validSecretName, secretName, credentialName} from './secret-names.ts'

export type SecretMetadata = Readonly<{name: string; uses: readonly string[]; hint: string; origin?: string}>
export type SecretValue = Readonly<{value: string; uses: readonly string[]; hint: string; origin?: string}>
// The storage owner supplies an opaque revision for this value, independently
// of unrelated writes and presentation metadata. It is not an upstream account ID.
export type SecretRead = SecretValue & Readonly<{version: string}>
export type SecretUse = Readonly<{value: string; version: string}>
// A proven missing selection/value or denied destination, not a storage read,
// integrity or transport failure. Consumers may retain inspectable unavailable
// access only for this explicit condition; arbitrary failures must propagate.
export class SecretUnavailable extends Error {
  constructor(message: string) {super(message); this.name = 'SecretUnavailable'}
}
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
// Resource identity additionally pins the supplying component and local ID.
// Read-only stores omit write; closing provider access must not delete custody.
export abstract class SecretStore extends Resource {
  readonly #component: string
  readonly #id: string
  readonly #storeIdentity: string
  protected constructor(component: string, id: string, storeIdentity: string) {
    super(address({component, id, store: storeIdentity}))
    if (!component.trim() || !id.trim() || !storeIdentity.trim() || storeIdentity.length > 512) throw new Error('Secret store requires its supplying component, local ID and custody namespace')
    this.#component = component; this.#id = id; this.#storeIdentity = storeIdentity
  }
  get component(): string {return this.#component}
  get id(): string {return this.#id}
  get storeIdentity(): string {return this.#storeIdentity}
  get interfaces(): readonly ResourceInterface[] {return storeInterfaces}
  abstract inspect(): Promise<SecretStoreSnapshot>
  abstract read(name: string): Promise<SecretRead | null>
}
export interface SecretResolver {
  readonly version: string
  use(name: string, destination: string): Promise<SecretUse>
}
export type ManagedCredential = SecretUse & Readonly<{revision: string; reference: SecretReference}>
export type CredentialStoreSelection = Readonly<{store: string; identity: string; revision: string}>
// Only explicitly managed, configured credential fields may use this capability.
// Human setup selects custody; replacement never widens the existing grants.
export interface ManagedCredentials {
  read(name: string, destination: string): Promise<ManagedCredential | null>
  create(name: string, destination: string, selected: CredentialStoreSelection, value: string): Promise<void>
  replace(name: string, destination: string, observed: ManagedCredential, value: string): Promise<void>
}
export type SecretReference = Readonly<{store: string; identity: string; item: string}>
export type SecretObservation = SecretMetadata & Readonly<{id: string; store: string; identity: string; item: string; revision: string; available: boolean}>
export type SecretStoreObservation = Readonly<{id: string; identity: string; name: string; available: boolean; writable: boolean; revision: string;
  entries: readonly SecretMetadata[]; reason?: string}>
export type SecretsSnapshot = Readonly<{contract: 'secrets-v1'; stores: readonly SecretStoreObservation[]; entries: readonly SecretObservation[];
  imports: readonly Readonly<{name: string; status: string; reason: string}>[]}>
const references = 'machine.secret-references'
export const credentialImports = 'machine.component-credential-imports'

// State owns immutable reference-to-store associations, never credential values
// or a second copy of grants. Store lifetime is owned by ComponentScope.
export class Secrets {
  readonly version: string
  readonly #state: State
  readonly #stores = new Map<string, {store: SecretStore; name: string}>()
  constructor(state: State, version: string) {this.#state = state; this.version = version}
  static async open(state: State, identity: string): Promise<Secrets> {
    const held = await state.get('machine.secrets', 'namespace')
    if (held.version) {
      if (typeof held.value !== 'string' || !held.value) throw new Error('Invalid retained secret namespace')
      return new Secrets(state, held.value)
    }
    const version = address({implementation: 'machine-secrets-v1', namespace: identity})
    await state.set('machine.secrets', 'namespace', 0, version)
    return new Secrets(state, version)
  }
  admit(id: string, name: string, store: SecretStore): void {
    if (this.#stores.has(id) || !(store instanceof SecretStore) || store.component !== id
      || typeof store.inspect !== 'function' || typeof store.read !== 'function' || store.write !== undefined && typeof store.write !== 'function')
      throw new Error('Invalid or duplicate secret storage contribution')
    this.#stores.set(id, {store, name})
  }
  async close(): Promise<void> {this.#stores.clear()}
  withdraw(id: string): void {this.#stores.delete(id)}
  async #record(id: string) {
    secretName(id)
    const record = await this.#state.get(references, id)
    if (record.value === null) return null
    if (!hasKeys(record.value, ['store', 'identity', 'item'], ['name']) || !isObject(record.value)
      || Object.values(record.value).some(value => typeof value !== 'string' || !value)) throw new Error('Invalid secret reference record')
    const {store, identity, item, name = id} = record.value as SecretReference & {name?: string}
    secretName(name)
    return {version: record.version, reference: {store, identity, item}, name}
  }
  async reference(id: string): Promise<SecretReference | null> {return (await this.#record(id))?.reference ?? null}
  async #uniqueName(id: string, name: string): Promise<number> {
    secretName(name)
    const version = this.#state.version(references)
    let after = ''
    for (;;) {
      const keys = this.#state.keys(references, '', after, 256)
      for (const key of keys) if (key !== id && (key === name || (await this.#record(key))?.name === name))
        throw new Error('This secret name is already reserved; choose another name')
      if (keys.length < 256) return version
      after = keys.at(-1)!
    }
  }
  // A user-facing name can change without redirecting the immutable reference
  // captured by components, accepted work or a process environment declaration.
  async rename(id: string, name: string): Promise<void> {
    const record = await this.#record(id)
    if (!record) throw new Error('Secret reference is unavailable')
    if (record.name === name) return
    const version = await this.#uniqueName(id, name)
    await this.#state.set(references, id, record.version, {...record.reference, name}, undefined, [{namespace: references, version}])
  }
  #store(id: string, identity: string): SecretStore {
    const value = this.#stores.get(id)?.store
    if (!value || value.storeIdentity !== identity) throw new SecretUnavailable('The selected secret store is unavailable; its reference was not redirected')
    return value
  }
  async bind(name: string, reference: SecretReference): Promise<void> {
    reference = immutable(reference)
    secretName(name)
    const held = await this.reference(name)
    if (held) {
      if (address(held) !== address(reference)) throw new Error('This secret name belongs to another store; choose a new name')
      return
    }
    const version = await this.#uniqueName(name, name)
    await this.#state.set(references, name, 0, {...reference, name}, undefined, [{namespace: references, version}])
  }
  async inspect(name: string): Promise<(SecretMetadata & {reference: SecretReference; revision: string}) | null> {
    const reference = await this.reference(name)
    if (!reference) return null
    const snapshot = await this.#store(reference.store, reference.identity).inspect()
    const entry = snapshot.entries.find(entry => entry.name === reference.item)
    return entry ? {...entry, name, reference, revision: snapshot.revision} : null
  }
  async create(name: string, reference: SecretReference, revision: string, entry: SecretValue): Promise<void> {
    reference = immutable(reference)
    entry = immutable(entry)
    const store = this.#store(reference.store, reference.identity)
    if (!store.write) throw new Error('This secret store is read-only')
    // Reserve the association before dispatch. An uncertain write cannot cause
    // the same public name to be rebound to a different account on a later retry.
    await this.bind(name, reference)
    await store.write(revision, {action: 'create', name: reference.item, entry})
  }
  async change(name: string, revision: string, entry: SecretValue | null): Promise<void> {
    entry = immutable(entry)
    const reference = await this.reference(name)
    if (!reference) throw new Error('Secret reference is unavailable')
    const store = this.#store(reference.store, reference.identity)
    if (!store.write) throw new Error('This secret store is read-only')
    await store.write(revision, entry === null ? {action: 'remove', name: reference.item} : {action: 'replace', name: reference.item, entry})
  }
  async snapshot(): Promise<SecretsSnapshot> {
    const stores: SecretStoreObservation[] = []
    for (const [id, {store, name}] of this.#stores) {
      try {stores.push({id, name, identity: store.storeIdentity, available: true, writable: !!store.write, ...await store.inspect()})}
      catch {stores.push({id, name, identity: store.storeIdentity, available: false, writable: !!store.write, revision: '', entries: [], reason: 'The store could not be read. Restore its access or original custody; no fallback was selected.'})}
    }
    const entries: SecretObservation[] = []
    let after = ''
    for (;;) {
      const keys = this.#state.keys(references, '', after, 256)
      for (const id of keys) {
        const {reference, name} = (await this.#record(id))!
        const store = stores.find(item => item.id === reference.store && item.identity === reference.identity)
        const item = store?.entries.find(item => item.name === reference.item)
        if (store?.available && !item) continue
        entries.push({id, name, store: reference.store, identity: reference.identity, item: reference.item, uses: item?.uses ?? [], hint: item?.hint ?? '',
          revision: store?.revision ?? '', available: !!item})
      }
      if (keys.length < 256) break
      after = keys.at(-1)!
    }
    const imports: {name: string; status: string; reason: string}[] = []
    for (const name of this.#state.keys(credentialImports, '', '', 256)) {
      const {value} = await this.#state.get(credentialImports, name)
      if (isObject(value) && typeof value.status === 'string' && value.status !== 'complete' && value.status !== 'preserved')
        imports.push({name: entries.find(entry => entry.id === name)?.name ?? name, status: value.status, reason: typeof value.reason === 'string' ? value.reason : 'Setup needs reconciliation. Configure the credential explicitly; automatic import will not overwrite custody.'})
    }
    return {contract: 'secrets-v1', stores, entries: entries.sort((a, b) => a.name.localeCompare(b.name)), imports}
  }
  #requirements(record: ComponentRecord, managed = false): readonly {name: string; destination: string}[] {
    const pkg = record.selection?.package, configuration = mergeConfiguration(pkg?.defaults, record.selection?.configuration)
    const requirements: {name: string; destination: string}[] = []
    const visit = (value: unknown, path: readonly string[], destination: string) => {
      if (!path.length) {if (typeof value === 'string') requirements.push({name: value, destination}); return}
      if (!value || typeof value !== 'object') return
      if (path[0] === '*') for (const item of Object.values(value)) visit(item, path.slice(1), destination)
      else visit((value as Record<string, unknown>)[path[0]!], path.slice(1), destination)
    }
    for (const field of pkg?.credentials ?? []) if (!managed || field.managed) visit(configuration, field.path, field.destination.replaceAll('{id}', record.id))
    return requirements
  }
  consumer(record: ComponentRecord): SecretResolver {
    const requirements = this.#requirements(record), uses = [...record.selection?.package.secretUses ?? []]
    return this.#resolver((name, destination) => requirements.some(use => use.name === name && use.destination === destination)
      || uses.some(allowed => allowed.endsWith('*') ? destination.startsWith(allowed.slice(0, -1)) : allowed === destination))
  }
  managed(record: ComponentRecord): ManagedCredentials {
    return this.manage(record.id, this.#requirements(record, true))
  }
  // Host facilities declare their exact custody scope without inventing a
  // removable component installation. Stores and grants remain authoritative.
  manage(owner: string, uses: readonly Readonly<{name: string; destination: string}>[]): ManagedCredentials {
    const requirements = uses.map(use => ({...use}))
    const allowed = (name: string, destination: string) => {
      if (!requirements.some(use => use.name === name && use.destination === destination)) throw new SecretUnavailable('Credential management is outside the configured managed field')
    }
    const read = async (name: string, destination: string) => {
      allowed(name, destination)
      const metadata = await this.inspect(name)
      if (!metadata) return null
      const value = await this.scoped([{name, destination}]).use(name, destination)
      if ((await this.inspect(name))?.revision !== metadata.revision) throw new Error('Credential store changed during observation; read it again')
      return {metadata, value: {...value, revision: metadata.revision, reference: metadata.reference}}
    }
    const check = (value: string) => {if (typeof value !== 'string' || !value || value.length > 16384) throw new Error('Managed credential must contain 1–16384 characters')}
    return Object.freeze({
      read: async (name: string, destination: string) => (await read(name, destination))?.value ?? null,
      create: async (name: string, destination: string, selected: CredentialStoreSelection, value: string) => {
        allowed(name, destination); check(value)
        await this.create(name, {store: selected.store, identity: selected.identity, item: name}, selected.revision,
          {value, uses: [destination], hint: `Managed credential for ${owner}`})
      },
      replace: async (name: string, destination: string, observed: ManagedCredential, value: string) => {
        check(value)
        const {version, revision} = observed
        const current = await read(name, destination)
        if (!current || current.value.version !== version || current.value.revision !== revision) throw new Error('Managed credential changed; inspect before resuming')
        const {uses, hint, origin} = current.metadata
        await this.change(name, revision, {value, uses, hint, ...(origin === undefined ? {} : {origin})})
      },
    })
  }
  scoped(requirements: readonly Readonly<{name: string; destination: string}>[]): SecretResolver {
    const scope = requirements.map(requirement => ({...requirement}))
    return this.#resolver((name, destination) => scope.some(use => use.name === name && use.destination === destination))
  }
  resolver(destinations: readonly string[], selected?: ReadonlySet<string>): SecretResolver {
    const allowed = [...destinations], names = selected && new Set(selected)
    return this.#resolver((name, destination) => (!names || names.has(name)) && allowed.includes(destination))
  }
  #resolver(authorized: (name: string, destination: string) => boolean): SecretResolver {
    return Object.freeze({version: this.version, use: async (name: string, destination: string) => {
      if (!authorized(name, destination)) throw new SecretUnavailable('Secret use is outside this component\'s declared credential scope')
      const reference = await this.reference(name)
      if (!reference) throw new SecretUnavailable(`Secret ${name} is unavailable for destination ${destination}`)
      const entry = await this.#store(reference.store, reference.identity).read(reference.item)
      if (!entry || !entry.uses.includes(destination)) throw new SecretUnavailable(`Secret ${name} is unavailable for destination ${destination}`)
      if (typeof entry.version !== 'string' || !entry.version || entry.version.length > 512) throw new Error('Secret storage returned no valid value revision')
      return Object.freeze({value: entry.value, version: address({reference, destination, version: entry.version})})
    }})
  }
  get tool(): Tool {
    return {definition: {name: 'list_secrets', description: 'List stored credential names, hints and exact permitted destinations. Values are never returned. Use {secret:"NAME"} only in a supported environment or MCP header field. A name grants no destination access; the owner configures those grants outside agent history.',
      input: {type: 'object', properties: {}, additionalProperties: false}, output: {type: 'array', items: {type: 'object',
        properties: {name: {type: 'string'}, uses: {type: 'array', items: {type: 'string'}}, hint: {type: 'string'}}, required: ['name', 'uses', 'hint'], additionalProperties: false}}},
    execute: async (_, call) => {call.signal.throwIfAborted(); return {isError: false, content: (await this.snapshot()).entries.map(({id, name, uses, hint}) => ({name: id, uses, hint: id === name ? hint : name + (hint ? ' · ' + hint : '')})) as Json}}}
  }
}
