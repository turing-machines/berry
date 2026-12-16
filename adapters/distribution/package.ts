import {createHash, type Hash} from 'node:crypto'
import {createReadStream} from 'node:fs'
import {lstat, open, readdir, readlink, type FileHandle} from 'node:fs/promises'
import {join, posix, sep} from 'node:path'
import {promisify} from 'node:util'
import {physicalPath} from '../files/physical-path.ts'
import {constants, zstdCompress, zstdCompressSync, zstdDecompressSync} from 'node:zlib'
import {directoryKey, directoryName} from '../../utils/directory-name.ts'
import {compare} from '../../utils/string.ts'
import {each} from './concurrency.ts'

// A package is a tree of files. The update mechanism moves it as
// content-addressed blobs and never reads what its files mean: a manifest
// lists every file as chunks named by their bytes, and the manifest is itself
// a blob whose name identifies the package.

// Preparation and publication must never prune the tree supplying their bytes.
export function separateTrees(source: string, target: string): void {
  source = physicalPath(source); target = physicalPath(target)
  const directory = (path: string) => path.endsWith(sep) ? path : path + sep
  if (source === target || source.startsWith(directory(target)) || target.startsWith(directory(source)))
    throw new Error('Package source and destination trees must be separate')
}

// FastCDC (Xia et al., USENIX ATC 2016): a gear rolling hash cuts chunks where
// the content dictates, so boundaries resynchronize after an insertion and an
// edit costs only the chunks it touches. This name fixes the gear table,
// masks and sizes; every boundary follows from it.
export const chunker = 'fastcdc-gear32-16k-64k-256k-1'
const minimum = 16 * 1024, average = 64 * 1024, maximum = 256 * 1024
const gear = Int32Array.from({length: 256}, (_, i) => createHash('sha256').update('berry chunk gear ' + i).digest().readInt32LE(0))
// Normalized chunking, level 2. The hash stays a 32-bit integer V8 keeps unboxed.
const strict = 0xffffc000 | 0, loose = 0xfffc0000 | 0

// The manifest needs lengths and hashes. Consume each span before the reader
// advances, including when a chunk spans reads or the reader reuses its buffer.
export async function scanFile(source: AsyncIterable<Uint8Array>): Promise<Pick<PackageFile, 'size' | 'chunks' | 'digest'>> {
  const chunks: Chunk[] = []
  let chunk = createHash('sha256'), whole: Hash | undefined
  let size = 0, length = 0, rolling = 0, cut = false
  for await (const bytes of source) {
    size += bytes.length
    whole?.update(bytes)
    for (let start = 0; start < bytes.length;) {
      if (cut || length === maximum) {
        // Fork the first chunk's hash only when more bytes follow it. The file
        // hash also needs the rest of this block and every subsequent block.
        if (!whole) whole = chunk.copy().update(bytes.subarray(start))
        chunks.push([chunk.digest('hex'), length])
        chunk = createHash('sha256')
        length = 0; rolling = 0; cut = false
      }
      const limit = Math.min(bytes.length, start + maximum - length), normal = start + average - length
      let end = Math.min(limit, start + Math.max(0, minimum - length))
      while (end < limit && !cut) {
        // The cut mask is constant from here to the next size boundary.
        const early = end < normal
        const mask = early ? strict : loose
        const boundary = early ? Math.min(normal, limit) : limit
        do {
          rolling = (rolling << 1) + gear[bytes[end++]!]! | 0
          if (!(rolling & mask)) {cut = true; break}
        } while (end < boundary)
      }
      const part = start === 0 && end === bytes.length ? bytes : bytes.subarray(start, end)
      chunk.update(part)
      length += part.length
      start = end
    }
  }
  const tail = chunk.digest('hex')
  if (length) chunks.push([tail, length])
  return {size, digest: whole ? whole.digest('hex') : tail, chunks}
}

// A blob is named by the SHA-256 of its bytes and travels as one zstd frame.
const compressAsync = promisify(zstdCompress)
export const digest = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')
export const encodeBlob = (bytes: Uint8Array, level: number): Buffer => zstdCompressSync(bytes, {params: {[constants.ZSTD_c_compressionLevel]: level}})
export const encodeBlobAsync = (bytes: Uint8Array, level: number): Promise<Buffer> => compressAsync(bytes, {params: {[constants.ZSTD_c_compressionLevel]: level}})
export const inflate = (frame: Uint8Array, limit: number): Buffer => zstdDecompressSync(frame, {maxOutputLength: limit})
export function decodeBlob(frame: Uint8Array, name: string, limit: number): Buffer {
  const bytes = inflate(frame, limit)
  if (digest(bytes) !== name) throw new Error('A package blob failed its integrity check')
  return bytes
}
export const chunkLimit = maximum
export const manifestLimit = 64 * 1024 ** 2
const maxPathDepth = 64
// A zstd frame never exceeds its content by more than this.
export const frameBound = (limit: number) => limit + (limit >> 7) + 4096

