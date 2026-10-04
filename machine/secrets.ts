import type {ComponentRecord} from './components.ts'
import type {State} from './history/state.ts'
import type {Tool} from './control/tool.ts'
import {address, type Json} from './memory/value.ts'
import {isObject, hasKeys, mergeConfiguration} from '../utils/object.ts'

export type SecretMetadata = Readonly<{name: string; uses: readonly string[]; hint: string; origin?: string}>
export type SecretValue = Readonly<{value: string; uses: readonly string[]; hint: string; origin?: string}>
export type SecretStoreSnapshot = Readonly<{revision: string; entries: readonly SecretMetadata[]}>
export type SecretWrite = Readonly<{action: 'create' | 'replace'; name: string; entry: SecretValue}> | Readonly<{action: 'remove'; name: string}>

// An installed provider owns its values, metadata, revisions and atomic writes.
// Read-only providers omit write. Identity names the actual backing store/account.
export interface SecretKeyProtection {
  readonly id: string
  seal(key: Uint8Array): Promise<Uint8Array>
  open(sealed: Uint8Array): Promise<Uint8Array>
}
export interface SecretStore {
  readonly identity: string
  inspect(): Promise<SecretStoreSnapshot>
  read(name: string): Promise<SecretValue | null>
  write?(revision: string, change: SecretWrite): Promise<SecretStoreSnapshot>
}
export interface SecretResolver {
  readonly version: string
  use(name: string, destination: string): Promise<string>
}
export type SecretReference = Readonly<{store: string; identity: string; item: string}>
export type SecretObservation = SecretMetadata & Readonly<{store: string; identity: string; revision: string; available: boolean}>
export type SecretStoreObservation = Readonly<{id: string; identity: string; name: string; available: boolean; writable: boolean; revision: string;
  entries: readonly SecretMetadata[]; reason?: string}>
export type SecretsSnapshot = Readonly<{contract: 'secrets-v1'; stores: readonly SecretStoreObservation[]; entries: readonly SecretObservation[];
  imports: readonly Readonly<{name: string; status: string; reason: string}>[]}>
const references = 'machine.secret-references'
export const credentialImports = 'machine.component-credential-imports'
export function secretName(name: string): void {
  if (!/^[A-Za-z][A-Za-z0-9_.-]{0,127}$/.test(name)) throw new Error('Use a secret name starting with a letter and containing letters, numbers, dots, underscores or hyphens')
}

