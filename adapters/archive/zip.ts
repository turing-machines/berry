import {ZipReader, ZipWriter, Reader, Uint8ArrayReader, Uint8ArrayWriter, configure, WARNING_DUPLICATE_FILENAME, ERR_INVALID_PASSWORD, ERR_ENCRYPTED, type CreateReadableOptions, type Entry, type FileEntry} from '@zip.js/zip.js'
import type {FileReader} from '../../utils/file-reader.ts'
import type {ArchiveReader, ArchiveMember, ArchiveChange, ArchiveAddition} from './contract.ts'

configure({useWebWorkers: false, chunkSize: 65536})
const readerOptions = {strictness: 'balanced', filenameValidation: 'strict', maxAppendedDataSize: 0} as const

// Directory reads and streamed member ranges share one opened file. zip.js
// may request a final range past EOF. The file chooses its own page size.
class ZipFileReader extends Reader<FileReader> {
  readonly #file: FileReader
  readonly #signal: AbortSignal

  constructor(file: FileReader, signal: AbortSignal) {
    super(file)
    this.#file = file
    this.#signal = signal
    this.size = file.size
  }

  #range(offset: number, length: number) {
    const start = Math.min(offset, this.size)
    return this.#file.read(start, Math.min(length, this.size - start), this.#signal)
  }

  override async readUint8Array(offset: number, length: number) {
    return Buffer.concat(await Array.fromAsync(this.#range(offset, length)))
  }

  override createReadable({offset = 0, size = this.size}: CreateReadableOptions = {}) {
    const parts = this.#range(offset, size)[Symbol.asyncIterator]()
    return new ReadableStream<Uint8Array>({
      async pull(controller) {
        const next = await parts.next()
        if (next.done) controller.close()
        else controller.enqueue(next.value)
      },
      async cancel() {await parts.return?.()}
    })
  }
}

// This reader owns one immutable archive and never writes paths.
export class ZipArchive implements ArchiveReader {
  #reader: ZipReader<Uint8Array>
  #source: Uint8ArrayReader | ZipFileReader | undefined
  constructor(source: Uint8Array | Readonly<{file: FileReader; signal: AbortSignal}>) {
    this.#source = source instanceof Uint8Array ? new Uint8ArrayReader(source) : new ZipFileReader(source.file, source.signal)
    this.#reader = new ZipReader(this.#source, readerOptions)
  }
  async *entries(): AsyncIterable<ArchiveMember> {
    for await (const entry of this.#reader.getEntriesGenerator()) {
      if (!Number.isSafeInteger(entry.compressedSize) || entry.compressedSize < 0)
        throw new Error('The archive contains an invalid file size.')
      yield {name: entry.filename, bytes: entry.uncompressedSize, kind: this.#kind(entry), encrypted: entry.encrypted, source: entry}
    }
    // Enumeration can fail after yielding entries. Publish only a fully
    // admitted directory. Duplicate names have ordinal identity, never a map
    // that silently replaces one file with another. Other ambiguity is refused.
    if (this.#reader.warnings?.some(warning => warning.reason !== WARNING_DUPLICATE_FILENAME))
      throw new Error('The archive directory is ambiguous or malformed.')
  }
  #kind(entry: Entry): ArchiveMember['kind'] {
    if (entry.symlink) return 'link'
    if (entry.directory) return 'directory'
    const mode = (entry.unixMode ?? 0) & 0xf000
    return mode === 0 || mode === 0x8000 ? 'file' : 'special'
  }
  async read(entry: ArchiveMember, output: WritableStream<Uint8Array>, password?: string, signal?: AbortSignal): Promise<void | {password: true}> {
    try {
      await (entry.source as FileEntry).getData(output, {...password === undefined ? {} : {password}, ...signal ? {signal} : {},
        strictness: 'strict', checkCrc32: true, checkOverlappingEntry: true})
    } catch (error) {
      if (error instanceof Error && (error.message === ERR_INVALID_PASSWORD || error.message === ERR_ENCRYPTED)) return {password: true}
      throw error
    }
  }
  async write(entries: readonly ArchiveMember[], changes: ReadonlyMap<number, ArchiveChange>, additions: readonly ArchiveAddition[],
    output: WritableStream<Uint8Array>) {
    // Copy unchanged local records through the vendor's filtered append API.
    // Re-adding every entry rewrites headers and can discard directory payloads
    // or format-specific extra fields even when its compressed bytes survive.
    if (this.#reader.digitalSignature) throw new Error('Editing a centrally signed ZIP would invalidate its signature.')
    const writer = new ZipWriter(output)
    let ordinal = 0
    await writer.appendZip(this.#source!, {readerOptions, filter: () => !changes.has(ordinal++)})
    for (const [index, change] of changes) {
      if (change.remove) continue
      const entry = entries[index]!.source as Entry
      if (change.bytes !== undefined && entry.encrypted) throw new Error('Replacing an encrypted ZIP member requires explicit re-encryption support.')
      const bytes = change.bytes ?? (entry.directory ? new Uint8Array() : await entry.getData!(new Uint8ArrayWriter(), {passThrough: true, strictness: 'strict', checkOverlappingEntry: true}))
      // The vendor's entry option owns metadata for rewritten records. Manual
      // projections lose Unix modes, unknown extras and encryption parameters.
      // A directory has no compressed member stream. Enabling passthrough for
      // it asks the vendor for absent file-size/compression metadata.
      await writer.add(change.name ?? entry.filename, entry.directory ? undefined : new Uint8ArrayReader(bytes),
        {entry, passThrough: !entry.directory && change.bytes === undefined})
    }
    for (const entry of additions) await writer.add(entry.name, new Uint8ArrayReader(entry.bytes))
    await writer.close(this.#reader.comment)
    if (writer.warnings?.length) throw new Error('The ZIP writer could not preserve the requested encoding or metadata.')
  }
  async close() {this.#source = undefined; await this.#reader.close()}
}
