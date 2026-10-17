import { hasKeys } from '../../utils/object.ts'
import {validateBase64} from '../../utils/base64.ts'
import { compare } from '../../utils/string.ts'
import { Memory, reference, isReference, type Reference } from '../../machine/memory/memory.ts'
import { exportBundle, importBundle, bundleLimits, type BundleLimits } from '../../machine/memory/bundle.ts'
import type { Json } from '../../machine/memory/value.ts'
import { createHash } from 'node:crypto'
import { fileBytes, fileLimits, readFile, type RetainedFile } from '../../machine/files.ts'

// A directory graph bounds its shape, never its bytes: a file that fits one
// page is that page inline, and a larger one is a retained file of pages, the
// format files.retain writes. Readers stream a file; disk bounds what restores.
export type DirectoryLimits = Readonly<{entries: number; depth: number}>
export const directoryLimits: DirectoryLimits = Object.freeze({ entries: 100_000, depth: 64 })
export const directoryAllowance = Object.freeze({...directoryLimits, bundle: bundleLimits})
export type DirectoryAllowance = DirectoryLimits & Readonly<{bundle: BundleLimits}>
// What a builder supplies: each file's complete bytes as base64.
export type SourceFile = Readonly<{ type: 'file'; blob: string; executable: boolean }>
export type DirectorySource = Readonly<{ type: 'directory'; children: readonly Readonly<{ name: string; value: DirectorySource | SourceFile }>[] }>
// What a reader finds: an inline page by reference, or a retained file.
export type File = Readonly<{ type: 'file'; executable: boolean } & (Readonly<{blob: Reference}> | Readonly<{file: RetainedFile}>)>
export type Directory = Readonly<{ type: 'directory'; children: readonly Readonly<{ name: string; value: Directory | File }>[] }>
type Read = (ref: string) => Json | Promise<Json>

