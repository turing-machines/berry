import {createHash} from 'node:crypto'
import {constants, readdirSync, readFileSync, realpathSync, statSync} from 'node:fs'
import {open} from 'node:fs/promises'
import {join, posix, relative, resolve, sep} from 'node:path'
import {gunzipSync, gzipSync} from 'node:zlib'
import {fileFormat, fileName} from '../../utils/file-format.ts'
import type {FileContent} from '../../utils/file-reader.ts'

const TAR_BLOCK = 512

export type ArchiveLimits = Readonly<{
  maxArchiveBytes: number
  maxUnpackedBytes: number
  maxFiles: number
  maxFileBytes: number
}>

export type ArchiveEntry = Readonly<{
  path: string
  bytes: Uint8Array
  executable: boolean
}>

function normalizeEntryPath(raw: string): string {
  if (!raw || raw.includes('\0') || raw.includes('\\') || posix.isAbsolute(raw)) {
    throw new Error(`Invalid archive entry path: ${raw}`)
  }
  const normalized = posix.normalize(raw)
  if (!normalized || normalized === '.' || normalized === '..' || normalized.startsWith('../')) {
    throw new Error(`Archive entry path escapes root: ${raw}`)
  }
  return normalized.endsWith('/') ? normalized.slice(0, -1) : normalized
}

function encodeOctal(value: number, width: number): string {
  const text = value.toString(8)
  if (text.length >= width) throw new Error(`Tar field overflow: ${value}`)
  return text.padStart(width - 1, '0') + '\0'
}

function writeTarHeader(path: string, size: number, mode: number): Buffer {
  const pathBytes = Buffer.from(path, 'utf8')
  let namePart = path, prefixPart = ''
  if (pathBytes.length > 100) {
    const slash = path.lastIndexOf('/', 155)
    if (slash <= 0 || Buffer.byteLength(path.slice(0, slash), 'utf8') > 155 || Buffer.byteLength(path.slice(slash + 1), 'utf8') > 100) {
      throw new Error(`Archive file path exceeds POSIX tar limit: ${path}`)
    }
    prefixPart = path.slice(0, slash)
    namePart = path.slice(slash + 1)
  }
  const header = Buffer.alloc(TAR_BLOCK, 0)
  header.write(namePart, 0, 100, 'utf8')
  header.write(encodeOctal(mode & 0o777, 8), 100, 8, 'ascii')
  header.write(encodeOctal(0, 8), 108, 8, 'ascii')
  header.write(encodeOctal(0, 8), 116, 8, 'ascii')
  header.write(encodeOctal(size, 12), 124, 12, 'ascii')
  header.write(encodeOctal(0, 12), 136, 12, 'ascii')
  header.fill(0x20, 148, 156)
  header[156] = 0x30
  header.write('ustar\0', 257, 6, 'ascii')
  header.write('00', 263, 2, 'ascii')
  if (prefixPart) header.write(prefixPart, 345, 155, 'utf8')
  let checksum = 0
  for (let i = 0; i < TAR_BLOCK; i++) checksum += header[i]!
  header.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii')
  return header
}

function parseOctal(buf: Uint8Array, start: number, length: number): number {
  const text = Buffer.from(buf.subarray(start, start + length)).toString('ascii').replace(/\0.*$/, '').trim()
  if (!text) return 0
  if (!/^[0-7]+$/.test(text)) throw new Error('Invalid tar header number')
  const value = Number.parseInt(text, 8)
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('Tar header number out of range')
  return value
}

function readCString(buf: Uint8Array, start: number, length: number): string {
  let end = start
  const max = start + length
  while (end < max && buf[end] !== 0) end++
  return Buffer.from(buf.subarray(start, end)).toString('utf8')
}

