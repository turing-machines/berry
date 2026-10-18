import {utf8Length} from '../../utils/utf8.ts'
import { hasKeys, isObject } from '../../utils/object.ts'
import {address, encode, immutable, EncodedValue, type Json} from '../memory/value.ts'
import {readBatchLimit, type Store, type Commit, type ResetStore, type StoreRecord} from './store.ts'
import {decodeSnapshot, encodeSnapshot, type Section} from './snapshot.ts'
import {SectionReader, SectionWriter, Table} from './index.ts'
import { Memory, reference, isReference, prepareValues, references } from '../memory/memory.ts'
import {readDocumentSync, packDocument, documentLinks, documentReferences, documentLimits, type StoredValue} from '../memory/document.ts'
import {createRecord, packedRecord, retainedRecord, readIndexedRecord, readJournalEntry, pageIndex, type JournalEntry, type PageLinks, type StoredRecord} from './record.ts'
import { importBundle, BundleEncoder, collectBundle, bundleLimits, type BundleLimits } from '../memory/bundle.ts'
import { closure } from '../memory/closure.ts'
import { ValueCache } from '../memory/cache.ts'
import {Logger, logError} from '../../utils/log.ts'

// A commit's location holds the commit while it is resident and null before
// that, when History opened from a snapshot after it.
type Location = Readonly<{ sequence: number; bytes: number; root?: import('../memory/memory.ts').Reference; commit?: Commit | null }>
// A snapshot opening restores History's index and leaves earlier commits in
// storage; their owners restore from the same snapshot or hydrate History.
type Options = Readonly<{ bundle?: Uint8Array; capacity?: number; bundleLimits?: BundleLimits; cacheBytes?: number; log?: Logger; snapshot?: boolean }>
type Block = ReturnType<typeof documentLinks> & Readonly<{sequence: number; bytes: number}>
class NotResident extends Error {}
const byRef = ([a]: readonly [string, unknown], [b]: readonly [string, unknown]) => a < b ? -1 : a > b ? 1 : 0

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
  // Commits from #first on are resident; every commit's hash is indexed.
  #commits: Commit[] = []
  #first = 0
  #generation = 0
  #machineId = ''
  // Commit hashes by sequence: the snapshot's, then those published after it.
  #snapshotHashes: Readonly<{bytes: Buffer; offset: number; count: number}> | undefined
  #hashes: string[] = []
  readonly #roots = new Map<string, number>()
  #sections: ReadonlyMap<string, Section> | undefined
  #snapshotted = 0
  #hydrating: Promise<void> = Promise.resolve()
  #index = new Table<Location>()
  readonly #cache: ValueCache
  #blocks = new Table<Block>()
  readonly #blockCache: ValueCache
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
    this.#cache = new ValueCache(cacheBytes - Math.floor(cacheBytes / 4))
    this.#blockCache = new ValueCache(Math.floor(cacheBytes / 4))
  }

  static async open(store: Store, newMachineId: () => string, options: Options = {}): Promise<History> {
    let history: History
    try { history = new History(store, options.capacity ?? 256, options.cacheBytes ?? 8 * 1024 * 1024, options.log ?? Logger.silent()) }
    catch (error) { await store.close().catch(() => {}); throw error }
    const started = history.#log.time()
    try {await history.#open(newMachineId, options.bundle, options.bundleLimits ?? bundleLimits, options.snapshot === true)}
    catch (error) {history.#log.emit('error', 'history.open', {...logError(error), outcome: 'failed', durationMs: history.#log.elapsed(started)}); throw error}
    history.#log = history.#log.with({machineId: history.machineId})
    history.#log.emit('info', 'history.open', {outcome: 'completed', durationMs: history.#log.elapsed(started),
      revision: history.revision, generation: history.generation, values: history.#index.size,
      ...(history.#first > history.#generation ? {snapshot: history.#first} : {})})
    return history
  }

  // What History's own snapshot section holds and how it is encoded.
  static readonly fold = address({history: 1})

  static async erase(store: ResetStore, expected: Readonly<{machineId: string; generation: number; revision?: number}>, cleanup: () => void | Promise<void>, replacement?: readonly StoreRecord[]): Promise<void> {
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
      const commit: Commit = {version: 1, machineId: first.machineId, sequence: last.sequence + 1,
        previous: null, events: [], values: []}
      const origin = encode(createRecord(commit, {}, () => false))
      if (replacement) {
        if (!replacement.length || replacement[0]!.sequence !== commit.sequence || replacement[0]!.record !== origin)
          throw new Error('Replacement does not match the original History boundary')
        // Reuse the ordinary record-admission validator. This private instance
        // never performs IO or publishes through the restricted erasure store.
        const checked = new History(store as unknown as Store, 1, 8 * 1024 * 1024, Logger.silent())
        for (const item of replacement) {
          const parsed = readIndexedRecord(item.record)
          if (parsed.record.commit.sequence !== item.sequence) throw new Error('Invalid replacement sequence')
          checked.#restore(parsed)
        }
      }
      await cleanup()
      await store.reset(commit.sequence, origin, replacement?.slice(1))
    } finally {await store.close()}
  }

  async #open(newMachineId: () => string, bundle: Uint8Array | undefined, allowance: BundleLimits, snapshot: boolean): Promise<void> {
    const store = this.#store
    try {
      if (!Number.isSafeInteger(this.#capacity) || this.#capacity < 1) throw new Error('Invalid history admission capacity')
      if (bundle) {
        // Decode while the supplied bytes and allowance still belong to this
        // opening boundary, before the first asynchronous storage observation.
        const imported = importBundle(bundle, allowance)
        for await (const _entry of store.entries()) throw new Error('History restoration requires empty storage')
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
          if (address(commit) !== ref) throw new Error('Invalid history commit address')
          const record = retainedRecord(commit, commit.values.map(value => value.$ref), imported.memory, ref => this.#blocks.has(ref))
          const text = encode(record)
          this.#restore(readIndexedRecord(text))
          records.push(text)
        }
        await store.initialize(records.map((record, index) => ({ sequence: this.#commits[index]!.sequence, record })))
      } else {
        const after = snapshot ? await this.#resume() : -1
        for await (const entry of store.entries(after)) this.#restore(readJournalEntry(entry))
      }
      if (this.#hash === null) {
        const machineId = newMachineId()
        if (!/^[a-zA-Z0-9-]{1,128}$/.test(machineId)) throw new Error('Invalid machine identity')
        await this.#append({ version: 1, machineId, sequence: 0, previous: null, events: [], values: [] }, {})
      }
    } catch (error) {
      await store.close().catch(() => {})
      throw error
    }
  }

  get machineId(): string { return this.#machineId }
  get generation(): number { return this.#generation }
  get revision(): number { return this.#first + this.#commits.length }
  get commits(): readonly Commit[] {
    if (this.#first > this.#generation) throw new Error('Commits before the snapshot are not resident; hydrate History first')
    return this.#commits.slice()
  }
  // A resident commit. An owner folding from an earlier revision hydrates first.
  at(sequence: number): Commit {
    if (!Number.isSafeInteger(sequence) || sequence < this.generation || sequence >= this.revision) throw new Error('Invalid commit sequence')
    if (sequence < this.#first) throw new Error('Commit is not resident; hydrate History or read it')
    return this.#commits[sequence - this.#first]!
  }
  get roots(): readonly string[] { return [...this.#roots.keys()] }
  // The address of the commit that ends `revision`. Commits chain by address,
  // so it identifies this generation's whole History through that revision.
  head(revision = this.revision): string {
    if (!Number.isSafeInteger(revision) || revision <= this.generation || revision > this.revision) throw new Error('Invalid history revision')
    return this.#hashAt(revision - 1)
  }
  // The revision of the snapshot History opened from or last saved.
  get snapshotted(): number { return this.#snapshotted }
  get available(): boolean { return !this.#closed && !this.#failed && !this.#resetting }
  get pending(): number { return this.#pending }
  get capacity(): number { return this.#capacity }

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
  retain(value: Json, content: readonly Json[] = []): Promise<string> {
    const snapshot = immutable(value), root = address(snapshot), values = content.map(value => immutable(value))
    return this.transaction(async transaction => {
      if (!this.#roots.has(root)) await transaction.commit(this.revision,
        [{type: 'content.added', root: reference(root)}], [...values, snapshot])
      return root
    })
  }

  async #admit(bytes: Uint8Array): Promise<string> {
    this.#available()
    const { memory, root } = importBundle(bytes)
    if (!this.#roots.has(root)) {
      const refs = [...memory.closure(root)].filter(ref => !this.has(ref)).sort()
      const commit = immutable<Commit>({version: 1, machineId: this.machineId, sequence: this.revision,
        previous: reference(this.#hash!), events: [{type: 'content.added', root: reference(root)}], values: refs.map(reference)})
      // The imported closure has already passed exact logical hashing and
      // closure validation; the only new reference is our accepted predecessor.
      await this.#persist(retainedRecord(commit, refs, memory, ref => this.#blocks.has(ref)))
    }
    return root
  }

  // The host must stop execution and join resource cleanup before replacing history.
  // Capture selected physical pages without expanding accepted programs into a
  // second JSON snapshot. The replacement remains private until Store publishes
  // its complete origin and retained State together under writer exclusion.
  async replacement(events: readonly Json[], values: readonly Json[], roots: readonly string[]): Promise<readonly StoreRecord[]> {
    this.#readable()
    const index = this.#index, held = immutable({events, values, roots})
    const prepared = prepareValues(held.values, ref => index.has(ref))
    const selected = new Set<string>()
    const existing = prepared.refs.filter(ref => index.has(ref))
    const snapshot = await this.#snapshot([...held.roots, ...prepared.edges.flat().filter(ref => index.has(ref)), ...existing])
    const descriptors = snapshot.values, blocks = snapshot.blocks, pages = new Set(Object.keys(blocks))
    for (const ref of Object.keys(descriptors)) {
      if (index.get(ref)!.commit !== undefined) throw new Error('A generation replacement cannot retain discarded History')
      selected.add(ref)
    }
    const added = Object.fromEntries(prepared.refs.flatMap((ref, i) => selected.has(ref) ? [] : [[ref, prepared.values[i]!]]))
    const origin: Commit = immutable({version: 1, machineId: this.machineId, sequence: this.revision, previous: null, events: [], values: []})
    const originRecord = encode(createRecord(origin, {}, () => false))
    if (!held.events.length) {
      if (held.values.length || held.roots.length) throw new Error('Retained content requires replacement events')
      return [{sequence: origin.sequence, record: originRecord}]
    }
    const commit: Commit = immutable({version: 1, machineId: this.machineId, sequence: origin.sequence + 1, previous: reference(address(origin)),
      events: held.events, values: [...new Set([...selected, ...prepared.refs])].sort().map(reference)})
    prepareValues([commit], ref => ref === address(origin) || selected.has(ref) || prepared.refs.includes(ref))
    const fresh = createRecord(commit, added, ref => pages.has(ref))
    if (index !== this.#index) throw new Error('Machine generation changed during replacement capture')
    return [{sequence: origin.sequence, record: originRecord},
      {sequence: commit.sequence, record: encode(packedRecord(commit, {...descriptors, ...fresh.values}, {...blocks, ...fresh.blocks}))}]
  }

  reset(generation: number): Promise<void> {
    return this.transaction(() => this.#reset(generation))
  }

  async #reset(generation: number): Promise<void> {
    this.#available()
    if (generation !== this.generation) throw new Error('Machine generation changed')
    const commit = immutable<Commit>({ version: 1, machineId: this.machineId, sequence: this.revision,
      previous: null, events: [], values: [] })
    this.#resetting = true
    try {
      await Promise.allSettled(this.#reads.values())
      const record = createRecord(commit, {}, () => false)
      await this.#store.reset(commit.sequence, encode(record))
      this.#commits = []
      this.#hash = null
      this.#roots.clear()
      this.#index = new Table()
      this.#cache.clear()
      this.#blocks = new Table()
      this.#blockCache.clear()
      this.#publish(record, pageIndex(record.blocks))
    } catch (error) { this.#failed = true; throw error }
    finally { this.#resetting = false }
  }

  // A committed value's canonical UTF-8 size, from the index without reading it.
  size(ref: string, before = this.revision): number {
    const location = this.#index.get(ref)
    if (location === undefined || location.sequence >= before) throw new Error(`Unknown value: ${ref}`)
    return location.bytes
  }
  has(ref: string, before = this.revision): boolean {
    const location = this.#index.get(ref)
    return location !== undefined && location.sequence < before
  }
  get cache() { return Object.freeze({ bytes: this.#cache.bytes + this.#blockCache.bytes, values: this.#cache.size + this.#blockCache.size }) }

  async value(ref: string): Promise<Json> {
    const location = this.#index.get(ref)
    if (!location) throw new Error(`Unknown value: ${ref}`)
    this.#readable()
    if (location.commit) return location.commit as Json
    if (location.commit === null) return (await this.read([location.sequence]))[0] as Json
    const cached = this.#cache.get(ref)
    if (cached !== undefined) {
      this.#log.emit('trace', 'history.read', {cached: true, cacheBytes: this.#cache.bytes})
      return cached
    }
    const pending = this.#reads.get(ref)
    if (pending) return pending
    const pendingBytes = [...this.#reads.keys()].reduce((bytes, ref) => bytes + this.#index.get(ref)!.bytes, 0)
    if (this.#reads.size >= this.#capacity || pendingBytes + location.bytes > documentLimits.bytes) throw new Error('History read capacity exceeded')
    const index = this.#index
    const reading = this.#load(ref, location, index).finally(() => { this.#reads.delete(ref) })
    this.#reads.set(ref, reading)
    return reading
  }

  async #load(ref: string, location: Location, index: Table<Location>): Promise<Json> {
    const started = this.#log.time()
    try {
      if (!location.root) throw new Error('Committed value is missing')
      // The index already holds this value's page closure. Read its uncached
      // pages in a few concurrent batches, then decode without further trips.
      const blocks = new Map<string, Json>(), missing: string[] = []
      for (const block of closure(location.root.$ref, ref => {
        const item = this.#blocks.get(ref)
        if (!item) throw new Error('Committed content block is missing')
        return item.blocks
      })) {
        const cached = this.#blockCache.get(block)
        if (cached === undefined) missing.push(block)
        else blocks.set(block, cached)
      }
      let next = 0
      await Promise.all(Array.from({length: Math.min(4, Math.ceil(missing.length / readBatchLimit))}, async () => {
        while (next < missing.length) {
          const batch = missing.slice(next, next += readBatchLimit)
          for (const [ref, block] of await this.#readBlocks(batch, index)) blocks.set(ref, block)
        }
      }))
      const value = readDocumentSync(location.root, block => {
        const read = blocks.get(block)
        if (read === undefined) throw new Error('Committed content block is missing')
        return read
      })
      const prepared = new EncodedValue(value)
      if (prepared.ref !== ref || prepared.bytes !== location.bytes) throw new Error('Invalid immutable value')
      if (index !== this.#index) throw new Error('Machine generation changed during value read')
      this.#cache.put(prepared)
      this.#log.emit('debug', 'history.read', {outcome: 'completed', cached: false, durationMs: this.#log.elapsed(started), bytes: location.bytes})
      return prepared.value
    } catch (error) {
      this.#log.emit('error', 'history.read', {...logError(error), outcome: 'failed', durationMs: this.#log.elapsed(started)})
      if (index === this.#index) this.#failed = true; throw error
    }
  }

  async #readBlocks(blocks: readonly string[], index: Table<Location>): Promise<Map<string, Json>> {
    if (index !== this.#index) throw new Error('Machine generation changed during value read')
    try {
      const locations = blocks.map(ref => {
        const item = this.#blocks.get(ref)
        if (!item) throw new Error('Committed content block is missing')
        return {ref, sequence: item.sequence}
      })
      const encoded = await this.#store.get(locations), result = new Map<string, Json>()
      if (index !== this.#index) throw new Error('Machine generation changed during value read')
      if (encoded.length !== blocks.length) throw new Error('Invalid content read reply')
      for (const [offset, ref] of blocks.entries()) {
        const text = encoded[offset]
        if (text === undefined) throw new Error('Committed content block is missing')
        const prepared = EncodedValue.parse(text)
        if (prepared.ref !== ref) throw new Error('Invalid immutable content block')
        this.#blockCache.put(prepared); result.set(ref, prepared.value)
      }
      return result
    } catch (error) {if (index === this.#index) this.#failed = true; throw error}
  }

  async export(root?: string, allowance: BundleLimits = bundleLimits): Promise<Uint8Array> {
    return collectBundle(await Array.fromAsync(this.exportStream(root, allowance)))
  }
  exportStream(root?: string, allowance: BundleLimits = bundleLimits): AsyncIterableIterator<Uint8Array> {
    this.#available()
    try {return this.#exportStream(root, allowance)}
    catch (error) {
      if (!(error instanceof NotResident)) throw error
      // The closure reaches commits still in storage: read them, then export.
      const history = this
      return (async function* () {
        await history.hydrate()
        yield* history.#exportStream(root, allowance)
      })()
    }
  }

  #exportStream(root: string | undefined, allowance: BundleLimits): AsyncIterableIterator<Uint8Array> {
    const selected = root ?? this.#hash!, index = this.#index, encoder = new BundleEncoder(selected, allowance)
    const refs = [...closure(selected, ref => {
      const item = index.get(ref)
      if (!item) throw new Error(`Unknown value: ${ref}`)
      return this.#edges(item)
    }, allowance.values)]
    const blockLinks = (ref: string) => this.#blocks.get(ref)!.blocks
    const measure = new BundleEncoder(selected, allowance)
    measure.start()
    for (const ref of refs) {
      const item = index.get(ref)!
      if (item.commit) measure.write(item.commit)
      else {
        const stored = {root: item.root!, bytes: item.bytes}
        measure.measureEntry(ref, stored, new Map(measure.selectBlocks(stored, blockLinks).map(ref => [ref, this.#blocks.get(ref)!.bytes])))
      }
    }
    measure.end()
    const read = (refs: readonly string[]) => this.#readBlocks(refs, index)
    const current = () => index === this.#index
    return (async function* () {
      yield encoder.start()
      for (const ref of refs) {
        if (!current()) throw new Error('Machine generation changed during export')
        const item = index.get(ref)!
        if (item.commit) yield encoder.write(item.commit)
        else {
          const stored = {root: item.root!, bytes: item.bytes}, blocks: Json[] = []
          const selected = encoder.selectBlocks(stored, blockLinks)
          for (let offset = 0; offset < selected.length; offset += readBatchLimit)
            blocks.push(...(await read(selected.slice(offset, offset + readBatchLimit))).values())
          if (!current()) throw new Error('Machine generation changed during export')
          yield encoder.writeEntry(ref, stored, blocks)
        }
      }
      if (!current()) throw new Error('Machine generation changed during export')
      yield encoder.end()
    })()
  }

  async load(root: string, allowance: BundleLimits = bundleLimits): Promise<Memory> {
    this.#available()
    const snapshot = await this.#snapshot([root], allowance), memory = new Memory()
    memory.admitPacked(new Map(Object.entries(snapshot.values)), new Map(Object.entries(snapshot.blocks)))
    return memory
  }

  async #snapshot(roots: readonly string[], allowance: BundleLimits = bundleLimits): Promise<{values: Record<string, StoredValue>; blocks: Record<string, Json>}> {
    try {return await this.#capture(roots, allowance)}
    catch (error) {
      if (!(error instanceof NotResident)) throw error
      await this.hydrate()
      return this.#capture(roots, allowance)
    }
  }

  async #capture(roots: readonly string[], allowance: BundleLimits) {
    const index = this.#index, selected = new Set<string>()
    const values: Record<string, StoredValue> = Object.create(null), blocks: Record<string, Json> = Object.create(null)
    for (const root of roots) if (!selected.has(root)) for (const ref of closure(root, ref => {
      if (selected.has(ref)) return []
      const location = index.get(ref)
      if (!location) throw new Error('Unknown retained content: ' + ref)
      return this.#edges(location)
    }, allowance.values)) {
      selected.add(ref)
      if (selected.size > allowance.values) throw new Error('Closure value limit exceeded')
    }
    const pages = new Set<string>()
    const links = (ref: string) => blocks[ref] === undefined ? this.#blocks.get(ref)!.blocks : documentLinks(blocks[ref]!).blocks
    for (const ref of selected) {
      const location = index.get(ref)!
      const stored = values[ref] = location.commit ? packDocument(new EncodedValue(location.commit), (ref, block) => {blocks[ref] = block})
        : {root: location.root!, bytes: location.bytes}
      for (const page of closure(stored.root.$ref, ref => pages.has(ref) ? [] : links(ref))) pages.add(page)
    }
    const refs = [...pages].filter(ref => blocks[ref] === undefined)
    for (let offset = 0; offset < refs.length; offset += readBatchLimit)
      for (const [ref, block] of await this.#readBlocks(refs.slice(offset, offset + readBatchLimit), index)) blocks[ref] = block
    if (roots.length) {
      const measure = new BundleEncoder(roots[0]!, allowance)
      measure.start()
      for (const [ref, stored] of Object.entries(values)) measure.measureEntry(ref, stored,
        new Map(measure.selectBlocks(stored, links).map(ref => [ref, this.#blocks.get(ref)?.bytes ?? utf8Length(encode(blocks[ref]!))])))
      measure.end()
    }
    if (index !== this.#index) throw new Error('Machine generation changed during content capture')
    return {values, blocks}
  }

  // An owner's section of the snapshot History opened from, handed over once.
  takeSection(name: string): Section | undefined {
    const section = this.#sections?.get(name)
    if (section) this.#sections = new Map([...this.#sections!].filter(([key]) => key !== name))
    return section
  }

  // The caller's owners (State, Installations, Control) have folded every
  // commit, so commits leave memory, and later readers
  // read or hydrate them like commits before a snapshot. A large in-memory
  // table is merged into sorted runs, as if History had opened from a
  // snapshot at this revision.
  evict(): void {
    const revision = this.revision
    if (revision > this.generation && this.#index.overlay + this.#blocks.overlay > 4096) {
      this.#loadIndex(this.#section(revision).bytes, revision, this.#hash!)
      return
    }
    for (let sequence = this.#first; sequence < revision; sequence++) {
      const hash = this.#hashAt(sequence), location = this.#index.get(hash)!
      this.#index.set(hash, {sequence: location.sequence, bytes: location.bytes, commit: null})
    }
    this.#first = revision
    this.#commits = []
  }

  // Commits from a sequence on become resident, read from storage once and
  // matched against the hashes History already indexed.
  hydrate(from = this.generation): Promise<void> {
    const hydrating = this.#hydrating.then(() => this.#hydrate(from))
    this.#hydrating = hydrating.catch(() => {})
    return hydrating
  }

  async #hydrate(from: number): Promise<void> {
    this.#readable()
    if (!Number.isSafeInteger(from) || from < this.generation || from > this.revision) throw new Error('Invalid commit sequence')
    if (from >= this.#first) return
    const first = this.#first, loaded = await this.#stored(from, first)
    if (first !== this.#first) throw new Error('Machine generation changed while hydrating History')
    for (const [offset, commit] of loaded.entries()) {
      const hash = this.#hashAt(from + offset)
      this.#index.set(hash, {...this.#index.get(hash)!, commit})
    }
    this.#commits = [...loaded, ...this.#commits]
    this.#first = from
    this.#log.emit('info', 'history.hydrate', {from, commits: loaded.length})
  }

  // The commits at ascending sequences: resident ones from memory, earlier
  // ones from storage, each consecutive run in one read.
  async read(sequences: readonly number[]): Promise<readonly Commit[]> {
    this.#readable()
    for (const [index, sequence] of sequences.entries())
      if (!Number.isSafeInteger(sequence) || sequence < this.generation || sequence >= this.revision || index > 0 && sequence <= sequences[index - 1]!)
        throw new Error('Invalid commit sequence')
    const commits: Commit[] = []
    for (let index = 0; index < sequences.length;) {
      const sequence = sequences[index]!
      if (sequence >= this.#first) {commits.push(this.#commits[sequence - this.#first]!); index++; continue}
      let end = index + 1
      while (end < sequences.length && sequences[end] === sequences[end - 1]! + 1 && sequences[end]! < this.#first) end++
      commits.push(...await this.#stored(sequence, sequences[end - 1]! + 1))
      index = end
    }
    return commits
  }

  async #stored(from: number, to: number): Promise<Commit[]> {
    const generation = this.#generation, commits: Commit[] = []
    for await (const entry of this.#store.entries(from - 1, to - from)) {
      const {commit, hash} = readJournalEntry(entry).record, sequence = from + commits.length
      if (generation !== this.#generation || commit.sequence !== sequence || hash !== this.#hashAt(sequence)
        || new EncodedValue(commit).ref !== hash) throw new Error('Stored commit differs from its indexed hash')
      commits.push(commit)
    }
    if (commits.length !== to - from) throw new Error('Committed history is missing from storage')
    return commits
  }

  // Save a snapshot of owners' sections. History adds its own index as of the
  // earliest owner revision, so every owner's suffix is resident on opening.
  async saveSnapshot(sections: ReadonlyMap<string, Section>): Promise<boolean> {
    this.#available()
    const revision = Math.min(this.revision, ...[...sections.values()].map(section => section.revision))
    if (revision <= this.generation || sections.has('history')) return false
    const own = this.#section(revision), head = this.#hashAt(revision - 1), generation = this.generation
    const bytes = encodeSnapshot(new Map([['history', own], ...sections]))
    await this.#store.saveSnapshot({revision, head, bytes})
    if (generation === this.generation) this.#snapshotted = revision
    this.#log.emit('info', 'history.snapshot', {revision, bytes: bytes.byteLength})
    return true
  }

  #hashAt(sequence: number): string {
    const offset = sequence - this.#generation, base = this.#snapshotHashes
    if (base && offset < base.count) return 'sha256:' + base.bytes.toString('hex', base.offset + offset * 32, base.offset + offset * 32 + 32)
    return this.#hashes[offset - (base?.count ?? 0)]!
  }

  // History's section: values (commits flagged) and pages as sorted runs of
  // fixed-width records, page links as positions in those runs, commit hashes
  // by sequence, and content roots, as of `revision`.
  #section(revision: number): Section {
    const writer = new SectionWriter(), generation = this.generation
    writer.uint(generation); writer.uint(revision); writer.text(this.machineId)
    const values = [...this.#index].filter(([, location]) => location.sequence < revision).sort(byRef)
    const valueIndex = new Map(values.map(([ref], index) => [ref, index]))
    writer.uint(values.length)
    for (const [ref, location] of values) {
      writer.ref(ref)
      writer.uint(location.commit === undefined ? location.sequence : (location.sequence | 0x80000000) >>> 0)
      writer.uint(location.bytes)
      if (location.commit === undefined) writer.ref(location.root!.$ref)
      else writer.zero(32)
    }
    const blocks = [...this.#blocks].filter(([, block]) => block.sequence < revision).sort(byRef)
    const blockIndex = new Map(blocks.map(([ref], index) => [ref, index]))
    writer.uint(blocks.length)
    let links = 0
    for (const [ref, block] of blocks) {
      writer.ref(ref); writer.uint(block.sequence); writer.uint(block.bytes)
      writer.uint(links); writer.uint(block.blocks.length); writer.uint(block.values.length)
      links += block.blocks.length + block.values.length
    }
    writer.uint(links)
    for (const [, block] of blocks) {
      for (const link of block.blocks) writer.uint(blockIndex.get(link)!)
      for (const link of block.values) writer.uint(valueIndex.get(link)!)
    }
    for (let sequence = generation; sequence < revision; sequence++) writer.ref(this.#hashAt(sequence))
    const roots = [...this.#roots].filter(([, sequence]) => sequence < revision)
    writer.uint(roots.length)
    for (const [root, sequence] of roots) {writer.ref(root); writer.uint(sequence)}
    return {revision, fold: History.fold, bytes: writer.finish()}
  }

  // The index as of the snapshot revision, read in place; its suffix is
  // restored as usual.
  async #resume(): Promise<number> {
    const stored = await this.#store.loadSnapshot()
    if (!stored) return -1
    try {
      const sections = decodeSnapshot(stored.bytes), own = sections.get('history')
      if (!own || own.fold !== History.fold || own.revision !== stored.revision) throw new Error('History snapshot section does not apply')
      // The runs stay resident: copy them out of the snapshot the other owners
      // decode and release.
      this.#loadIndex(own.bytes.slice(), stored.revision, stored.head)
      this.#snapshotted = stored.revision
      this.#sections = new Map([...sections].filter(([name]) => name !== 'history'))
      return stored.revision - 1
    } catch (error) {
      this.#log.emit('warn', 'history.snapshot-discarded', logError(error))
      this.#hashes = []; this.#snapshotHashes = undefined; this.#index = new Table(); this.#blocks = new Table(); this.#roots.clear()
      this.#hash = null; this.#generation = this.#first = this.#snapshotted = 0; this.#machineId = ''
      return -1
    }
  }

  // Replace the index with History's section as of `revision`, whose last
  // commit is `head`; commits before it are no longer resident.
  #loadIndex(section: Uint8Array, expected: number, head: string): void {
    const reader = new SectionReader(section), generation = reader.uint(), revision = reader.uint(), machineId = reader.text()
    if (revision !== expected || generation >= revision || !/^[a-zA-Z0-9-]{1,128}$/.test(machineId)) throw new Error('Invalid History snapshot')
    const values = reader.run(72), blocks = reader.run(52), linkCount = reader.uint(), linkOffset = reader.skip(linkCount * 4)
    const hashOffset = reader.skip((revision - generation) * 32), bytes = reader.bytes
    const roots = new Map<string, number>()
    for (let count = reader.uint(); count > 0; count--) {
      const root = reader.ref(), sequence = reader.uint()
      if (sequence < generation || sequence >= revision) throw new Error('Invalid History snapshot')
      roots.set(root, sequence)
    }
    if (!reader.done) throw new Error('Invalid History snapshot')
    // Bounds are checked once here, so a read never meets a foreign position.
    for (let index = 0; index < blocks.count; index++) {
      const start = blocks.uint(index, 2), pages = blocks.uint(index, 3), linked = blocks.uint(index, 4)
      if (blocks.uint(index, 0) < generation || blocks.uint(index, 0) >= revision || start + pages + linked > linkCount) throw new Error('Invalid History snapshot')
      for (let link = start; link < start + pages + linked; link++)
        if (bytes.readUInt32LE(linkOffset + link * 4) >= (link < start + pages ? blocks.count : values.count)) throw new Error('Invalid History snapshot')
    }
    for (let index = 0; index < values.count; index++)
      if ((values.uint(index, 0) & 0x7fffffff) < generation || (values.uint(index, 0) & 0x7fffffff) >= revision) throw new Error('Invalid History snapshot')
    const hashes = {bytes, offset: hashOffset, count: revision - generation}
    if ('sha256:' + bytes.toString('hex', hashOffset + (revision - generation - 1) * 32, hashOffset + (revision - generation) * 32) !== head)
      throw new Error('Invalid History snapshot')
    const link = (position: number) => bytes.readUInt32LE(linkOffset + position * 4)
    this.#index = new Table<Location>(values, index => {
      const sequence = values.uint(index, 0), size = values.uint(index, 1)
      if (sequence & 0x80000000) return {sequence: sequence & 0x7fffffff, bytes: size, commit: null}
      const root = values.offset(index) + 40
      return {sequence, bytes: size, root: Object.freeze({$ref: 'sha256:' + bytes.toString('hex', root, root + 32)})}
    })
    this.#blocks = new Table<Block>(blocks, index => {
      const start = blocks.uint(index, 2), pages = blocks.uint(index, 3), linked = blocks.uint(index, 4)
      return {sequence: blocks.uint(index, 0), bytes: blocks.uint(index, 1),
        blocks: Array.from({length: pages}, (_, offset) => blocks.ref(link(start + offset))),
        values: Array.from({length: linked}, (_, offset) => values.ref(link(start + pages + offset)))}
    })
    this.#snapshotHashes = hashes
    this.#hashes = []
    this.#roots.clear()
    for (const [root, sequence] of roots) this.#roots.set(root, sequence)
    this.#generation = generation; this.#first = revision; this.#machineId = machineId; this.#hash = head
    this.#commits = []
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
    const commit = prepared.values.at(-1)!.value as Commit
    const record = createRecord(commit, Object.fromEntries(keys.map((key, index) => [key, prepared.values[index]!])), ref => this.#blocks.has(ref))
    this.#log.emit('debug', 'history.encode', {durationMs: this.#log.elapsed(started), values: keys.length,
      count: Object.keys(record.blocks).length, bytes: prepared.values.reduce((total, value) => total + value.bytes, 0)})
    await this.#persist(record)
    this.#sections = undefined
    for (let index = 0; index < keys.length; index++) this.#cache.put(prepared.values[index]!)
    return commit
  }

  async #persist(record: StoredRecord): Promise<void> {
    const {commit} = record, started = this.#log.time(), encoded = encode(record), writing = this.#log.time()
    try { await this.#store.append(commit.sequence, encoded) }
    catch (error) {
      this.#log.emit('error', 'history.append', {...logError(error), outcome: 'unknown', revision: commit.sequence,
        durationMs: this.#log.elapsed(started)})
      this.#failed = true; throw error
    }
    this.#publish(record, pageIndex(record.blocks))
    this.#log.emit('debug', 'history.write', {durationMs: this.#log.elapsed(writing), bytes: utf8Length(encoded),
      count: Object.keys(record.blocks).length, revision: commit.sequence})
    this.#log.emit('debug', 'history.append', {outcome: 'completed', revision: commit.sequence,
      durationMs: this.#log.elapsed(started), values: commit.values.length, events: commit.events.length,
      bytes: utf8Length(encoded)})
  }

  #restore({record: parsed, blocks: indexed}: JournalEntry): void {
    const {commit, hash, values} = parsed
    const encoded = isObject(commit) ? new EncodedValue(commit) : undefined
    if (!commit || !encoded || !hasKeys(commit, ['events', 'machineId', 'previous', 'sequence', 'values', 'version'])
      || commit.version !== 1 || !Number.isSafeInteger(commit.sequence) || commit.sequence < 0
      || this.#hash !== null && commit.sequence !== this.revision
      || (commit.previous === null ? this.#hash !== null : !isReference(commit.previous) || commit.previous.$ref !== this.#hash)
      || typeof commit.machineId !== 'string' || !/^[a-zA-Z0-9-]{1,128}$/.test(commit.machineId)
      || this.#hash !== null && commit.machineId !== this.machineId
      || !Array.isArray(commit.events) || !Array.isArray(commit.values) || commit.values.some(ref => !isReference(ref))
      || encode(commit.values) !== encode(Object.keys(values).sort().map(reference))
      || encoded.ref !== hash) throw new Error('Corrupt or unsupported history commit')
    if (this.#hash === null && (commit.events.length !== 0 || commit.values.length !== 0)) throw new Error('Invalid machine origin')
    if (this.#hash !== null && commit.events.length === 0) throw new Error('Empty execution commit')
    const available = (ref: string) => this.has(ref) || Object.hasOwn(values, ref)
    prepareValues([encoded], available)
    for (const [ref, value] of Object.entries(values)) {
      if (this.#index.has(ref)
        || !this.#blocks.has(value.root.$ref) && !indexed.has(value.root.$ref)) throw new Error('Invalid immutable value')
    }
    for (const [ref, links] of indexed) {
      if (this.#blocks.has(ref)) throw new Error('History repeats a content block')
      if (links.values.some(ref => !available(ref)) || links.blocks.some(ref => !this.#blocks.has(ref) && !indexed.has(ref))) throw new Error('Invalid immutable content closure')
    }
    for (const event of commit.events) contentRoot(event)
    this.#publish(parsed, indexed, encoded.bytes)
  }

  // Restoration passes the commit size it already derived with its address.
  #publish(record: Omit<StoredRecord, 'blocks'>, indexed: ReadonlyMap<string, PageLinks>, commitBytes = utf8Length(encode(record.commit))): void {
    const {commit, hash, values} = record
    if (this.#hash === null) {
      this.#generation = this.#first = this.#snapshotted = commit.sequence
      this.#machineId = commit.machineId
      this.#hashes = []
      this.#snapshotHashes = undefined
    }
    for (const [ref, value] of Object.entries(values)) this.#index.set(ref,
      {sequence: commit.sequence, root: value.root, bytes: value.bytes})
    for (const [ref, links] of indexed) this.#blocks.set(ref, {...links, sequence: commit.sequence})
    this.#index.set(hash, {sequence: commit.sequence, bytes: commitBytes, commit})
    this.#commits.push(commit)
    this.#hashes.push(hash)
    this.#hash = hash
    for (const event of commit.events) {
      const root = contentRoot(event)
      if (root !== undefined && !this.#roots.has(root)) this.#roots.set(root, commit.sequence)
    }
  }

  #edges(location: Location): readonly string[] {
    if (location.commit === null) throw new NotResident('Commit is not resident')
    if (location.commit) return references(location.commit)
    return documentReferences(location.root!.$ref, ref => {
      const item = this.#blocks.get(ref)
      if (!item) throw new Error('Committed content block is missing')
      return item
    })
  }
}