// Fill the caller's buffer from this offset, even when a read returns short.
export async function readChunkInto(handle: FileHandle, bytes: Buffer, offset: number, signal?: AbortSignal): Promise<void> {
  for (let read = 0; read < bytes.length;) {
    signal?.throwIfAborted()
    const {bytesRead} = await handle.read(bytes, read, bytes.length - read, offset + read)
    if (!bytesRead) throw new Error('A package source ended inside a chunk')
    read += bytesRead
  }
}

export async function readChunk(path: string, offset: number, length: number, signal?: AbortSignal): Promise<Buffer> {
  const bytes = Buffer.alloc(length), handle = await open(path, 'r')
  try {
    await readChunkInto(handle, bytes, offset, signal)
    return bytes
  } finally {await handle.close()}
}

export type Chunk = readonly [digest: string, length: number]
export type PackageFile = Readonly<{path: string; size: number; digest: string; chunks: readonly Chunk[]; executable?: true}>
export type PackageLink = Readonly<{path: string; link: string}>
export type Entry = PackageFile | PackageLink
export type Manifest = Readonly<{schema: 1; chunker: string; entries: readonly Entry[]}>
export const isLink = (entry: Entry): entry is PackageLink => 'link' in entry

// POSIX packages retain executable bits and internal links. No platform may
// write through a package link or traverse outside the admitted tree.
export type Platform = 'win32' | 'darwin' | 'linux'

// The canonical bytes: entries in path order, fields in one order. Equal trees
// have equal manifests on every computer.
function packageEntry(path: string, content: string | Pick<PackageFile, 'size' | 'digest' | 'chunks'>, executable?: boolean): Entry {
  if (typeof content === 'string') return {path, link: content}
  return {path, size: content.size, digest: content.digest, chunks: content.chunks, ...executable && {executable: true}}
}
function orderedManifest(entries: Entry[]): Manifest {
  return {schema: 1, chunker, entries: entries.sort((a, b) => compare(a.path, b.path))}
}
function encodeManifest(manifest: Manifest): Buffer {
  return Buffer.from(JSON.stringify(manifest))
}
export function manifestBytes(entries: readonly Entry[]): Buffer {
  return encodeManifest(orderedManifest(entries.map(entry => isLink(entry)
    ? packageEntry(entry.path, entry.link) : packageEntry(entry.path, entry, entry.executable))))
}
export const identity = (bytes: Uint8Array): string => 'sha256:' + digest(bytes)

function checkLinkTarget(entry: PackageLink): void {
  const target = posix.join(posix.dirname(entry.path), entry.link)
  if (posix.isAbsolute(entry.link) || target === '..' || target.startsWith('../'))
    throw new Error('A package link must stay inside its POSIX package')
}

// Stripping a common directory preserves file identities and ordering.
// Relative links must still resolve inside the smaller tree.
export function manifestSubtree(manifest: Manifest, directory: string): Manifest {
  const prefix = directory + '/', entries: Entry[] = []
  for (const entry of manifest.entries) {
    if (!entry.path.startsWith(prefix)) continue
    const local = {...entry, path: entry.path.slice(prefix.length)}
    if (isLink(local)) checkLinkTarget(local)
    entries.push(local)
  }
  return {...manifest, entries}
}

