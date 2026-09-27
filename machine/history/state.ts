import { hasKeys, isObject } from '../../utils/object.ts'
import { address, encode, immutable, type Json } from '../memory/value.ts'
import { isReference, reference, type Reference } from '../memory/memory.ts'
import { History, type Transaction } from './history.ts'

type Change = Readonly<{type: 'state.updated'; namespace: string; key: string; previous: number; value: Reference}>
type Head = Readonly<{version: number; value: Reference}>
export type StateValue = Readonly<{version: number; value: Json}>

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

// Mutable names point to accepted immutable values. There is no second store.
export class State {
  readonly #history: History
  readonly #heads = new Map<string, Head>()
  readonly #generation: number
  readonly maxBytes: number

  constructor(history: History, maxBytes = 1024 * 1024) {
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new Error('Invalid state value limit')
    this.#history = history
    this.#generation = history.generation
    this.maxBytes = maxBytes
    for (let sequence = history.generation; sequence < history.revision; sequence++) {
      for (const event of history.at(sequence).events) {
        const change = stateChange(event)
        if (!change) continue
        const key = location(change.namespace, change.key)
        if ((this.#heads.get(key)?.version ?? 0) !== change.previous || !history.has(change.value.$ref, sequence + 1)) throw new Error('Invalid accepted state transition')
        this.#heads.set(key, {version: sequence, value: change.value})
      }
    }
  }

  async get(namespace: string, key: string): Promise<StateValue> {
    if (!this.#history.available || this.#history.generation !== this.#generation) throw new Error('History is unavailable; reopen to reconcile')
    const head = this.#heads.get(location(namespace, key))
    return head ? immutable({version: head.version, value: await this.#history.value(head.value.$ref)}) : immutable({version: 0, value: null})
  }

  set(namespace: string, key: string, version: number, value: Json, signal?: AbortSignal): Promise<StateValue> {
    const held = immutable(value)
    return this.#history.transaction(transaction => this.commit(transaction, namespace, key, version, held, [], signal))
  }

  // A domain owner may include newly prepared content in the same accepted
  // transition. The caller holds this History's transaction; no nested queue.
  async commit(transaction: Transaction, namespace: string, key: string, version: number, value: Json,
    values: readonly Json[] = [], signal?: AbortSignal): Promise<StateValue> {
    this.#history.assertTransaction(transaction)
    const name = location(namespace, key), held = immutable(value)
    if (!Number.isSafeInteger(version) || version < 0) throw new Error('Invalid state version')
    if (new TextEncoder().encode(encode(held)).byteLength > this.maxBytes) throw new Error('State value exceeds byte limit')
    signal?.throwIfAborted()
    if (this.#history.generation !== this.#generation) throw new Error('Machine generation changed; reopen state')
    if ((this.#heads.get(name)?.version ?? 0) !== version) throw new Error('State version conflict; read current state before writing')
    const ref = reference(address(held))
    const commit = await transaction.commit(this.#history.revision,
      [{type: 'state.updated', namespace, key, previous: version, value: ref}], [...values, held])
    this.#heads.set(name, {version: commit.sequence, value: ref})
    return immutable({version: commit.sequence, value: held})
  }
}
