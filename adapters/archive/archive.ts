import {mediaFormat} from '../../utils/file-format.ts'
import {ZipArchive} from './zip.ts'
import {TarArchive} from './tar.ts'
import {GzipArchive} from './gzip.ts'
import {Libarchive} from './libarchive.ts'
import {archiveLimits, type ArchiveReader, type ArchiveMember, type ArchiveEntry, type ArchiveChange, type ArchiveAddition} from './contract.ts'

// Decoders own their format. This owner admits complete directories, preserves
// ordinal identity and bounds every decoded member before publishing any bytes.
// Paths are labels, never filesystem destinations; links are never followed.
// The invoking worker owns deadline and termination, whether it serves a dock
// view or an agent operation. Codecs never add competing lifetime owners.
export class Archive {
  #reader: ArchiveReader
  #entries: ArchiveMember[] | undefined
  readonly #mediaType: string
  readonly #filename: string
  constructor(bytes: Uint8Array, mediaType: string, filename = '') {
    if (bytes.length > archiveLimits.bytes) throw new Error('The archive exceeds the 64 MiB encoded input allowance.')
    this.#mediaType = mediaType
    this.#filename = filename
    const format = mediaFormat(mediaType, filename)
    switch (format.mediaTypes[0]) {
      case 'application/zip': this.#reader = new ZipArchive(bytes); break
      case 'application/x-tar': this.#reader = new TarArchive(bytes); break
      case 'application/gzip': this.#reader = new GzipArchive(bytes, compressedName(filename, format)); break
      case 'application/x-7z-compressed': this.#reader = new Libarchive(bytes, '7zip'); break
      case 'application/vnd.rar': this.#reader = new Libarchive(bytes, 'rar'); break
      case 'application/x-bzip2': this.#reader = new Libarchive(bytes, 'bzip2', compressedName(filename, format)); break
      case 'application/x-xz': this.#reader = new Libarchive(bytes, 'xz', compressedName(filename, format)); break
      case 'application/zstd': this.#reader = new Libarchive(bytes, 'zstd', compressedName(filename, format)); break
      default: throw new Error('This archive format is unsupported.')
    }
  }
  async entries(): Promise<ArchiveEntry[]> {
    if (this.#entries) throw new Error('The archive has already been opened.')
    const entries: ArchiveMember[] = []
    let names = 0
    for await (const entry of this.#reader.entries()) {
      names += entry.name.length
      if (entries.length === archiveLimits.entries || names > archiveLimits.names)
        throw new Error('This archive exceeds the directory allowance.')
      archiveName(entry.name)
      if (entry.bytes !== undefined && (!Number.isSafeInteger(entry.bytes) || entry.bytes < 0))
        throw new Error('The archive contains an invalid file size.')
      entries.push(entry)
    }
    // A vendor may yield valid entries before discovering corruption. Neither
    // those entries nor their read handles become available after a failed open.
    this.#entries = entries
    return entries.map((entry, index) => ({index, name: entry.name, ...entry.bytes === undefined ? {} : {bytes: entry.bytes}, kind: entry.kind,
      encrypted: entry.encrypted, readable: entry.kind === 'file' && (entry.bytes === undefined || entry.bytes <= archiveLimits.memberBytes)}))
  }
  async read(index: number, password?: string): Promise<{name: string; bytes: Uint8Array} | {password: true}> {
    const entry = Number.isSafeInteger(index) && this.#entries?.[index]
    if (!entry || entry.kind !== 'file') throw new Error('This archive entry is not a regular file.')
    if (entry.bytes !== undefined && entry.bytes > archiveLimits.memberBytes) throw new Error('This file exceeds the 64 MiB archive member allowance.')
    const bytes = entry.bytes === undefined ? undefined : new Uint8Array(entry.bytes), chunks: Uint8Array[] = []
    let length = 0
    const output = new WritableStream<Uint8Array>({write(chunk) {
      length += chunk.length
      if (length > archiveLimits.memberBytes) throw new Error('This file exceeds the 64 MiB archive member allowance.')
      if (bytes) {
        if (length > bytes.length) throw new Error('The decoded archive entry exceeds its declared size.')
        bytes.set(chunk, length - chunk.length)
      } else chunks.push(new Uint8Array(chunk))
    }})
    const result = await this.#reader.read(entry, output, password)
    if (result?.password) return result
    if (bytes && length !== bytes.length) throw new Error('The decoded archive entry does not match its declared size.')
    if (bytes) return {name: entry.name, bytes}
    const decoded = new Uint8Array(length)
    let offset = 0
    for (const chunk of chunks) {decoded.set(chunk, offset); offset += chunk.length}
    return {name: entry.name, bytes: decoded}
  }
  async edit(changes: readonly ArchiveChange[], additions: readonly ArchiveAddition[] = []): Promise<{bytes: Uint8Array; entries: readonly ArchiveEntry[]}> {
    const entries = this.#entries
    if (!entries) throw new Error('Open the archive directory before editing it.')
    if (!changes.length && !additions.length) throw new Error('An archive edit requires changes or additions.')
    const selected = new Map<number, ArchiveChange>()
    let suppliedBytes = 0
    for (const change of changes) {
      const entry = Number.isSafeInteger(change.index) ? entries[change.index] : undefined
      if (!entry || selected.has(change.index)) throw new Error('Each archive change must name one existing entry ordinal once.')
      if (change.remove ? change.name !== undefined || change.bytes !== undefined : change.name === undefined && change.bytes === undefined)
        throw new Error('An archive change must remove an entry or supply a name and/or content.')
      if (change.name !== undefined) archiveName(change.name)
      if (change.bytes !== undefined) {
        if (entry.kind !== 'file') throw new Error('Only regular archive files can receive replacement content.')
        suppliedBytes += change.bytes.length
      }
      selected.set(change.index, change)
    }
    for (const addition of additions) {archiveName(addition.name); suppliedBytes += addition.bytes.length}
    if (suppliedBytes > archiveLimits.bytes) throw new Error('Archive edit operands exceed the 64 MiB allowance.')
    const expected: (ArchiveMember & {content?: Uint8Array})[] = entries.flatMap((entry, index) => {
      const change = selected.get(index)
      return change?.remove ? [] : [{...entry, ...change?.name === undefined ? {} : {name: change.name},
        ...change?.bytes === undefined ? {} : {bytes: change.bytes.length, content: change.bytes}}]
    }).concat(additions.map(entry => ({name: entry.name, bytes: entry.bytes.length, content: entry.bytes, kind: 'file' as const, encrypted: false})))
    if (expected.length > archiveLimits.entries || expected.reduce((sum, entry) => sum + entry.name.length, 0) > archiveLimits.names)
      throw new Error('The edited archive exceeds its directory allowance.')
    const chunks: Uint8Array[] = []
    let length = 0
    const output = new WritableStream<Uint8Array>({write(chunk) {
      length += chunk.length
      if (length > archiveLimits.bytes) throw new Error('The edited archive exceeds the 64 MiB encoded output allowance.')
      chunks.push(new Uint8Array(chunk))
    }})
    await this.#reader.write(entries, selected, additions, output)
    const bytes = new Uint8Array(length)
    let offset = 0
    for (const chunk of chunks) {bytes.set(chunk, offset); offset += chunk.length}
    // Reopen through the same admitted reader before releasing serialized
    // bytes. Vendor success cannot bypass directory, name and output bounds.
    const reopened = new Archive(bytes, this.#mediaType, this.#filename)
    try {
      const actual = await reopened.entries()
      // A native writer may place directories separately from file streams.
      // Ordinals name the supplied immutable source, never a later revision.
      const metadata = (entry: ArchiveMember) => JSON.stringify([entry.name, entry.kind, entry.encrypted])
      const ordered = <T extends ArchiveMember>(items: readonly T[]) => [...items].sort((a, b) => metadata(a).localeCompare(metadata(b)))
      const requested = ordered(expected), saved = ordered(actual)
      if (JSON.stringify(saved.map(metadata)) !== JSON.stringify(requested.map(metadata)))
        throw new Error('The saved archive does not contain the requested entries.')
      // Stable sorting retains identity among duplicate names. A successful
      // vendor close is insufficient: requested bytes must survive reopening.
      for (const [index, entry] of requested.entries()) {
        const next = saved[index]!
        // Unreadable entries still own bytes. A writer must not silently drop
        // data attached to a directory, link or special member while editing a
        // different file; declining that encoding is safer than losing content.
        if (entry.bytes !== undefined && next.bytes !== undefined && next.bytes !== entry.bytes)
          throw new Error('The saved archive changed a member size.')
        if (entry.content !== undefined) {
          const decoded = await reopened.read(next.index)
          if ('password' in decoded || decoded.bytes.length !== entry.content.length || decoded.bytes.some((byte, offset) => byte !== entry.content![offset]))
            throw new Error('The saved archive did not preserve the requested content.')
        }
      }
      return {bytes, entries: actual}
    } finally {await reopened.close()}
  }
  async close() {this.#entries = undefined; await this.#reader.close()}
}

function archiveName(name: string) {
  if (!name || name.length > 4096 || /[\\\u0000-\u001f]/.test(name) || /^(?:\/|[a-z]:)/i.test(name) || name.split('/').includes('..'))
    throw new Error('The archive contains an unsafe file name.')
}

// Compression has no directory name. Derive its one member consistently from
// the shared descriptor's suffixes; t-prefixed shorthand denotes a TAR member.
// Individual codecs must not grow their own filename/MIME catalogs.
function compressedName(filename: string, format: ReturnType<typeof mediaFormat>) {
  const dot = filename.lastIndexOf('.'), extension = filename.slice(dot + 1).toLowerCase()
  return dot >= 0 && format.extensions.includes(extension)
    ? (filename.slice(0, dot) || 'decompressed') + (extension.startsWith('t') ? '.tar' : '') : 'decompressed'
}
