import {mkdtemp, open, rm, type FileHandle} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {BundleReader, bundleLimits, type BundleLimits} from '../../machine/memory/bundle.ts'
import type {Store, Commit} from '../../machine/history/store.ts'
import {encode, type Json} from '../../machine/memory/value.ts'
import {isReference} from '../../machine/memory/memory.ts'

// A read-only History source over a validated ordinary bundle. The spool is
// private until the whole closure is verified; memory holds offsets, not payloads.
export class BundleStore implements Store {
  readonly #directory: string
  readonly #file: FileHandle
  readonly #signal: AbortSignal | undefined
  readonly #index = new Map<string, {offset: number; length: number; sequence?: number}>()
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
      for await (const chunk of chunks) for (const {ref, bytes} of reader.write(chunk)) {
        signal?.throwIfAborted()
        await store.#file.writeFile(bytes)
        store.#index.set(ref, {offset, length: bytes.length})
        offset += bytes.length
      }
      let ref: string | null = reader.finish()
      while (ref !== null) {
        signal?.throwIfAborted()
        const commit = JSON.parse(await store.#load(ref)) as Commit
        if (!commit || typeof commit !== 'object' || !Array.isArray(commit.values)
          || commit.values.some(value => !isReference(value))
          || commit.previous !== null && !isReference(commit.previous)) throw new Error('Bundle root is not a history')
        store.#chain.push({ref, commit})
        ref = commit.previous?.$ref ?? null
      }
      store.#chain.reverse()
      for (const {commit} of store.#chain) for (const value of commit.values) {
        const location = store.#index.get(value.$ref)!
        if (location.sequence !== undefined) throw new Error('History repeats a committed value')
        location.sequence = commit.sequence
      }
      return store
    } catch (error) {
      if (store) await store.close()
      else await rm(directory, {recursive: true, force: true})
      throw error
    }
  }

  async *read(): AsyncIterable<string> {
    for (const {ref, commit} of this.#chain) {
      const values: Record<string, Json> = {}
      for (const value of commit.values) values[value.$ref] = JSON.parse(await this.#load(value.$ref)) as Json
      yield encode({hash: ref, commit, values})
    }
  }

  async get(sequence: number, ref: string): Promise<string | undefined> {
    if (this.#closed) throw new Error('Store is closed')
    return this.#index.get(ref)?.sequence === sequence ? this.#load(ref) : undefined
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
    try {await this.#file.close()} finally {await rm(this.#directory, {recursive: true, force: true})}
  }
}
