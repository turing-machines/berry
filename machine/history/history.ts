import { address, encode, immutable, type Json } from '../memory/value.ts'
import type { Store } from './store.ts'
import { Memory, reference, isReference, type Reference } from '../memory/memory.ts'
import { exportBundle, importBundle } from '../memory/bundle.ts'

export type Commit = Readonly<{
  version: 1
  machineId: string
  sequence: number
  previous: Reference | null
  events: readonly Json[]
  values: readonly Reference[]
}>

type RecordValue = Readonly<{ commit: Commit; hash: string; values: Readonly<Record<string, Json>> }>

export type Transaction = Readonly<{
  commit(expected: number, events: readonly Json[], values?: readonly Json[]): Promise<Commit>
  admit(bytes: Uint8Array): Promise<string>
}>

// Content admission shares the journal with execution. It carries no execution
// or authority semantics; interpreters own the accepted root's meaning.
export function contentRoot(event: Json): string | undefined {
  if (!event || typeof event !== 'object' || !('type' in event) || event.type !== 'content.added') return undefined
  if (Object.keys(event).sort().join() !== 'root,type' || !('root' in event) || !isReference(event.root!)) throw new Error('Invalid content admission event')
  return event.root.$ref
}

export class History {
  readonly #store: Store
  readonly #commits: Commit[] = []
  readonly #roots = new Set<string>()
  #memory = new Memory()
  #hash: string | null = null
  #closed = false
  #failed = false
  readonly #capacity: number
  #pending = 0
  #tail: Promise<void> = Promise.resolve()
  #closing: Promise<void> | undefined

  private constructor(store: Store, capacity: number) {
    this.#store = store
    this.#capacity = capacity
  }

  static async open(store: Store, newMachineId: () => string, bundle?: Uint8Array, capacity = 256): Promise<History> {
    const history = new History(store, capacity)
    await history.#open(newMachineId, bundle)
    return history
  }

