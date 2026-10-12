import {utf8Length} from '../../utils/utf8.ts'
import { hasKeys, isObject } from '../../utils/object.ts'
import { address, digest, encode, immutable, parse, type Json } from '../memory/value.ts'
import type { Store, Commit, ResetStore } from './store.ts'
import { Memory, reference, isReference, prepareValues } from '../memory/memory.ts'
import { importBundle, BundleEncoder, collectBundle, bundleLimits, type BundleLimits } from '../memory/bundle.ts'
import { closure } from '../memory/closure.ts'
import { ValueCache } from '../memory/cache.ts'
import {Logger, logError} from '../../utils/log.ts'

type RecordValue = Readonly<{ commit: Commit; hash: string; values: Readonly<Record<string, Json>> }>
type Location = Readonly<{ sequence: number; edges: readonly string[]; bytes: number; commit?: Commit }>
type Options = Readonly<{ bundle?: Uint8Array; capacity?: number; bundleLimits?: BundleLimits; cacheBytes?: number; log?: Logger }>

export type Transaction = Readonly<{
  commit(expected: number, events: readonly Json[], values?: readonly Json[]): Promise<Commit>
  admit(bytes: Uint8Array): Promise<string>
}>

// Content admission shares the journal with execution. It carries no execution
// or authority semantics; interpreters own the accepted root's meaning.
export function contentRoot(event: Json): string | undefined {
  if (!event || typeof event !== 'object' || !('type' in event) || event.type !== 'content.added') return undefined
  if (!hasKeys(event, ['root', 'type']) || !('root' in event) || !isReference(event.root!)) throw new Error('Invalid content admission event')
  return event.root.$ref
}

export class History {
  #log: Logger
  readonly #store: Store
  readonly #commits: Commit[] = []
  readonly #roots = new Set<string>()
  #index = new Map<string, Location>()
  readonly #cache: ValueCache
  readonly #reads = new Map<string, Promise<Json>>()
  #hash: string | null = null
  #closed = false
  #failed = false
  #resetting = false
  readonly #capacity: number
  #pending = 0
  #tail: Promise<void> = Promise.resolve()
  #transaction: Transaction | undefined
  #closing: Promise<void> | undefined

  private constructor(store: Store, capacity: number, cacheBytes: number, log: Logger) {
    this.#log = log.scope('history')
    this.#store = store
    this.#capacity = capacity
    this.#cache = new ValueCache(cacheBytes)
  }

