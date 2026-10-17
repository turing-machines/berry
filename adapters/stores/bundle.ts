import {mkdtemp, open, rm, type FileHandle} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {BundleReader, bundleLimits, type BundleLimits} from '../../machine/memory/bundle.ts'
import {validateReadBatch, type Store, type Commit, type ContentLocation, type Snapshot} from '../../machine/history/store.ts'
import {address, encode, EncodedValue, type Json} from '../../machine/memory/value.ts'
import {isReference} from '../../machine/memory/memory.ts'
import {readDocument, documentLinks, type StoredValue} from '../../machine/memory/document.ts'
import {closure} from '../../machine/memory/closure.ts'
import {journalEntry, pageLinks, packedRecord} from '../../machine/history/record.ts'
import {ValueCache} from '../../machine/memory/cache.ts'

// A read-only History source over a validated ordinary bundle. The spool is
// private until the whole closure is verified; memory holds offsets, not payloads.
export class BundleStore implements Store {
  readonly #directory: string
  readonly #file: FileHandle
  readonly #signal: AbortSignal | undefined
  readonly #index = new Map<string, {offset: number; length: number; sequence?: number}>()
  readonly #values = new Map<string, StoredValue>()
  readonly #links = new Map<string, readonly string[]>()
  readonly #cache = new ValueCache(1024 * 1024)
  readonly #chain: {ref: string; commit: Commit}[] = []
  #closed = false

  private constructor(directory: string, file: FileHandle, signal?: AbortSignal) {
    this.#directory = directory; this.#file = file; this.#signal = signal
  }

  static async open(chunks: AsyncIterable<Uint8Array>, limits: BundleLimits = bundleLimits, signal?: AbortSignal): Promise<BundleStore> {
    signal?.throwIfAborted()
    const reader = new BundleReader(limits)
    const directory = await mkdtemp(join(tmpdir(), 'berry-bundle-'))
    let store: BundleStore | undefined
    try {
      store = new BundleStore(directory, await open(join(directory, 'values'), 'wx+', 0o600), signal)
      let offset = 0
      for await (const chunk of chunks) for (const entry of reader.write(chunk)) {
        signal?.throwIfAborted()
        store.#values.set(entry.ref, entry.stored)
        for (const {ref, value, bytes} of entry.blocks) {
          await store.#file.writeFile(bytes)
          store.#index.set(ref, {offset, length: bytes.length})
          store.#links.set(ref, documentLinks(value).blocks)
          offset += bytes.length
        }
      }
      let ref: string | null = reader.finish()
      // Disk-backed admission checks one expanded value at a time. No mutable
      // History or execution owner sees an unverified logical address.
      for (const value of store.#values.keys()) await store.#value(value)
      while (ref !== null) {
        signal?.throwIfAborted()
        const commit = await store.#value(ref) as Commit
        if (!commit || typeof commit !== 'object' || !Array.isArray(commit.values)
          || commit.values.some(value => !isReference(value))
          || commit.previous !== null && !isReference(commit.previous)) throw new Error('Bundle root is not a history')
        store.#chain.push({ref, commit})
        ref = commit.previous?.$ref ?? null
      }
      store.#chain.reverse()
      return store
    } catch (error) {
      if (store) await store.close()
      else await rm(directory, {recursive: true, force: true})
      throw error
    }
  }

  async *read(): AsyncIterable<string> {
    for await (const {commit, values, pages} of this.#records()) {
      const blocks: Record<string, Json> = {}
      for (const {ref, text} of pages) blocks[ref] = JSON.parse(text) as Json
      yield encode(packedRecord(commit, values, blocks))
    }
  }

  async *entries(after = -1, limit = Infinity): AsyncIterable<string> {
    for await (const {commit, values, pages} of this.#records()) if (commit.sequence > after && limit-- > 0)
      yield journalEntry(encode({commit, hash: address(commit), values}), pages.map(({ref, text}) =>
        ({ref, links: pageLinks({...documentLinks(JSON.parse(text) as Json), bytes: Buffer.byteLength(text)})})).sort((a, b) => a.ref < b.ref ? -1 : 1))
  }

  // A read-only source keeps no snapshot; opening replays its records.
  async loadSnapshot(): Promise<Snapshot | undefined> {return undefined}
  async saveSnapshot(): Promise<void> {throw new Error('Bundle storage is read-only')}

  async *#records() {
    const emitted = new Set<string>(), committed = new Set<string>()
    for (const {commit} of this.#chain) {
      this.#signal?.throwIfAborted()
      const values: Record<string, StoredValue> = {}, pages: {ref: string; text: string}[] = []
      for (const value of commit.values) {
        if (committed.has(value.$ref)) throw new Error('History repeats a committed value')
        committed.add(value.$ref)
        const stored = this.#values.get(value.$ref)
        if (!stored) throw new Error('Bundle is missing a history value')
        values[value.$ref] = stored
        for (const ref of closure(stored.root.$ref, ref => emitted.has(ref) ? [] : this.#links.get(ref)!)) if (!emitted.has(ref)) {
          pages.push({ref, text: await this.#load(ref)})
          emitted.add(ref)
          this.#index.get(ref)!.sequence = commit.sequence
        }
      }
      yield {commit, values, pages}
    }
  }

  async #value(ref: string): Promise<Json> {
    const stored = this.#values.get(ref)
    if (!stored) throw new Error('Bundle is missing a history value')
    const value = await readDocument(stored.root, {get: async ref => {
      const cached = this.#cache.get(ref)
      if (cached !== undefined) return cached
      const block = EncodedValue.parse(await this.#load(ref))
      if (block.ref !== ref) throw new Error('Corrupt bundle content block')
      this.#cache.put(block)
      return block.value
    }})
    const prepared = new EncodedValue(value)
    if (prepared.ref !== ref || prepared.bytes !== stored.bytes) throw new Error('Invalid immutable value')
    return prepared.value
  }

  async get(locations: readonly ContentLocation[]): Promise<readonly (string | undefined)[]> {
    if (this.#closed) throw new Error('Store is closed')
    validateReadBatch(locations)
    return Promise.all(locations.map(({ref, sequence}) => this.#index.get(ref)?.sequence === sequence ? this.#load(ref) : undefined))
  }

  async #load(ref: string): Promise<string> {
    this.#signal?.throwIfAborted()
    if (this.#closed) throw new Error('Store is closed')
    const item = this.#index.get(ref)
    if (!item) throw new Error('Bundle is missing a history value')
    const bytes = Buffer.alloc(item.length)
    let offset = 0
    while (offset < bytes.length) {
      const read = await this.#file.read(bytes, offset, bytes.length - offset, item.offset + offset)
      if (!read.bytesRead) throw new Error('Truncated bundle spool')
      offset += read.bytesRead
    }
    return bytes.toString('utf8')
  }

  async append(): Promise<never> {throw new Error('Bundle history is read-only')}
  async initialize(): Promise<never> {throw new Error('Bundle history is read-only')}
  async reset(): Promise<never> {throw new Error('Bundle history is read-only')}
  async close(): Promise<void> {
    if (this.#closed) return
    this.#closed = true
    this.#cache.clear()
    try {await this.#file.close()} finally {await rm(this.#directory, {recursive: true, force: true})}
  }
}
