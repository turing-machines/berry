import {utf8Length} from '../../utils/utf8.ts'
import { hasKeys, isObject } from '../../utils/object.ts'
import { address, encode, immutable, type Json } from '../memory/value.ts'
import { isReference, reference, type Reference } from '../memory/memory.ts'
import { History, type Transaction } from './history.ts'
import type {Section} from './snapshot.ts'

type Change = Readonly<{type: 'state.updated'; namespace: string; key: string; previous: number; value: Reference}>
type Head = Readonly<{version: number; value: Reference}>
export type StateValue = Readonly<{version: number; value: Json}>
export type StateWrite = Readonly<{namespace: string; key: string; version: number; value: Json}>
export type StateCondition = Readonly<{namespace: string; key?: string; version: number}>

function location(namespace: string, key: string): string {
  if (typeof namespace !== 'string' || !/^[a-zA-Z0-9._:-]{1,128}$/.test(namespace) || typeof key !== 'string' || !key.length || key.length > 512 || key.includes('\0')) throw new Error('Invalid state namespace or key')
  return encode([namespace, key])
}

export function stateChange(value: Json): Change | undefined {
  if (!isObject(value) || value.type !== 'state.updated') return undefined
  if (!hasKeys(value, ['type', 'namespace', 'key', 'previous', 'value']) || typeof value.namespace !== 'string'
    || typeof value.key !== 'string' || !isReference(value.value!)
    || !Number.isSafeInteger(value.previous) || Number(value.previous) < 0) throw new Error('Invalid state update')
  location(value.namespace, value.key)
  return value as Change
}

// The same validation admits ordinary writes and a new generation's initial
// State. Only the current State view owns comparison with accepted CAS heads.
export function stateUpdates(writes: readonly StateWrite[], maxBytes = 1024 * 1024): readonly Change[] {
  const names = new Set<string>()
  return immutable(writes).map(write => {
    const name = location(write.namespace, write.key)
    if (names.has(name)) throw new Error('Duplicate state location in transaction')
    names.add(name)
    if (!Number.isSafeInteger(write.version) || write.version < 0) throw new Error('Invalid state version')
    const bytes = utf8Length(encode(write.value))
    if (bytes > maxBytes) throw new Error(`State value exceeds byte limit: received ${bytes} canonical UTF-8 JSON bytes; maximum ${maxBytes}. No write was accepted. Use bounded records or store large data separately and retain references.`)
    return {type: 'state.updated', namespace: write.namespace, key: write.key, previous: write.version, value: reference(address(write.value))}
  })
}

// The heads of one History generation, shared by every State view of it.
type Index = {readonly generation: number; observed: number; readonly heads: Map<string, Head>; readonly restored: boolean}
const indexes = new WeakMap<History, Index>()

// Mutable names point to accepted immutable values. There is no second store.
export class State {
  readonly #history: History
  readonly #generation: number
  readonly maxBytes: number

  constructor(history: History, maxBytes = 1024 * 1024) {
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new Error('Invalid state value limit')
    this.#history = history
    this.#generation = history.generation
    this.maxBytes = maxBytes
    this.#synchronize()
  }

  // What a snapshot section holds and how State folds History after it.
  static readonly fold = address({state: 1})

  // Restore the shared heads from a snapshot section before any view folds
  // History. A section that does not apply is ignored: false means the caller
  // must make History resident from its generation for a full fold.
  static restore(history: History, section: Section | undefined): boolean {
    if (indexes.has(history)) throw new Error('State heads are already folded for this History')
    if (!section || section.fold !== State.fold || section.revision < history.generation || section.revision > history.revision) return false
    const heads = new Map<string, Head>()
    for (const [name, version, ref] of JSON.parse(new TextDecoder().decode(section.bytes)) as [string, number, string][])
      heads.set(name, Object.freeze({version, value: reference(ref)}))
    indexes.set(history, {generation: history.generation, observed: section.revision, heads, restored: true})
    return true
  }

