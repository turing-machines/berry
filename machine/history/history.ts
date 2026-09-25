import { address, digest, encode, immutable, type Json } from './value.ts'
import type { Store } from './store.ts'

export type Commit = Readonly<{
  version: 1
  machineId: string
  sequence: number
  previous: string | null
  events: readonly Json[]
  values: Readonly<Record<string, Json>>
}>

export class History {
  readonly #store: Store
  readonly #commits: Commit[] = []
  readonly #values = new Map<string, Json>()
  #hash: string | null = null
  #closed = false
  #failed = false

  constructor(store: Store, newMachineId: () => string) {
    this.#store = store
    try {
      for (const record of store.read()) this.#restore(record)
      if (this.#commits.length === 0) {
        const machineId = newMachineId()
        if (!/^[a-zA-Z0-9-]{1,128}$/.test(machineId)) throw new Error('Invalid machine identity')
        this.#append({ version: 1, machineId, sequence: 0, previous: null, events: [], values: {} })
      }
    } catch (error) {
      store.close()
      throw error
    }
  }

  get machineId(): string { return this.#commits[0]!.machineId }
  get generation(): number { return this.#commits[0]!.sequence }
  get revision(): number { return (this.#commits.at(-1)?.sequence ?? -1) + 1 }
  get commits(): readonly Commit[] { return this.#commits.slice() }

  // The host must stop execution and join resource cleanup before replacing history.
  reset(generation: number): void {
    if (this.#closed || this.#failed) throw new Error('History is unavailable; reopen to reconcile')
    if (generation !== this.generation) throw new Error('Machine generation changed')
    const commit = immutable<Commit>({ version: 1, machineId: this.machineId, sequence: this.revision,
      previous: null, events: [], values: {} })
    const hash = digest(encode(commit))
    try { this.#store.reset(commit.sequence, encode({ commit, hash })) }
    catch (error) { this.#failed = true; throw error }
    this.#commits.length = 0
    this.#values.clear()
    this.#publish(commit, hash)
  }

  value(ref: string): Json {
    if (!this.#values.has(ref)) throw new Error(`Unknown value: ${ref}`)
    return this.#values.get(ref)!
  }

  commit(expected: number, events: readonly Json[], values: readonly Json[] = []): Commit {
    if (this.#closed || this.#failed) throw new Error('History is unavailable; reopen to reconcile')
    if (expected !== this.revision) throw new Error('Stale history revision')
    if (events.length === 0) throw new Error('An execution commit requires events')
    const added: Record<string, Json> = Object.create(null)
    for (const value of values) {
      const ref = address(value)
      if (!this.#values.has(ref)) added[ref] = value
    }
    return this.#append({ version: 1, machineId: this.machineId, sequence: expected,
      previous: this.#hash, events, values: added })
  }

  close(): void {
    if (this.#closed) return
    this.#closed = true
    this.#store.close()
  }

  #append(proposal: Commit): Commit {
    const commit = immutable(proposal)
    const body = encode(commit)
    const hash = digest(body)
    try {
      this.#store.append(commit.sequence, encode({ commit, hash }))
    } catch (error) {
      this.#failed = true
      throw error
    }
    this.#publish(commit, hash)
    return commit
  }

  #restore(record: string): void {
    const parsed = JSON.parse(record) as { commit: Commit; hash: string }
    if (encode(parsed) !== record || Object.keys(parsed).sort().join() !== 'commit,hash') {
      throw new Error('Invalid history envelope')
    }
    const { commit, hash } = parsed
    if (!commit || Object.keys(commit).sort().join() !== 'events,machineId,previous,sequence,values,version'
      || commit.version !== 1 || !Number.isSafeInteger(commit.sequence) || commit.sequence < 0
      || this.#commits.length > 0 && commit.sequence !== this.revision || commit.previous !== this.#hash
      || typeof commit.machineId !== 'string' || !/^[a-zA-Z0-9-]{1,128}$/.test(commit.machineId)
      || (this.#commits.length > 0 && commit.machineId !== this.machineId)
      || !Array.isArray(commit.events) || !commit.values || Array.isArray(commit.values)
      || typeof commit.values !== 'object' || digest(encode(commit)) !== hash) {
      throw new Error('Corrupt or unsupported history commit')
    }
    if (this.#commits.length === 0 && (commit.events.length !== 0 || Object.keys(commit.values).length !== 0)) {
      throw new Error('Invalid machine origin')
    }
    if (this.#commits.length > 0 && commit.events.length === 0) throw new Error('Empty execution commit')
    for (const [ref, value] of Object.entries(commit.values)) {
      if (address(value) !== ref || this.#values.has(ref)) throw new Error('Invalid immutable value')
    }
    this.#publish(immutable(commit), hash)
  }

  #publish(commit: Commit, hash: string): void {
    for (const [ref, value] of Object.entries(commit.values)) this.#values.set(ref, value)
    this.#commits.push(commit)
    this.#hash = hash
  }
}
