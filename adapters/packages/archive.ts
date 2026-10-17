import {fromBufferPromise} from 'yauzl'
import {crc32} from 'node:zlib'
import {addAbortSignal} from 'node:stream'
import {directoryName, directoryLimits} from '../workspace/directory.ts'
import {bundleLimits} from '../../machine/memory/bundle.ts'
import {verifyPackageBytes} from './source.ts'

// Archives are read into bounded content, never extracted into a host directory.
// Reuse the workspace's portable path contract so later materialization cannot
// reinterpret a separator, device name or traversal component.
export async function readPackageArchive(bytes: Uint8Array, signal: AbortSignal): Promise<ReadonlyMap<string, Uint8Array>> {
  signal.throwIfAborted()
  verifyPackageBytes(bytes)
  const zip = await fromBufferPromise(Buffer.from(bytes), {lazyEntries: true, strictFileNames: true, validateEntrySizes: true})
  const files = new Map<string, Uint8Array>(), paths = new Map<string, string>(), seen = new Set<string>()
  let total = 0, count = 0
  try {
    for await (const entry of zip.eachEntry()) {
      signal.throwIfAborted()
      if (++count > directoryLimits.entries) throw new Error('Package archive entry limit exceeded')
      const directory = entry.fileName.endsWith('/'), name = directory ? entry.fileName.slice(0, -1) : entry.fileName
      const parts = name.split('/')
      if (parts.length > directoryLimits.depth) throw new Error('Package archive depth limit exceeded')
      for (const part of parts) directoryName(part)
      if (seen.has(name)) throw new Error(`Duplicate archive entry: ${name}`)
      seen.add(name)
      for (let end = 1; end <= parts.length; end++) {
        const path = parts.slice(0, end).join('/'), key = path.normalize('NFC').toLowerCase()
        if (paths.has(key) && paths.get(key) !== path) throw new Error(`Nonportable archive path collision: ${path}`)
        paths.set(key, path)
        if (paths.size > directoryLimits.entries) throw new Error('Package archive entry limit exceeded')
        if (end < parts.length && files.has(path)) throw new Error(`Archive file is also a directory: ${path}`)
      }
      if (!directory && [...paths.values()].some(path => path.startsWith(name + '/'))) throw new Error(`Archive file is also a directory: ${name}`)
      const kind = (entry.externalFileAttributes >>> 16) & 0xf000
      if (kind !== 0 && kind !== (directory ? 0x4000 : 0x8000)) throw new Error(`Unsupported archive entry type: ${name}`)
      if (entry.isEncrypted()) throw new Error('Encrypted package archives are unsupported')
      if (directory) {
        if (entry.uncompressedSize !== 0) throw new Error('Archive directory contains file data')
        continue
      }
      // A package is one bundle: its files together fit the bundle it becomes.
      if ((total += entry.uncompressedSize) > bundleLimits.bytes) throw new Error('Package archive byte limit exceeded')
      const stream = addAbortSignal(signal, await zip.openReadStreamPromise(entry)), chunks: Uint8Array[] = []
      let size = 0
      try {
        for await (const chunk of stream) {
          size += chunk.length
          if (size > entry.uncompressedSize) throw new Error('Package archive size mismatch')
          chunks.push(chunk)
        }
      } finally { stream.destroy() }
      const content = Buffer.concat(chunks, size)
      if (size !== entry.uncompressedSize || crc32(content) !== entry.crc32) throw new Error(`Corrupt package entry: ${name}`)
      files.set(name, content)
    }
    return files
  } finally { zip.close() }
}