function checkManifestSize(bytes: Uint8Array): void {
  if (bytes.length > manifestLimit) throw new Error('A package manifest exceeds its bound')
}
export function parseManifest(bytes: Uint8Array, platform: Platform): Manifest {
  checkManifestSize(bytes)
  return validateManifest(JSON.parse(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8')), platform)
}

function validateManifest(value: Manifest, platform: Platform): Manifest {
  if (!value || value.schema !== 1 || value.chunker !== chunker || !Array.isArray(value.entries) || value.entries.length > 200000)
    throw new Error('Invalid package manifest')
  const paths = new Map<string, string>()
  let previous = '', total = 0
  for (const entry of value.entries) {
    if (!entry || typeof entry.path !== 'string' || entry.path <= previous) throw new Error('Package entries must be unique and in path order')
    const parts = entry.path.split('/', maxPathDepth + 1)
    if (parts.length > maxPathDepth) throw new Error('A package path is too deep')
    // All descendants of a directory are contiguous in path order. Its name
    // was checked already if the following slash is shared with the previous entry.
    let shared = 0
    while (shared < previous.length && previous[shared] === entry.path[shared]) shared++
    previous = entry.path
    let end = -1
    for (const part of parts) {
      end += part.length + 1
      if (end < shared) continue
      directoryName(part)
      const path = entry.path.slice(0, end), key = directoryKey(path), known = paths.get(key)
      // An exact spelling outside the shared directories can only be an earlier leaf.
      if (known === path) throw new Error('A package path passes through a file or link')
      if (known !== undefined) throw new Error('Package paths collide on a case-insensitive filesystem')
      paths.set(key, path)
    }
    if (isLink(entry)) {
      if (platform === 'win32' || Object.keys(entry).length !== 2 || typeof entry.link !== 'string' || !entry.link
        || entry.link.length > 4096 || /[\\\0\r\n]/.test(entry.link)) throw new Error('Invalid package link')
      checkLinkTarget(entry)
      continue
    }
    if (!/^[a-f0-9]{64}$/.test(entry.digest) || !Number.isSafeInteger(entry.size) || entry.size < 0 || !Array.isArray(entry.chunks)
      || entry.executable !== undefined && (entry.executable !== true || platform === 'win32')
      || Object.keys(entry).length !== (entry.executable ? 5 : 4)) throw new Error('Invalid package file')
    let size = 0
    for (const chunk of entry.chunks) {
      if (!Array.isArray(chunk) || chunk.length !== 2 || typeof chunk[0] !== 'string' || !/^[a-f0-9]{64}$/.test(chunk[0])
        || !Number.isSafeInteger(chunk[1]) || chunk[1] < 1 || chunk[1] > maximum) throw new Error('Invalid package chunk')
      size += chunk[1]
    }
    if (size !== entry.size || (total += size) > 12 * 1024 ** 3) throw new Error('A package file differs from its chunks')
  }
  return value
}

// Where a chunk's bytes lie in a scanned tree.
export type Location = Readonly<{path: string; offset: number; length: number}>
export type Scan = Readonly<{manifest: Manifest; bytes: Buffer; identity: string}>

// A verified file supplies its chunks by byte offset, whether the file was
// scanned for publication, retained from an installation or just assembled.
export function locateChunks<T>(locations: Map<string, T | Location>, file: PackageFile, path: string): void {
  let offset = 0
  for (const [name, length] of file.chunks) {
    if (!locations.has(name)) locations.set(name, {path, offset, length})
    offset += length
  }
}

// A tree's contents come from its bytes. A consumer can stage a verified
// entry immediately or collect the entries into a canonical manifest.
export async function scanEntries(root: string, platform: Platform, owned: ((path: string) => boolean) | undefined,
  signal: AbortSignal | undefined, accept: (entry: Entry) => void | Promise<void>): Promise<void> {
  // Walk lazily and hash a bounded number of files together. Serial streams
  // make small updates wait for tens of thousands of unrelated file reads.
  const visit = async function* (directory: string): AsyncGenerator<string> {
    signal?.throwIfAborted()
    for (const entry of await readdir(join(root, directory), {withFileTypes: true})) {
      signal?.throwIfAborted()
      const path = directory ? directory + '/' + entry.name : entry.name
      if (owned?.(path)) continue
      if (entry.isDirectory()) yield* visit(path)
      else yield path
    }
  }
  await each(visit(''), 64, signal, async path => {
    const full = join(root, path)
    const stat = await lstat(full)
    if (stat.isSymbolicLink()) {await accept(packageEntry(path, await readlink(full))); return}
    if (!stat.isFile()) throw new Error('A package holds only files, directories and links: ' + path)
    // Size the read buffer for small files and keep it bounded if the file grows.
    const stream = createReadStream(full, {signal, highWaterMark: Math.max(1, Math.min(maximum, stat.size))})
    const file = await scanFile(stream)
    await accept(packageEntry(path, file, platform !== 'win32' && (stat.mode & 0o111) !== 0))
  })
  signal?.throwIfAborted()
}

export async function scan(root: string, platform: Platform, owned?: (path: string) => boolean, signal?: AbortSignal): Promise<Scan> {
  const entries: Entry[] = []
  await scanEntries(root, platform, owned, signal, entry => {entries.push(entry)})
  const manifest = orderedManifest(entries), bytes = encodeManifest(manifest)
  checkManifestSize(bytes)
  validateManifest(manifest, platform)
  return {manifest, bytes, identity: identity(bytes)}
}

export function locatePackageChunks<T>(locations: Map<string, T | Location>, root: string, manifest: Manifest): void {
  for (const entry of manifest.entries) if (!isLink(entry)) locateChunks(locations, entry, join(root, entry.path))
}