  static async open(store: Store, newMachineId: () => string, options: Options = {}): Promise<History> {
    let history: History
    try { history = new History(store, options.capacity ?? 256, options.cacheBytes ?? 8 * 1024 * 1024, options.log ?? Logger.silent()) }
    catch (error) { await store.close().catch(() => {}); throw error }
    const started = history.#log.time()
    try {await history.#open(newMachineId, options.bundle, options.bundleLimits ?? bundleLimits)}
    catch (error) {history.#log.emit('error', 'history.open', {...logError(error), outcome: 'failed', durationMs: history.#log.elapsed(started)}); throw error}
    history.#log = history.#log.with({machineId: history.machineId})
    history.#log.emit('info', 'history.open', {outcome: 'completed', durationMs: history.#log.elapsed(started),
      revision: history.revision, generation: history.generation, values: history.#index.size})
    return history
  }

  static async erase(store: ResetStore, expected: Readonly<{machineId: string; generation: number; revision?: number}>, cleanup: () => void | Promise<void>): Promise<void> {
    try {
      expected = immutable(expected)
      const boundaries = await store.boundaries()
      if (boundaries.length < 1 || boundaries.length > 2) throw new Error('Pending reset has no machine history')
      const commits = boundaries.map(boundary => {
        const commit = JSON.parse(boundary.commit) as Commit
        if (!commit || !hasKeys(commit, ['events', 'machineId', 'previous', 'sequence', 'values', 'version'])
          || commit.version !== 1 || !Number.isSafeInteger(commit.sequence) || commit.sequence < 0
          || commit.sequence !== boundary.sequence || typeof commit.machineId !== 'string' || !/^[a-zA-Z0-9-]{1,128}$/.test(commit.machineId)
          || commit.previous !== null && !isReference(commit.previous) || !Array.isArray(commit.events)
          || !Array.isArray(commit.values) || commit.values.some(ref => !isReference(ref))
          || encode(commit) !== boundary.commit || address(commit) !== boundary.hash) throw new Error('Invalid journal boundary')
        return commit
      })
      const first = commits[0]!, last = commits.at(-1)!
      if (first.previous !== null || first.events.length || first.values.length
        || first.machineId !== expected.machineId || last.machineId !== first.machineId
        || first.sequence < expected.generation || last.sequence < first.sequence
        || commits.length > 1 && (last.sequence === first.sequence || last.previous === null)
        || !Number.isSafeInteger(last.sequence + 1)) throw new Error('Pending reset does not match this machine')
      // A lost acknowledgement must never erase work from the new generation.
      if (first.sequence > expected.generation) return
      if (expected.revision !== undefined && expected.revision !== last.sequence + 1)
        throw new Error('History changed after reset preparation')
      await cleanup()
      const commit: Commit = {version: 1, machineId: first.machineId, sequence: last.sequence + 1,
        previous: null, events: [], values: []}
      await store.reset(commit.sequence, encode({commit, hash: address(commit), values: {}}))
    } finally {await store.close()}
  }

  async #open(newMachineId: () => string, bundle: Uint8Array | undefined, allowance: BundleLimits): Promise<void> {
    const store = this.#store
    try {
      if (!Number.isSafeInteger(this.#capacity) || this.#capacity < 1) throw new Error('Invalid history admission capacity')
      if (bundle) {
        // Decode while the supplied bytes and allowance still belong to this
        // opening boundary, before the first asynchronous storage observation.
        const imported = importBundle(bundle, allowance)
        for await (const _record of store.read()) throw new Error('History restoration requires empty storage')
        const records: string[] = []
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
          const record = { commit, hash: ref,
            values: Object.fromEntries(commit.values.map(value => [value.$ref, imported.memory.get(value.$ref)])) }
          this.#restore(record)
          records.push(encode(record))
        }
        await store.initialize(records.map((record, index) => ({ sequence: this.#commits[index]!.sequence, record })))
      } else for await (const record of store.read()) {
        const parsed = parse(record) as RecordValue
        this.#restore(parsed, record)
      }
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
  at(sequence: number): Commit {
    if (!Number.isSafeInteger(sequence) || sequence < this.generation || sequence >= this.revision) throw new Error('Invalid commit sequence')
    return this.#commits[sequence - this.generation]!
  }
  get roots(): readonly string[] { return [...this.#roots] }
  get available(): boolean { return !this.#closed && !this.#failed && !this.#resetting }
  get pending(): number { return this.#pending }

  // The owner serializes preparation through durable acknowledgement and local
  // publication. The callback must not await models, Tools, or nested admission.
  transaction<T>(apply: (transaction: Transaction) => Promise<T>): Promise<T> {
    if (this.#closing || !this.available) return Promise.reject(new Error('History is unavailable; reopen to reconcile'))
    if (this.#pending >= this.#capacity) {
      this.#log.emit('warn', 'history.admission', {outcome: 'refused', reason: 'capacity', pending: this.#pending, capacity: this.#capacity})
      return Promise.reject(new Error('History admission capacity exceeded'))
    }
    const queued = this.#log.time()
    this.#pending++
    const operation = this.#tail.then(async () => {
      const started = this.#log.time(), queueMs = this.#log.elapsed(queued)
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
      this.#transaction = transaction
      let failed = false
      try { return await apply(transaction) }
      catch (error) {failed = true; throw error}
      finally {
        active = false
        this.#transaction = undefined
        // Even a caller that returns early cannot release an outstanding write.
        try {await writing}
        catch (error) {failed = true; throw error}
        finally {this.#log.emit(failed ? 'warn' : 'debug', 'history.transaction', {outcome: failed ? 'failed' : 'completed',
          queueMs, durationMs: this.#log.elapsed(started), pending: this.#pending, revision: this.revision})}
      }
    })
    const settled = operation.finally(() => { this.#pending-- })
    this.#tail = settled.then(() => {}, () => {})
    return settled
  }

  assertTransaction(transaction: Transaction): void {
    if (transaction !== this.#transaction) throw new Error('Transaction does not belong to the active History admission')
  }

  async admit(bytes: Uint8Array): Promise<string> {
    const snapshot = new Uint8Array(bytes)
    return this.transaction(transaction => transaction.admit(snapshot))
  }

  // Link already retained content without materializing its transitive bytes.
  // Ordinary commit validation rejects every missing reference atomically.
  retain(value: Json): Promise<string> {
    const snapshot = immutable(value), root = address(snapshot)
    return this.transaction(async transaction => {
      if (!this.#roots.has(root)) await transaction.commit(this.revision,
        [{type: 'content.added', root: reference(root)}], [snapshot])
      return root
    })
  }

  async #admit(bytes: Uint8Array): Promise<string> {
    this.#available()
    const { memory, root } = importBundle(bytes)
    if (!this.#roots.has(root)) await this.#commit(this.revision, [{ type: 'content.added', root: reference(root) }],
      Array.from(memory.closure(root), ref => memory.get(ref)))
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
    this.#resetting = true
    try {
      await Promise.allSettled(this.#reads.values())
      await this.#store.reset(commit.sequence, encode({ commit, hash, values: {} }))
      this.#commits.length = 0
      this.#roots.clear()
      this.#index = new Map()
      this.#cache.clear()
      this.#publish(commit, hash, [commit], [hash], [utf8Length(encode(commit))], [[]], false)
    } catch (error) { this.#failed = true; throw error }
    finally { this.#resetting = false }
  }

  has(ref: string, before = this.revision): boolean {
    const location = this.#index.get(ref)
    return location !== undefined && location.sequence < before
  }
  get cache() { return Object.freeze({ bytes: this.#cache.bytes, values: this.#cache.size }) }

  async value(ref: string): Promise<Json> {
    const location = this.#index.get(ref)
    if (!location) throw new Error(`Unknown value: ${ref}`)
    this.#readable()
    if (location.commit) return location.commit as Json
    const cached = this.#cache.get(ref)
    if (cached !== undefined) {
      this.#log.emit('trace', 'history.read', {cached: true, cacheBytes: this.#cache.bytes})
      return cached
    }
    const pending = this.#reads.get(ref)
    if (pending) return pending
    if (this.#reads.size >= this.#capacity) throw new Error('History read capacity exceeded')
    const index = this.#index
    const reading = this.#load(ref, location, index).finally(() => { this.#reads.delete(ref) })
    this.#reads.set(ref, reading)
    return reading
  }

  async #load(ref: string, location: Location, index: Map<string, Location>): Promise<Json> {
    const started = this.#log.time()
    try {
      const encoded = await this.#store.get(location.sequence, ref)
      if (encoded === undefined) throw new Error('Committed value is missing')
      const value = parse(encoded)
      const canonical = encode(value)
      if (canonical !== encoded || digest(canonical) !== ref) throw new Error('Invalid immutable value')
      if (index !== this.#index) throw new Error('Machine generation changed during value read')
      this.#cache.put(ref, value)
      this.#log.emit('debug', 'history.read', {outcome: 'completed', cached: false, durationMs: this.#log.elapsed(started), bytes: location.bytes})
      return value
    } catch (error) {
      this.#log.emit('error', 'history.read', {...logError(error), outcome: 'failed', durationMs: this.#log.elapsed(started)})
      if (index === this.#index) this.#failed = true; throw error
    }
  }

  async export(root?: string, allowance: BundleLimits = bundleLimits): Promise<Uint8Array> {
    return collectBundle(await Array.fromAsync(this.exportStream(root, allowance)))
  }
  exportStream(root?: string, allowance: BundleLimits = bundleLimits): AsyncIterableIterator<Uint8Array> {
    this.#available()
    const selected = root ?? this.#hash!, index = this.#index, encoder = new BundleEncoder(selected, allowance)
    const refs = [...closure(selected, ref => {
      const item = index.get(ref)
      if (!item) throw new Error(`Unknown value: ${ref}`)
      return item.edges
    }, allowance.values)]
    const measure = new BundleEncoder(selected, allowance)
    measure.start()
    for (const ref of refs) measure.measureValue(index.get(ref)!.bytes)
    measure.end()
    const read = (ref: string) => this.value(ref)
    const current = () => index === this.#index
    return (async function* () {
      yield encoder.start()
      for (const ref of refs) {
        if (!current()) throw new Error('Machine generation changed during export')
        const value = await read(ref)
        if (!current()) throw new Error('Machine generation changed during export')
        yield encoder.write(value)
      }
      if (!current()) throw new Error('Machine generation changed during export')
      yield encoder.end()
    })()
  }

  async load(root: string, allowance: BundleLimits = bundleLimits): Promise<Memory> {
    const memory = new Memory(), index = this.#index
    const encoder = new BundleEncoder(root, allowance)
    encoder.start()
    for (const ref of closure(root, ref => {
      const item = index.get(ref)
      if (!item) throw new Error(`Unknown value: ${ref}`)
      return item.edges
    }, allowance.values)) {
      if (index !== this.#index) throw new Error('Machine generation changed during content loading')
      const value = await this.value(ref)
      if (index !== this.#index) throw new Error('Machine generation changed during content loading')
      encoder.write(value)
      memory.put(value)
    }
    encoder.end()
    return memory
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
      if (!this.#index.has(ref)) added[ref] = value
    }
    return this.#append({ version: 1, machineId: this.machineId, sequence: expected,
      previous: reference(this.#hash!), events, values: Object.keys(added).sort().map(reference) }, added)
  }

  close(finalize?: () => Promise<void>): Promise<void> {
    this.#closing ??= this.#tail.then(async () => {
      try {await finalize?.()}
      finally {
        this.#closed = true
        await Promise.allSettled(this.#reads.values())
        await this.#store.close()
      }
    })
    return this.#closing
  }

  #available(): void {
    if (!this.available) throw new Error('History is unavailable; reopen to reconcile')
  }

  #readable(): void {
    if (this.#closed || this.#resetting) throw new Error('History is unavailable for reading')
  }

  async #append(proposal: Commit, values: Readonly<Record<string, Json>>): Promise<Commit> {
    const started = this.#log.time()
    const keys = Object.keys(values).sort()
    const prepared = prepareValues([...keys.map(key => values[key]!), proposal], ref => this.has(ref))
    const commit = prepared.values.at(-1)! as Commit, hash = prepared.refs.at(-1)!
    try { await this.#store.append(commit.sequence, this.#record(hash, keys, prepared.encodings)) }
    catch (error) {
      this.#log.emit('error', 'history.append', {...logError(error), outcome: 'unknown', revision: commit.sequence,
        durationMs: this.#log.elapsed(started)})
      this.#failed = true; throw error
    }
    this.#publish(commit, hash, prepared.values, prepared.refs, prepared.sizes, prepared.edges, true)
    this.#log.emit('debug', 'history.append', {outcome: 'completed', revision: commit.sequence,
      durationMs: this.#log.elapsed(started), values: keys.length, events: commit.events.length,
      bytes: prepared.sizes.reduce((total, size) => total + size, 0)})
    return commit
  }

  #record(hash: string, keys: readonly string[], encodings: readonly string[]): string {
    return `{"commit":${encodings.at(-1)!},"hash":${JSON.stringify(hash)},"values":{${keys.map((key, index) => `${JSON.stringify(key)}:${encodings[index]!}`).join(',')}}}`
  }

  #restore(parsed: RecordValue, record?: string): void {
    if (!parsed || !hasKeys(parsed, ['commit', 'hash', 'values'])) {
      throw new Error('Invalid history envelope')
    }
    const { commit, hash, values } = parsed
    if (!commit || !hasKeys(commit, ['events', 'machineId', 'previous', 'sequence', 'values', 'version'])
      || commit.version !== 1 || !Number.isSafeInteger(commit.sequence) || commit.sequence < 0
      || this.#commits.length > 0 && commit.sequence !== this.revision
      || (commit.previous === null ? this.#hash !== null : !isReference(commit.previous) || commit.previous.$ref !== this.#hash)
      || typeof commit.machineId !== 'string' || !/^[a-zA-Z0-9-]{1,128}$/.test(commit.machineId)
      || (this.#commits.length > 0 && commit.machineId !== this.machineId)
      || !Array.isArray(commit.events) || !Array.isArray(commit.values) || commit.values.some(ref => !isReference(ref))
      || !isObject(values)
      || encode(commit.values) !== encode(Object.keys(values).sort().map(reference))) {
      throw new Error('Corrupt or unsupported history commit')
    }
    if (this.#commits.length === 0 && (commit.events.length !== 0 || commit.values.length !== 0)) throw new Error('Invalid machine origin')
    if (this.#commits.length > 0 && commit.events.length === 0) throw new Error('Empty execution commit')
    const keys = Object.keys(values).sort()
    const prepared = prepareValues([...keys.map(key => values[key]!), commit], ref => this.has(ref))
    if (prepared.refs.at(-1) !== hash) throw new Error('Corrupt history commit')
    for (const [index, ref] of keys.entries()) {
      if (prepared.refs[index] !== ref || this.#index.has(ref)) throw new Error('Invalid immutable value')
    }
    if (record !== undefined && this.#record(hash, keys, prepared.encodings) !== record) throw new Error('Invalid history envelope')
    for (const event of commit.events) contentRoot(event)
    this.#publish(prepared.values.at(-1)! as Commit, hash, prepared.values, prepared.refs, prepared.sizes, prepared.edges, false)
  }

  #publish(commit: Commit, hash: string, values: readonly Json[], refs: readonly string[], sizes: readonly number[], edges: readonly (readonly string[])[], cache: boolean): void {
    for (const [i, value] of values.entries()) {
      const ref = refs[i]!
      this.#index.set(ref, { sequence: commit.sequence, edges: edges[i]!, bytes: sizes[i]!,
        ...(ref === hash ? { commit } : {}) })
      if (cache && ref !== hash) this.#cache.put(ref, value)
    }
    this.#commits.push(commit)
    this.#hash = hash
    for (const event of commit.events) {
      const root = contentRoot(event)
      if (root !== undefined) this.#roots.add(root)
    }
  }
}