  async #open(newMachineId: () => string, bundle?: Uint8Array): Promise<void> {
    const store = this.#store
    try {
      if (!Number.isSafeInteger(this.#capacity) || this.#capacity < 1) throw new Error('Invalid history admission capacity')
      if (bundle) {
        for await (const _record of store.read()) throw new Error('History restoration requires empty storage')
        const records: string[] = []
        const imported = importBundle(bundle)
        const chain: { ref: string; commit: Commit }[] = []
        let ref: string | null = imported.root
        while (ref !== null) {
          const commit = imported.memory.get(ref) as Commit
          if (!commit || typeof commit !== 'object' || !('previous' in commit)
            || commit.previous !== null && !isReference(commit.previous)) throw new Error('Bundle root is not a history')
          chain.push({ ref, commit })
          ref = commit.previous?.$ref ?? null
        }
        for (const { ref, commit } of chain.reverse()) {
          if (!Array.isArray(commit.values) || commit.values.some(value => !isReference(value))) throw new Error('Invalid history values')
          const record = encode({ commit, hash: ref,
            values: Object.fromEntries(commit.values.map(value => [value.$ref, imported.memory.get(value.$ref)])) })
          this.#restore(record)
          records.push(record)
        }
        await store.initialize(records.map((record, index) => ({ sequence: this.#commits[index]!.sequence, record })))
      } else for await (const record of store.read()) this.#restore(record)
      if (this.#commits.length === 0) {
        const machineId = newMachineId()
        if (!/^[a-zA-Z0-9-]{1,128}$/.test(machineId)) throw new Error('Invalid machine identity')
        await this.#append({ version: 1, machineId, sequence: 0, previous: null, events: [], values: [] }, {})
      }
    } catch (error) {
      await store.close().catch(() => {})
      throw error
    }
  }

  get machineId(): string { return this.#commits[0]!.machineId }
  get generation(): number { return this.#commits[0]!.sequence }
  get revision(): number { return (this.#commits.at(-1)?.sequence ?? -1) + 1 }
  get commits(): readonly Commit[] { return this.#commits.slice() }
  get roots(): readonly string[] { return [...this.#roots] }
  get available(): boolean { return !this.#closed && !this.#failed }
  get pending(): number { return this.#pending }

  // The owner serializes preparation through durable acknowledgement and local
  // publication. The callback must not await models, Tools, or nested admission.
  transaction<T>(apply: (transaction: Transaction) => Promise<T>): Promise<T> {
    if (this.#closing || !this.available) return Promise.reject(new Error('History is unavailable; reopen to reconcile'))
    if (this.#pending >= this.#capacity) return Promise.reject(new Error('History admission capacity exceeded'))
    this.#pending++
    const operation = this.#tail.then(async () => {
      this.#available()
      let active = true
      let writing: Promise<unknown> | undefined
      const write = <R>(action: () => Promise<R>): Promise<R> => {
        if (!active || writing) return Promise.reject(new Error('History transaction is inactive or already writing'))
        const result = action()
        writing = result
        void result.then(() => { writing = undefined }, () => { writing = undefined })
        return result
      }
      const transaction: Transaction = Object.freeze({
        commit: (expected, events, values = []) => write(() => this.#commit(expected, events, values)),
        admit: bytes => write(() => this.#admit(bytes)),
      })
      try { return await apply(transaction) } finally {
        active = false
        // Even a caller that returns early cannot release an outstanding write.
        await writing
      }
    })
    const settled = operation.finally(() => { this.#pending-- })
    this.#tail = settled.then(() => {}, () => {})
    return settled
  }

  async admit(bytes: Uint8Array): Promise<string> {
    const snapshot = bytes.slice()
    return this.transaction(transaction => transaction.admit(snapshot))
  }

  async #admit(bytes: Uint8Array): Promise<string> {
    this.#available()
    const { memory, root } = importBundle(bytes)
    if (!this.#roots.has(root)) await this.#commit(this.revision, [{ type: 'content.added', root: reference(root) }],
      memory.closure(root).map(ref => memory.get(ref)))
    return root
  }

  // The host must stop execution and join resource cleanup before replacing history.
  reset(generation: number): Promise<void> {
    return this.transaction(() => this.#reset(generation))
  }

  async #reset(generation: number): Promise<void> {
    this.#available()
    if (generation !== this.generation) throw new Error('Machine generation changed')
    const commit = immutable<Commit>({ version: 1, machineId: this.machineId, sequence: this.revision,
      previous: null, events: [], values: [] })
    const hash = address(commit)
    const memory = new Memory()
    memory.put(commit)
    try { await this.#store.reset(commit.sequence, encode({ commit, hash, values: {} })) }
    catch (error) { this.#failed = true; throw error }
    this.#commits.length = 0
    this.#roots.clear()
    this.#memory = memory
    this.#publish(commit, hash)
  }

  value(ref: string): Json { return this.#memory.get(ref) }
  export(root?: string): Uint8Array {
    this.#available()
    return exportBundle(this.#memory, root ?? this.#hash!)
  }

  async commit(expected: number, events: readonly Json[], values: readonly Json[] = []): Promise<Commit> {
    const held = immutable({ events, values })
    return this.transaction(transaction => transaction.commit(expected, held.events, held.values))
  }

  async #commit(expected: number, events: readonly Json[], values: readonly Json[] = []): Promise<Commit> {
    this.#available()
    if (expected !== this.revision) throw new Error('Stale history revision')
    if (events.length === 0) throw new Error('A commit requires events')
    for (const event of events) contentRoot(event)
    const added: Record<string, Json> = Object.create(null)
    for (const value of values) {
      const ref = address(value)
      if (!this.#memory.has(ref)) added[ref] = value
    }
    return this.#append({ version: 1, machineId: this.machineId, sequence: expected,
      previous: reference(this.#hash!), events, values: Object.keys(added).sort().map(reference) }, added)
  }

  close(): Promise<void> {
    this.#closing ??= this.#tail.then(async () => {
      this.#closed = true
      await this.#store.close()
    })
    return this.#closing
  }

  #available(): void {
    if (this.#closed || this.#failed) throw new Error('History is unavailable; reopen to reconcile')
  }

  async #append(proposal: Commit, values: Readonly<Record<string, Json>>): Promise<Commit> {
    const commit = immutable(proposal), held = immutable(values)
    const hash = address(commit)
    const prepared = this.#memory.prepare([...Object.values(held), commit])
    try { await this.#store.append(commit.sequence, encode({ commit, hash, values: held })) }
    catch (error) { this.#failed = true; throw error }
    prepared.publish()
    this.#publish(commit, hash)
    return commit
  }

  #restore(record: string): void {
    const parsed = JSON.parse(record) as RecordValue
    if (encode(parsed) !== record || !parsed || Object.keys(parsed).sort().join() !== 'commit,hash,values') {
      throw new Error('Invalid history envelope')
    }
    const { commit, hash, values } = parsed
    if (!commit || Object.keys(commit).sort().join() !== 'events,machineId,previous,sequence,values,version'
      || commit.version !== 1 || !Number.isSafeInteger(commit.sequence) || commit.sequence < 0
      || this.#commits.length > 0 && commit.sequence !== this.revision
      || (commit.previous === null ? this.#hash !== null : !isReference(commit.previous) || commit.previous.$ref !== this.#hash)
      || typeof commit.machineId !== 'string' || !/^[a-zA-Z0-9-]{1,128}$/.test(commit.machineId)
      || (this.#commits.length > 0 && commit.machineId !== this.machineId)
      || !Array.isArray(commit.events) || !Array.isArray(commit.values) || commit.values.some(ref => !isReference(ref))
      || !values || Array.isArray(values) || typeof values !== 'object' || address(commit) !== hash
      || encode(commit.values) !== encode(Object.keys(values).sort().map(reference))) {
      throw new Error('Corrupt or unsupported history commit')
    }
    if (this.#commits.length === 0 && (commit.events.length !== 0 || commit.values.length !== 0)) throw new Error('Invalid machine origin')
    if (this.#commits.length > 0 && commit.events.length === 0) throw new Error('Empty execution commit')
    for (const [ref, value] of Object.entries(values)) {
      if (address(value) !== ref || this.#memory.has(ref)) throw new Error('Invalid immutable value')
    }
    for (const event of commit.events) contentRoot(event)
    this.#memory.prepare([...Object.values(values), commit]).publish()
    this.#publish(immutable(commit), hash)
  }

  #publish(commit: Commit, hash: string): void {
    this.#commits.push(commit)
    this.#hash = hash
    for (const event of commit.events) {
      const root = contentRoot(event)
      if (root !== undefined) this.#roots.add(root)
    }
  }
}