// State owns immutable reference-to-store associations, never credential values
// or a second copy of grants. Store lifetime is owned by ComponentScope.
export class Secrets {
  readonly version: string
  readonly #state: State
  readonly #stores = new Map<string, {store: SecretStore; name: string}>()
  constructor(state: State, version: string) {this.#state = state; this.version = version}
  admit(id: string, name: string, store: SecretStore): void {
    if (this.#stores.has(id) || typeof store.identity !== 'string' || !store.identity || store.identity.length > 512
      || typeof store.inspect !== 'function' || typeof store.read !== 'function' || store.write !== undefined && typeof store.write !== 'function')
      throw new Error('Invalid or duplicate secret storage contribution')
    this.#stores.set(id, {store, name})
  }
  async close(): Promise<void> {this.#stores.clear()}
  withdraw(id: string): void {this.#stores.delete(id)}
  async reference(name: string): Promise<SecretReference | null> {
    secretName(name)
    const record = await this.#state.get(references, name)
    if (record.value === null) return null
    if (!hasKeys(record.value, ['store', 'identity', 'item']) || !isObject(record.value)
      || Object.values(record.value).some(value => typeof value !== 'string' || !value)) throw new Error('Invalid secret reference record')
    return record.value as SecretReference
  }
  #store(id: string, identity: string): SecretStore {
    const value = this.#stores.get(id)?.store
    if (!value || value.identity !== identity) throw new Error('The selected secret store is unavailable; its reference was not redirected')
    return value
  }
  async bind(name: string, reference: SecretReference): Promise<void> {
    secretName(name)
    const held = await this.reference(name)
    if (held) {
      if (address(held) !== address(reference)) throw new Error('This secret name belongs to another store; choose a new name')
      return
    }
    await this.#state.set(references, name, 0, reference)
  }
  async inspect(name: string): Promise<(SecretMetadata & {reference: SecretReference; revision: string}) | null> {
    const reference = await this.reference(name)
    if (!reference) return null
    const snapshot = await this.#store(reference.store, reference.identity).inspect()
    const entry = snapshot.entries.find(entry => entry.name === reference.item)
    return entry ? {...entry, name, reference, revision: snapshot.revision} : null
  }
  async create(name: string, reference: SecretReference, revision: string, entry: SecretValue): Promise<void> {
    const store = this.#store(reference.store, reference.identity)
    if (!store.write) throw new Error('This secret store is read-only')
    // Reserve the association before dispatch. An uncertain write cannot cause
    // the same public name to be rebound to a different account on a later retry.
    await this.bind(name, reference)
    await store.write(revision, {action: 'create', name: reference.item, entry})
  }
  async change(name: string, revision: string, entry: SecretValue | null): Promise<void> {
    const reference = await this.reference(name)
    if (!reference) throw new Error('Secret reference is unavailable')
    const store = this.#store(reference.store, reference.identity)
    if (!store.write) throw new Error('This secret store is read-only')
    await store.write(revision, entry === null ? {action: 'remove', name: reference.item} : {action: 'replace', name: reference.item, entry})
  }
  async snapshot(): Promise<SecretsSnapshot> {
    const stores: SecretStoreObservation[] = []
    for (const [id, {store, name}] of this.#stores) {
      try {stores.push({id, name, identity: store.identity, available: true, writable: !!store.write, ...await store.inspect()})}
      catch {stores.push({id, name, identity: store.identity, available: false, writable: !!store.write, revision: '', entries: [], reason: 'The store could not be read. Restore its access or original custody; no fallback was selected.'})}
    }
    const entries: SecretObservation[] = []
    let after = ''
    for (;;) {
      const keys = this.#state.keys(references, '', after, 256)
      for (const name of keys) {
        const reference = (await this.reference(name))!
        const store = stores.find(item => item.id === reference.store && item.identity === reference.identity)
        const item = store?.entries.find(item => item.name === reference.item)
        if (store?.available && !item) continue
        entries.push({name, store: reference.store, identity: reference.identity, uses: item?.uses ?? [], hint: item?.hint ?? '',
          revision: store?.revision ?? '', available: !!item})
      }
      if (keys.length < 256) break
      after = keys.at(-1)!
    }
    const imports: {name: string; status: string; reason: string}[] = []
    for (const name of this.#state.keys(credentialImports, '', '', 256)) {
      const {value} = await this.#state.get(credentialImports, name)
      if (isObject(value) && typeof value.status === 'string' && value.status !== 'complete' && value.status !== 'preserved')
        imports.push({name, status: value.status, reason: typeof value.reason === 'string' ? value.reason : 'Setup needs reconciliation. Configure the credential explicitly; automatic import will not overwrite custody.'})
    }
    return {contract: 'secrets-v1', stores, entries, imports}
  }
  consumer(record: ComponentRecord): SecretResolver {
    const pkg = record.selection?.package, configuration = mergeConfiguration(pkg?.defaults, record.selection?.configuration)
    const requirements: {name: string; destination: string}[] = []
    const visit = (value: unknown, path: readonly string[], destination: string) => {
      if (!path.length) {if (typeof value === 'string') requirements.push({name: value, destination}); return}
      if (!value || typeof value !== 'object') return
      if (path[0] === '*') for (const item of Object.values(value)) visit(item, path.slice(1), destination)
      else visit((value as Record<string, unknown>)[path[0]!], path.slice(1), destination)
    }
    for (const field of pkg?.credentials ?? []) visit(configuration, field.path, field.destination.replaceAll('{id}', record.id))
    return this.#resolver((name, destination) => requirements.some(use => use.name === name && use.destination === destination)
      || (pkg?.secretUses ?? []).some(allowed => allowed.endsWith('*') ? destination.startsWith(allowed.slice(0, -1)) : allowed === destination))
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
      if (!authorized(name, destination)) throw new Error('Secret use is outside this component\'s declared credential scope')
      const reference = await this.reference(name)
      if (!reference) throw new Error(`Secret ${name} is unavailable for destination ${destination}`)
      const entry = await this.#store(reference.store, reference.identity).read(reference.item)
      if (!entry || !entry.uses.includes(destination)) throw new Error(`Secret ${name} is unavailable for destination ${destination}`)
      return entry.value
    }})
  }
  get tool(): Tool {
    return {definition: {name: 'list_secrets', description: 'List stored credential names, hints and exact permitted destinations. Values are never returned. Use {secret:"NAME"} only in a supported environment or MCP header field. A name grants no destination access; the owner configures those grants outside agent history.',
      input: {type: 'object', properties: {}, additionalProperties: false}, output: {type: 'array', items: {type: 'object',
        properties: {name: {type: 'string'}, uses: {type: 'array', items: {type: 'string'}}, hint: {type: 'string'}}, required: ['name', 'uses', 'hint'], additionalProperties: false}}},
    execute: async (_, call) => {call.signal.throwIfAborted(); return {isError: false, content: (await this.snapshot()).entries.map(({name, uses, hint}) => ({name, uses, hint})) as Json}}}
  }
}