export function encodeCanonicalTarGz(entries: readonly ArchiveEntry[], limits: ArchiveLimits): Uint8Array {
  if (entries.length > limits.maxFiles) throw new Error(`Archive exceeds file count limit (${limits.maxFiles})`)
  const sorted = [...entries].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  const chunks: Buffer[] = []
  let total = 0
  let previous = ''
  for (const entry of sorted) {
    const clean = normalizeEntryPath(entry.path)
    if (clean === previous) throw new Error(`Duplicate archive entry: ${clean}`)
    previous = clean
    if (entry.bytes.byteLength > limits.maxFileBytes) throw new Error(`Archive file exceeds byte limit: ${clean}`)
    total += entry.bytes.byteLength
    if (total > limits.maxUnpackedBytes) throw new Error(`Archive exceeds unpacked byte limit (${limits.maxUnpackedBytes})`)
    chunks.push(writeTarHeader(clean, entry.bytes.byteLength, entry.executable ? 0o755 : 0o644))
    chunks.push(Buffer.from(entry.bytes))
    const pad = (TAR_BLOCK - (entry.bytes.byteLength % TAR_BLOCK)) % TAR_BLOCK
    if (pad) chunks.push(Buffer.alloc(pad, 0))
  }
  chunks.push(Buffer.alloc(TAR_BLOCK * 2, 0))
  const tar = Buffer.concat(chunks)
  const gz = gzipSync(tar, {level: 6})
  gz[4] = 0; gz[5] = 0; gz[6] = 0; gz[7] = 0; gz[9] = 3
  if (gz.byteLength > limits.maxArchiveBytes) throw new Error(`Archive exceeds byte limit (${limits.maxArchiveBytes})`)
  return gz
}

export function decodeCanonicalTarGz(archive: Uint8Array, limits: ArchiveLimits): readonly ArchiveEntry[] {
  if (archive.byteLength > limits.maxArchiveBytes) throw new Error(`Archive exceeds byte limit (${limits.maxArchiveBytes})`)
  let tar: Buffer
  try {
    tar = gunzipSync(archive, {maxOutputLength: limits.maxUnpackedBytes + limits.maxFiles * TAR_BLOCK * 2 + 4096})
  } catch (cause) {
    throw new Error('Invalid or oversized archive', {cause})
  }
  if (tar.byteLength < TAR_BLOCK * 2 || tar.byteLength % TAR_BLOCK !== 0) {
    throw new Error('Malformed tar archive alignment')
  }
  const entries: ArchiveEntry[] = []
  const seen = new Set<string>()
  let totalBytes = 0
  let offset = 0
  while (offset + TAR_BLOCK <= tar.byteLength) {
    const header = tar.subarray(offset, offset + TAR_BLOCK)
    let allZero = true
    for (let i = 0; i < TAR_BLOCK; i++) {
      if (header[i] !== 0) {allZero = false; break}
    }
    if (allZero) break
    const storedChecksum = parseOctal(header, 148, 8)
    let computed = 0
    for (let i = 0; i < TAR_BLOCK; i++) computed += i >= 148 && i < 156 ? 0x20 : header[i]!
    if (storedChecksum !== computed) throw new Error('Invalid tar header checksum')

    const typeflag = header[156]!
    const name = readCString(header, 0, 100)
    const prefix = readCString(header, 345, 155)
    const rawPath = prefix ? `${prefix}/${name}` : name
    const mode = parseOctal(header, 100, 8)
    const size = parseOctal(header, 124, 12)
    offset += TAR_BLOCK
    if (offset + size > tar.byteLength) throw new Error('Truncated tar entry')

    if (typeflag === 0x35) {
      if (size !== 0) throw new Error('Invalid directory entry size')
      continue
    }
    if (typeflag !== 0x30 && typeflag !== 0) {
      throw new Error(`Unsupported tar entry type (${typeflag}) for ${rawPath}`)
    }
    const clean = normalizeEntryPath(rawPath)
    if (seen.has(clean)) throw new Error(`Duplicate archive entry: ${clean}`)
    seen.add(clean)
    if (entries.length >= limits.maxFiles) throw new Error(`Archive exceeds file count limit (${limits.maxFiles})`)
    if (size > limits.maxFileBytes) throw new Error(`Archive file exceeds byte limit: ${clean}`)
    totalBytes += size
    if (totalBytes > limits.maxUnpackedBytes) throw new Error(`Archive exceeds unpacked byte limit (${limits.maxUnpackedBytes})`)

    const bytes = Uint8Array.from(tar.subarray(offset, offset + size))
    entries.push(Object.freeze({path: clean, bytes, executable: (mode & 0o111) !== 0}))
    offset += Math.ceil(size / TAR_BLOCK) * TAR_BLOCK
  }
  return entries
}

