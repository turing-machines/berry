import {name} from './name.ts'
import {checkEntryCount, type Entry, type StateRow, type StateRows, type StateSelection, type StoreLimits} from './store.ts'

// Storage returns live rows at one revision. Exact reads restore requested
// positions, including absent keys. A full ordered page supplies its cursor.
export abstract class StateReader {
  abstract readonly limits: StoreLimits
  protected abstract rows(namespace: string, selection: StateSelection, signal?: AbortSignal, session?: string): StateRows | Promise<StateRows>

  async read(namespace: string, keys: readonly string[], signal?: AbortSignal, session?: string) {
    if (!Array.isArray(keys)) throw new Error('State keys must be an array')
    const count = keys.length
    checkEntryCount(count, this.limits.entries)
    // Capture every requested position before storage can yield. The same
    // index verifies uniqueness and places live rows back in request order.
    const byKey = new Map<string, StateRow | undefined>()
    for (let i = 0; i < count; i++) byKey.set(name(keys[i]), undefined)
    if (byKey.size !== count) throw new Error('Duplicate State key')
    const selected = Object.freeze([...byKey.keys()])
    const {revision, entries: found} = await this.#snapshot(namespace, {keys: selected}, signal, session)
    for (const row of found) byKey.set(row.key, row)
    const entries = selected.map((key): Entry => byKey.get(key) ?? Object.freeze({key, version: 0, content: null}))
    return Object.freeze({revision, entries: Object.freeze(entries), next: null})
  }

  async list(namespace: string, after: string | null, limit: number, signal?: AbortSignal) {
    checkEntryCount(limit, this.limits.entries)
    const {revision, entries} = await this.#snapshot(namespace, {after: after === null ? null : name(after), limit}, signal)
    const next = entries.length === limit ? entries.at(-1)!.key : null
    return Object.freeze({revision, entries: Object.freeze(entries), next})
  }

  #snapshot(namespace: string, selection: StateSelection, signal?: AbortSignal, session?: string) {
    signal?.throwIfAborted()
    return this.rows(name(namespace), Object.freeze(selection), signal, session === undefined ? undefined : name(session))
  }
}