export function directoryName(name: string): void {
  if (typeof name !== 'string' || !name || name === '.' || name === '..' || /[<>"\\/:|?*\x00-\x1f]/.test(name)
    || /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(name)
    || /[. ]$/.test(name) || Buffer.byteLength(name) > 255 || Buffer.from(name).toString('utf8') !== name) throw new Error('Invalid directory entry name')
}

// Count each materialized path, including repeated graph references. Deduplication
// must not turn a small encoded graph into an unbounded filesystem expansion.
export class DirectoryBudget {
  readonly #limits: DirectoryLimits
  #entries = 0
  #files = 0
  constructor(limits: DirectoryLimits = directoryLimits) {
    if (Object.values(limits).some(value => !Number.isSafeInteger(value) || value < 1)) throw new Error('Invalid directory allowance')
    this.#limits = limits
  }
  enter(depth: number): void {
    if (depth > this.#limits.depth || ++this.#entries > this.#limits.entries) throw new Error('Directory entry or depth limit exceeded')
  }
  file(): void { this.#files++ }
  get totals() { return { files: this.#files, directories: this.#entries - this.#files + 1 } }
}

// The node value of one file's bytes, retained page by page through put: a file
// that fits one page is that page inline; a larger one is its retained file.
export async function retainFileNode(put: (value: Json) => Promise<string>, source: AsyncIterable<Uint8Array>,
  name: string, executable: boolean, signal?: AbortSignal): Promise<Json> {
  const chunks: Reference[] = [], hash = createHash('sha256'), page = Buffer.alloc(fileLimits.chunkBytes)
  let bytes = 0, used = 0
  const flush = async () => {chunks.push(reference(await put(page.subarray(0, used).toString('base64')))); used = 0}
  for await (const input of source) {
    signal?.throwIfAborted()
    hash.update(input); bytes += input.length
    for (let offset = 0; offset < input.length;) {
      const size = Math.min(page.length - used, input.length - offset)
      page.set(input.subarray(offset, offset + size), used); used += size; offset += size
      if (used === page.length) await flush()
    }
  }
  if (used || !chunks.length) await flush()
  if (bytes <= fileLimits.chunkBytes) return { type: 'file', blob: chunks[0]!, executable }
  const manifest = readFile({ type: 'file', format: 'chunked', bytes, sha256: 'sha256:' + hash.digest('hex'),
    mediaType: 'application/octet-stream', filename: name, chunks })
  return { type: 'file', file: reference(await put(manifest)), executable }
}

export function buildDirectory(directory: DirectorySource, allowance: DirectoryAllowance = directoryAllowance): Uint8Array {
  const memory = new Memory()
  function put(value: DirectorySource | SourceFile, name: string): string {
    if (value.type === 'directory')
      return memory.put({ type: 'directory', children: value.children.map(child => ({ name: child.name, value: reference(put(child.value, child.name)) })) })
    validateBase64(value.blob, 'directory.file')
    const bytes = Buffer.from(value.blob, 'base64')
    if (bytes.length <= fileLimits.chunkBytes) return memory.put({ type: 'file', blob: reference(memory.put(value.blob)), executable: value.executable })
    const chunks: Reference[] = []
    for (let offset = 0; offset < bytes.length; offset += fileLimits.chunkBytes)
      chunks.push(reference(memory.put(bytes.subarray(offset, offset + fileLimits.chunkBytes).toString('base64'))))
    const manifest = readFile({ type: 'file', format: 'chunked', bytes: bytes.length, sha256: 'sha256:' + createHash('sha256').update(bytes).digest('hex'),
      mediaType: 'application/octet-stream', filename: name, chunks })
    return memory.put({ type: 'file', file: reference(memory.put(manifest)), executable: value.executable })
  }
  const bytes = exportBundle(memory, put(directory, 'directory'), allowance.bundle)
  readDirectory(bytes, allowance)
  return bytes
}

// One reader for every holder of a graph: a bundle in memory or retained
// Content. It reads the graph's shape; file bytes stream on request.
function* walk(root: string, limits: DirectoryLimits): Generator<string, Readonly<{root: string; directory: Directory; files: number; directories: number}>, Json> {
  const budget = new DirectoryBudget(limits)
  function* read(ref: string, depth: number): Generator<string, Directory | File, Json> {
    const value = (yield ref) as Record<string, Json>
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid directory graph')
    if (value.type === 'file' && hasKeys(value, ['blob', 'executable', 'type']) && isReference(value.blob!) && typeof value.executable === 'boolean') {
      budget.file()
      return { type: 'file', blob: value.blob, executable: value.executable }
    }
    if (value.type === 'file' && hasKeys(value, ['file', 'executable', 'type']) && isReference(value.file!) && typeof value.executable === 'boolean') {
      budget.file()
      return { type: 'file', file: readFile(yield value.file.$ref), executable: value.executable }
    }
    if (value.type !== 'directory' || !hasKeys(value, ['children', 'type']) || !Array.isArray(value.children)) throw new Error('Invalid directory graph')
    let previous: string | undefined
    const children: { name: string; value: Directory | File }[] = []
    for (const child of value.children) {
      budget.enter(depth + 1)
      if (!child || typeof child !== 'object' || Array.isArray(child) || !hasKeys(child, ['name', 'value'])
        || typeof child.name !== 'string' || !isReference(child.value!)) throw new Error('Invalid directory entry')
      directoryName(child.name)
      if (previous !== undefined && compare(previous, child.name) >= 0) throw new Error('Directory names must be unique and sorted')
      previous = child.name
      children.push({ name: child.name, value: yield* read(child.value.$ref, depth + 1) })
    }
    return { type: 'directory', children }
  }
  const directory = yield* read(root, 0)
  if (directory.type !== 'directory') throw new Error('Directory root must be a directory')
  return { root, directory, ...budget.totals }
}

export function readDirectoryValues(get: (ref: string) => Json, root: string, limits: DirectoryLimits = directoryLimits) {
  const steps = walk(root, limits)
  let step = steps.next()
  while (!step.done) step = steps.next(get(step.value))
  return step.value
}

export function readDirectory(bytes: Uint8Array, allowance: DirectoryAllowance = directoryAllowance) {
  const {bundle, ...limits} = allowance
  const { memory, root } = importBundle(bytes, bundle)
  return {...readDirectoryValues(ref => memory.get(ref), root, limits), read: (ref: string) => memory.get(ref)}
}

export async function readRetainedDirectory(read: Read, root: string, limits: DirectoryLimits = directoryLimits) {
  const steps = walk(root, limits)
  let step = steps.next()
  while (!step.done) step = steps.next(await read(step.value))
  return step.value
}

// A file's bytes, page by page, from whichever holder the graph came from.
export async function* directoryFile(read: Read, file: File, signal?: AbortSignal): AsyncIterableIterator<Uint8Array> {
  if ('file' in file) { yield* fileBytes({get: async ref => read(ref)}, file.file, 0, file.file.bytes, signal); return }
  signal?.throwIfAborted()
  const blob = await read(file.blob.$ref)
  if (typeof blob !== 'string') throw new Error('Invalid directory file bytes')
  validateBase64(blob, 'directory.file')
  yield Buffer.from(blob, 'base64')
}