export async function readBoundedFile(path: string, maxBytes: number, signal?: AbortSignal): Promise<Uint8Array> {
  signal?.throwIfAborted()
  const handle = await open(path, constants.O_RDONLY)
  try {
    const info = await handle.stat()
    if (!info.isFile()) throw new Error(`Expected a regular file: ${path}`)
    if (info.size > maxBytes) throw new Error(`File exceeds byte limit (${maxBytes}): ${path}`)
    const buf = Buffer.allocUnsafe(info.size)
    let offset = 0
    while (offset < info.size) {
      signal?.throwIfAborted()
      const {bytesRead} = await handle.read(buf, offset, info.size - offset, offset)
      if (!bytesRead) break
      offset += bytesRead
    }
    return buf.subarray(0, offset)
  } finally {
    await handle.close()
  }
}

// Lightweight read-only filesystem directory view for UI assets & package files.
export class PackageDirectory {
  readonly rootDir: string

  constructor(rootDir: string) {
    this.rootDir = resolve(rootDir)
  }

  resolveFileSync(relPath: string): string | undefined {
    const clean = relPath.replace(/^\/+/, '')
    if (!clean || clean.includes('\0') || clean.includes('\\')) return undefined
    const normalized = posix.normalize(clean)
    if (normalized === '..' || normalized.startsWith('../')) return undefined
    try {
      const realRoot = realpathSync(this.rootDir)
      const full = realpathSync(join(realRoot, ...normalized.split('/')))
      if (full !== realRoot && !full.startsWith(realRoot + sep)) return undefined
      if (!statSync(full).isFile()) return undefined
      return full
    } catch {
      return undefined
    }
  }

  readText(relPath: string): string | undefined {
    const full = this.resolveFileSync(relPath)
    if (!full) return undefined
    return readFileSync(full, 'utf8')
  }

  read(relPath: string): Uint8Array {
    const full = this.resolveFileSync(relPath)
    if (!full) throw new Error(`File not found in package directory: ${relPath}`)
    return readFileSync(full)
  }

  listFiles(): readonly string[] {
    const realRoot = realpathSync(this.rootDir)
    const out: string[] = []
    const walk = (dir: string) => {
      for (const item of readdirSync(dir, {withFileTypes: true})) {
        const full = join(dir, item.name)
        if (item.isDirectory()) walk(full)
        else if (item.isFile()) out.push(relative(realRoot, full).split(sep).join('/'))
      }
    }
    walk(realRoot)
    return out.sort()
  }

  openFile(relPath: string): FileContent | undefined {
    const full = this.resolveFileSync(relPath)
    if (!full) return undefined
    const bytes = readFileSync(full)
    const etag = '"' + createHash('sha256').update(bytes).digest('hex').slice(0, 32) + '"'
    return {
      size: bytes.byteLength,
      etag,
      filename: fileName(relPath),
      mediaType: fileFormat(relPath)?.mediaTypes[0] ?? 'application/octet-stream',
      async *read(offset: number, length: number, signal: AbortSignal) {
        signal.throwIfAborted()
        yield bytes.subarray(offset, offset + length)
      },
      async close() {},
    }
  }
}
