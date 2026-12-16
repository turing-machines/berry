import initialize from '@berry/libarchive'
import {archiveLimits, type ArchiveReader, type ArchiveMember, type ArchiveChange, type ArchiveAddition} from './contract.ts'

const filters: Readonly<Record<string, number>> = {bzip2: 2, xz: 6, zstd: 14}
type Module = Awaited<ReturnType<typeof initialize>>
type Reader = {module: Module; archive: number; slot: number; buffer: number}

// The vendor parses archive bytes. Archive owns admission and output limits;
// the invoking worker owns cancellation. Native status codes are never collapsed
// into EOF, and every selected file is addressed by ordinal, never by path.
export class Libarchive implements ArchiveReader {
  #bytes: Uint8Array | undefined
  #length: number
  #format: string
  #name: string | undefined
  #engine: Promise<{module: Module; input: number}> | undefined
  constructor(bytes: Uint8Array, format: string, name?: string) {
    this.#bytes = bytes
    this.#length = bytes.length
    this.#format = format
    this.#name = name
  }
  async #ready() {
    return this.#engine ??= initialize().then(module => {
      // Conversion uses this WASM instance's UTF-8 locale, never the host's
      // locale. Otherwise valid Unicode directory names become vendor warnings.
      if (!module.ccall('setlocale', 'string', ['number', 'string'], [0, 'C.UTF-8'])) throw new Error('The archive decoder cannot initialize Unicode names.')
      const input = module._malloc(this.#length || 1)
      if (!input) throw new Error('The archive exceeds the decoder memory allowance.')
      module.HEAPU8.set(this.#bytes!, input)
      this.#bytes = undefined
      return {module, input}
    })
  }
  #check(reader: Pick<Reader, 'module' | 'archive'>, status: number) {
    const error = reader.module._archive_error_string(reader.archive)
    // RAW/EMPTY bidding may return success after a decompressor error. Check
    // its retained diagnostic before the next header can clear it; malformed
    // streams must never become successful empty files.
    if (status === 0 && !error) return
    throw new Error(error ? reader.module.UTF8ToString(error) : 'The archive is malformed or unsupported.')
  }
  async #open() {
    const {module, input} = await this.#ready()
    const reader = {module, archive: module._archive_read_new(), slot: module._malloc(4), buffer: module._malloc(65536)}
    try {
      if (!reader.archive || !reader.slot || !reader.buffer) throw new Error('The archive exceeds the decoder memory allowance.')
      const a = reader.archive
      // Register only the declared family. support_format_all would let an
      // embedded signature select another parser and change file identity.
      if (this.#format === 'rar') {
        this.#check(reader, module._archive_read_support_format_rar(a))
        this.#check(reader, module._archive_read_support_format_rar5(a))
      } else if (this.#format === '7zip') this.#check(reader, module._archive_read_support_format_7zip(a))
      else {
        this.#check(reader, module._archive_read_support_format_raw(a))
        this.#check(reader, module._archive_read_support_format_empty(a))
        // Auto-detection can recursively decompress several layers. One operation
        // opens exactly one layer; its member is another explicit file operand.
        this.#check(reader, module._archive_read_append_filter(a, filters[this.#format]!))
      }
      this.#check(reader, module._archive_read_open_memory(a, input, this.#length))
      return reader
    } catch (error) {
      this.#free(reader)
      throw error
    }
  }
  #free({module, archive, slot, buffer}: Reader) {
    if (archive) module._archive_read_free(archive)
    module._free(slot)
    module._free(buffer)
  }
  #next(reader: Reader) {
    const {module, archive, slot} = reader
    const status = module._archive_read_next_header(archive, slot)
    this.#check(reader, status === 1 ? 0 : status)
    if (status === 1) return undefined // ARCHIVE_EOF is the only successful end.
    const pointer = module.HEAPU32[slot / 4]
    if (!pointer) throw new Error('The archive contains an invalid entry.')
    return pointer
  }
  async *entries(): AsyncIterable<ArchiveMember> {
    // Compressed streams have no directory or trustworthy declared output size.
    // Listing one must not decompress its body outside Archive's output bound.
    if (filters[this.#format]) {
      yield {name: this.#name!, kind: 'file', encrypted: false, source: 0}
      return
    }
    const reader = await this.#open(), m = reader.module
    try {
      let source = 0
      for (let pointer; (pointer = this.#next(reader)) !== undefined;) {
        const pathname = m._archive_entry_pathname_utf8(pointer)
        if (!pathname) throw new Error('The archive contains a file name that cannot be decoded.')
        if (m._archive_entry_is_encrypted(pointer)) throw new Error('Encrypted RAR and 7z archives are not supported.')
        const type = m._archive_entry_filetype(pointer)
        const link = m._archive_entry_hardlink_utf8(pointer) || m._archive_entry_symlink_utf8(pointer)
        const kind = link || type === 0xa000 ? 'link' : type === 0x4000 ? 'directory'
          : type === 0x8000 && !m._archive_entry_sparse_count(pointer) ? 'file' : 'special'
        yield {name: m.UTF8ToString(pathname), ...m._archive_entry_size_is_set(pointer) ? {bytes: Number(m._archive_entry_size(pointer))} : {},
          kind, encrypted: false, source: source++}
        this.#check(reader, m._archive_read_data_skip(reader.archive))
      }
      this.#check(reader, m._archive_read_close(reader.archive))
    } finally {this.#free(reader)}
  }
  async read(entry: ArchiveMember, output: WritableStream<Uint8Array>) {
    const reader = await this.#open(), m = reader.module, writer = output.getWriter()
    try {
      let pointer
      for (let index = 0; index <= (entry.source as number); index++) {
        pointer = this.#next(reader)
        if (pointer === undefined) {
          if (filters[this.#format] && index === 0) break // A validated empty compressed stream.
          throw new Error('The archive entry is unavailable.')
        }
        if (index !== entry.source) this.#check(reader, m._archive_read_data_skip(reader.archive))
      }
      while (pointer !== undefined) {
        const length = m._archive_read_data(reader.archive, reader.buffer, 65536)
        this.#check(reader, length < 0 ? length : 0)
        if (length === 0) break
        // Copy each bounded chunk before awaiting the shared output owner;
        // native decoder buffers and WASM memory views can change on the next call.
        await writer.write(m.HEAPU8.slice(reader.buffer, reader.buffer + length))
      }
      if (filters[this.#format]) {
        // An empty stream already reached EOF above. EOF is terminal in the
        // native reader; asking for another header would invalidate valid input.
        if (pointer !== undefined && this.#next(reader) !== undefined || m._archive_filter_bytes(reader.archive, -1) !== BigInt(this.#length))
          throw new Error('The compressed stream contains unread trailing data.')
      }
      this.#check(reader, m._archive_read_close(reader.archive))
      await writer.close()
    } finally {
      writer.releaseLock()
      this.#free(reader)
    }
  }
  async write(entries: readonly ArchiveMember[], changes: ReadonlyMap<number, ArchiveChange>, additions: readonly ArchiveAddition[],
    output: WritableStream<Uint8Array>) {
    if (this.#format === 'rar') throw new Error('The vendor supports RAR reading, not RAR writing.')
    const raw = filters[this.#format] !== undefined
    const replacement = changes.get(0)
    if (raw && (additions.length || changes.size !== 1 || !replacement?.bytes || replacement.remove || replacement.name !== undefined))
      throw new Error('A compressed stream edit must replace its one member; its name comes from the outer filename.')
    const {module: m} = await this.#ready()
    const encoder = {module: m, archive: m._archive_write_new()}
    const buffer = m._malloc(archiveLimits.bytes), used = m._malloc(4), chunk = m._malloc(65536)
    const writer = output.getWriter()
    let decoded = 0
    const data = (bytes: Uint8Array) => {
      decoded += bytes.length
      if (decoded > archiveLimits.bytes) throw new Error('Rewriting this archive exceeds the 64 MiB decoded content allowance.')
      for (let at = 0; at < bytes.length; at += 65536) {
        const part = bytes.subarray(at, at + 65536)
        m.HEAPU8.set(part, chunk)
        const written = m._archive_write_data(encoder.archive, chunk, part.length)
        this.#check(encoder, written < 0 ? written : 0)
        if (written !== part.length) throw new Error('The archive writer did not accept the complete member content.')
      }
    }
    const add = (entry: ArchiveAddition) => {
      const pointer = m._archive_entry_new()
      if (!pointer) throw new Error('The archive exceeds the encoder memory allowance.')
      try {
        m.ccall('archive_entry_set_pathname_utf8', null, ['number', 'string'], [pointer, entry.name])
        m._archive_entry_set_size(pointer, BigInt(entry.bytes.length))
        m._archive_entry_set_filetype(pointer, 0x8000)
        m._archive_entry_set_perm(pointer, 0o644)
        this.#check(encoder, m._archive_write_header(encoder.archive, pointer))
        data(entry.bytes)
        this.#check(encoder, m._archive_write_finish_entry(encoder.archive))
      } finally {m._archive_entry_free(pointer)}
    }
    try {
      if (!encoder.archive || !buffer || !used || !chunk) throw new Error('The archive exceeds the encoder memory allowance.')
      this.#check(encoder, raw ? m._archive_write_set_format_raw(encoder.archive) : m._archive_write_set_format_7zip(encoder.archive))
      if (raw) {
        const filter = this.#format === 'bzip2' ? m._archive_write_add_filter_bzip2
          : this.#format === 'xz' ? m._archive_write_add_filter_xz : m._archive_write_add_filter_zstd
        this.#check(encoder, filter(encoder.archive))
      }
      this.#check(encoder, m._archive_write_open_memory(encoder.archive, buffer, archiveLimits.bytes, used))
      if (raw) add({name: this.#name!, bytes: replacement!.bytes!})
      else {
        const reader = await this.#open()
        try {
          let index = 0
          for (let pointer; (pointer = this.#next(reader)) !== undefined; index++) {
            const change = changes.get(index)
            if (change?.remove) {this.#check(reader, m._archive_read_data_skip(reader.archive)); continue}
            const entry = entries[index]!
            if (entry.kind === 'special') throw new Error('Special 7z entries cannot be preserved by this writer.')
            // Clone the native entry rather than projecting a subset of its
            // metadata into a second Berry header representation.
            const header = m._archive_entry_clone(pointer)
            if (!header) throw new Error('The archive exceeds the encoder memory allowance.')
            try {
              if (change?.name !== undefined) m.ccall('archive_entry_set_pathname_utf8', null, ['number', 'string'], [header, change.name])
              if (change?.bytes !== undefined) m._archive_entry_set_size(header, BigInt(change.bytes.length))
              this.#check(encoder, m._archive_write_header(encoder.archive, header))
              // libarchive writes symlink targets from the cloned header. Their
              // encoded body is not a second file stream to submit to the writer.
              if (entry.kind !== 'file') this.#check(reader, m._archive_read_data_skip(reader.archive))
              else if (change?.bytes !== undefined) {data(change.bytes); this.#check(reader, m._archive_read_data_skip(reader.archive))}
              else {
                for (;;) {
                  const length = m._archive_read_data(reader.archive, reader.buffer, 65536)
                  this.#check(reader, length < 0 ? length : 0)
                  if (!length) break
                  data(m.HEAPU8.slice(reader.buffer, reader.buffer + length))
                }
              }
              this.#check(encoder, m._archive_write_finish_entry(encoder.archive))
            } finally {m._archive_entry_free(header)}
          }
          this.#check(reader, m._archive_read_close(reader.archive))
        } finally {this.#free(reader)}
        for (const entry of additions) add(entry)
      }
      this.#check(encoder, m._archive_write_close(encoder.archive))
      const length = m.HEAPU32[used / 4]
      if (!length || length > archiveLimits.bytes) throw new Error('The archive writer returned invalid output bytes.')
      for (let at = 0; at < length; at += 65536) await writer.write(m.HEAPU8.slice(buffer + at, buffer + Math.min(at + 65536, length)))
      await writer.close()
    } finally {
      if (encoder.archive) m._archive_write_free(encoder.archive)
      m._free(buffer); m._free(used); m._free(chunk)
      writer.releaseLock()
    }
  }
  async close() {
    if (this.#engine) {
      const {module, input} = await this.#engine
      module._free(input)
    }
    this.#engine = undefined
    this.#bytes = undefined
  }
}
