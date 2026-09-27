import { hasKeys } from '../../utils/object.ts'
import { compare } from '../../utils/string.ts'
import { Memory, reference, isReference } from '../../machine/memory/memory.ts'
import { exportBundle, importBundle } from '../../machine/memory/bundle.ts'
import type { Json } from '../../machine/memory/value.ts'

export const directoryLimits = Object.freeze({ entries: 1024, depth: 32, bytes: 16 * 1024 * 1024, fileBytes: 1024 * 1024 })
export const directoryBundleLimits = Object.freeze({ bytes: 24 * 1024 * 1024, values: 2 * directoryLimits.entries + 1 })
export type File = Readonly<{ type: 'file'; blob: string; executable: boolean }>
export type Directory = Readonly<{ type: 'directory'; children: readonly Readonly<{ name: string; value: Directory | File }>[] }>

export function directoryName(name: string): void {
  if (typeof name !== 'string' || !name || name === '.' || name === '..' || /[<>"\\/:|?*\x00-\x1f]/.test(name)
    || /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(name)
    || /[. ]$/.test(name) || Buffer.byteLength(name) > 255 || Buffer.from(name).toString('utf8') !== name) throw new Error('Invalid directory entry name')
}

// Count each materialized path, including repeated graph references. Deduplication
// must not turn a small encoded graph into an unbounded filesystem expansion.
export class DirectoryBudget {
  #entries = 0
  #files = 0
  #bytes = 0
  enter(depth: number): void {
    if (depth > directoryLimits.depth || ++this.#entries > directoryLimits.entries) throw new Error('Directory entry or depth limit exceeded')
  }
  file(bytes: number): void {
    if (bytes > directoryLimits.fileBytes || (this.#bytes += bytes) > directoryLimits.bytes) throw new Error('Directory byte limit exceeded')
    this.#files++
  }
  get totals() { return { files: this.#files, directories: this.#entries - this.#files + 1, bytes: this.#bytes } }
}

export function buildDirectory(directory: Directory): Uint8Array {
  const memory = new Memory()
  function put(value: Directory | File): string {
    return value.type === 'file'
      ? memory.put({ type: 'file', blob: reference(memory.put(value.blob)), executable: value.executable })
      : memory.put({ type: 'directory', children: value.children.map(child => ({ name: child.name, value: reference(put(child.value)) })) })
  }
  const bytes = exportBundle(memory, put(directory), directoryBundleLimits)
  readDirectory(bytes)
  return bytes
}

export function readDirectory(bytes: Uint8Array) {
  const { memory, root } = importBundle(bytes, directoryBundleLimits), budget = new DirectoryBudget()
  function read(ref: string, depth: number): Directory | File {
    const value = memory.get(ref) as Record<string, Json>
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid directory graph')
    if (value.type === 'file' && hasKeys(value, ['blob', 'executable', 'type'])
      && isReference(value.blob!) && typeof value.executable === 'boolean') {
      const blob = memory.get(value.blob.$ref)
      if (typeof blob !== 'string' || blob.length > Math.ceil(directoryLimits.fileBytes / 3) * 4) throw new Error('Invalid directory file bytes')
      const data = Buffer.from(blob, 'base64')
      if (data.toString('base64') !== blob) throw new Error('Invalid directory file base64')
      budget.file(data.length)
      return { type: 'file', blob, executable: value.executable }
    }
    if (value.type !== 'directory' || !hasKeys(value, ['children', 'type']) || !Array.isArray(value.children)) throw new Error('Invalid directory graph')
    let previous: string | undefined
    const children = value.children.map(child => {
      budget.enter(depth + 1)
      if (!child || typeof child !== 'object' || Array.isArray(child) || !hasKeys(child, ['name', 'value'])
        || typeof child.name !== 'string' || !isReference(child.value!)) throw new Error('Invalid directory entry')
      directoryName(child.name)
      if (previous !== undefined && compare(previous, child.name) >= 0) throw new Error('Directory names must be unique and sorted')
      previous = child.name
      return { name: child.name, value: read(child.value.$ref, depth + 1) }
    })
    return { type: 'directory', children }
  }
  const directory = read(root, 0)
  if (directory.type !== 'directory') throw new Error('Bundle root must be a directory')
  return { root, directory, ...budget.totals }
}