  // Whether this History's heads came from a snapshot section.
  static restored(history: History): boolean {
    const index = indexes.get(history)
    return index?.generation === history.generation && index.restored
  }

  // The shared heads as a snapshot section, as of the current revision.
  static section(history: History): Section {
    const index = new State(history).#index()
    return {revision: index.observed, fold: State.fold,
      bytes: new TextEncoder().encode(JSON.stringify([...index.heads].map(([name, head]) => [name, head.version, head.value.$ref])))}
  }

  #index(): Index {
    let index = indexes.get(this.#history)
    if (!index || index.generation !== this.#generation)
      indexes.set(this.#history, index = {generation: this.#generation, observed: this.#generation, heads: new Map(), restored: false})
    return index
  }

  // Every view reads one index of the same accepted History, including writes
  // through another view. Inside a History transaction this also supplies the
  // authoritative CAS head.
  #synchronize(): Map<string, Head> {
    const history = this.#history
    if (!history.available || history.generation !== this.#generation) throw new Error('History is unavailable or generation changed; reopen to reconcile')
    const index = this.#index()
    for (; index.observed < history.revision; index.observed++) {
      const sequence = index.observed
      for (const event of history.at(sequence).events) {
        const change = stateChange(event)
        if (!change) continue
        const key = location(change.namespace, change.key)
        if ((index.heads.get(key)?.version ?? 0) !== change.previous || !history.has(change.value.$ref, sequence + 1)) throw new Error('Invalid accepted state transition')
        index.heads.set(key, {version: sequence, value: change.value})
      }
    }
    return index.heads
  }

  // A namespace's heads in the order their keys were first written.
  heads(namespace: string): readonly (readonly [string, Head])[] {
    location(namespace, '_')
    const found: (readonly [string, Head])[] = []
    for (const [name, head] of this.#synchronize()) {
      const [scope, key] = JSON.parse(name) as [string, string]
      if (scope === namespace) found.push([key, head])
    }
    return found
  }

  get machineId(): string { return this.#history.machineId }
  get generation(): number { return this.#generation }

  async get(namespace: string, key: string): Promise<StateValue> {
    const head = this.#synchronize().get(location(namespace, key))
    return head ? immutable({version: head.version, value: await this.#history.value(head.value.$ref)}) : immutable({version: 0, value: null})
  }

  // Read accepted predecessors through their existing History links. This is
  // bounded evidence for exact compatibility, never a selection or rollback.
  async *versions(namespace: string, key: string, limit = 64): AsyncGenerator<StateValue> {
    const name = location(namespace, key)
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 256) throw new Error('Invalid state history limit')
    let version = this.#synchronize().get(name)?.version ?? 0
    for (let count = 0; version && count < limit; count++) {
      if (!this.#history.available || this.#history.generation !== this.#generation) throw new Error('History is unavailable; reopen to reconcile')
      if (version < this.#generation) throw new Error('State predecessor is outside this generation')
      const [commit] = await this.#history.read([version])
      const change = commit!.events.map(stateChange).find(change => change?.namespace === namespace && change.key === key)
      if (!change || change.previous >= version) throw new Error('Invalid state predecessor')
      yield immutable({version, value: await this.#history.value(change.value.$ref)})
      version = change.previous
    }
  }

  set(namespace: string, key: string, version: number, value: Json, signal?: AbortSignal, conditions: readonly StateCondition[] = []): Promise<StateValue> {
    const held = immutable(value)
    return this.setBatch([{namespace, key, version, value: held}], signal, conditions).then(values => values[0]!)
  }

  // A collection's version is derived from its existing heads, including removal
  // tombstones. It is an observation token, not another mutable revision record.
  version(namespace: string, key?: string): number {
    const heads = this.#synchronize()
    if (key !== undefined) return heads.get(location(namespace, key))?.version ?? 0
    location(namespace, '_')
    let version = 0
    for (const [name, head] of heads) if ((JSON.parse(name) as [string, string])[0] === namespace) version = Math.max(version, head.version)
    return version
  }

  // Bounded key discovery projects the existing State heads. A cursor is a key,
  // not a snapshot: callers that need consistency must compare observed versions.
  keys(namespace: string, prefix = '', after = '', limit = 64): readonly string[] {
    const heads = this.#synchronize()
    location(namespace, prefix || '_')
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 256) throw new Error('Invalid state page limit')
    const keys: string[] = []
    for (const encoded of heads.keys()) {
      const [scope, key] = JSON.parse(encoded) as [string, string]
      if (scope !== namespace || !key.startsWith(prefix) || key <= after) continue
      const found = keys.findIndex(current => current > key), index = found < 0 ? keys.length : found
      if (index < limit) keys.splice(index, 0, key)
      if (keys.length > limit) keys.pop()
    }
    return Object.freeze(keys)
  }

  // Several names can be admitted atomically by their existing domain owner.
  // This does not expose namespaces or transaction authority to guest tools.
  setBatch(writes: readonly StateWrite[], signal?: AbortSignal, conditions: readonly StateCondition[] = []): Promise<readonly StateValue[]> {
    const held = immutable(writes), checked = immutable(conditions)
    return this.#history.transaction(transaction => this.#commit(transaction, held, [], signal, checked))
  }

  // A domain owner may include newly prepared content in the same accepted
  // transition. The caller holds this History's transaction; no nested queue.
  async commit(transaction: Transaction, namespace: string, key: string, version: number, value: Json,
    values: readonly Json[] = [], signal?: AbortSignal, conditions: readonly StateCondition[] = []): Promise<StateValue> {
    return (await this.#commit(transaction, [{namespace, key, version, value}], values, signal, conditions))[0]!
  }

  // The same atomic batch contract for a domain owner already holding History.
  commitBatch(transaction: Transaction, writes: readonly StateWrite[], values: readonly Json[] = []): Promise<readonly StateValue[]> {
    return this.#commit(transaction, writes, values)
  }

  assertConditions(transaction: Transaction, conditions: readonly StateCondition[]): void {
    this.#history.assertTransaction(transaction)
    const heads = this.#synchronize()
    if (!Array.isArray(conditions) || conditions.length > 32) throw new Error('Invalid state conditions')
    for (const condition of conditions) {
      if (!isObject(condition) || !hasKeys(condition, ['namespace', 'version'], ['key']) || typeof condition.namespace !== 'string'
        || condition.key !== undefined && typeof condition.key !== 'string' || !Number.isSafeInteger(condition.version) || Number(condition.version) < 0)
        throw new Error('Invalid state condition')
      const current = condition.key === undefined ? this.version(condition.namespace)
        : heads.get(location(condition.namespace, condition.key))?.version ?? 0
      if (current !== condition.version) throw new Error('State version conflict: the reviewed configuration changed; read current state and review again before writing')
    }
  }

  async #commit(transaction: Transaction, writes: readonly StateWrite[], values: readonly Json[], signal?: AbortSignal, conditions: readonly StateCondition[] = []): Promise<readonly StateValue[]> {
    this.assertConditions(transaction, conditions)
    if (!writes.length || writes.length > 32) throw new Error('Invalid state transaction size')
    const held = immutable(writes), events = stateUpdates(held, this.maxBytes), heads = this.#synchronize()
    for (const write of held) {
      const name = location(write.namespace, write.key)
      const current = heads.get(name)?.version ?? 0
      if (current !== write.version) throw new Error(`State version conflict: received ${write.version}, current ${current}; read current state before writing. Versions are observed tokens, not revision counters to increment.`)
    }
    signal?.throwIfAborted()
    if (this.#history.generation !== this.#generation) throw new Error('Machine generation changed; reopen state')
    const commit = await transaction.commit(this.#history.revision, events, [...values, ...held.map(write => write.value)])
    this.#synchronize()
    return held.map(write => immutable({version: commit.sequence, value: write.value}))
  }
}
