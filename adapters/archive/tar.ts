import {extract, pack, type Header as VendorHeader} from 'tar-stream'
import {archiveLimits, type ArchiveReader, type ArchiveMember, type ArchiveChange, type ArchiveAddition} from './contract.ts'

type Header = VendorHeader & {byteOffset: number; pax?: Record<string, string>}

export class TarArchive implements ArchiveReader {
  #bytes: Uint8Array | undefined
  constructor(bytes: Uint8Array) {this.#bytes = bytes}
  async *entries(): AsyncIterable<ArchiveMember> {
    const bytes = this.#bytes!
    const parser = extract()
    parser.end(bytes)
    try {
      for await (const stream of parser) {
        const header = stream.header as Header
        if (!Number.isSafeInteger(header.byteOffset + header.size!) || header.byteOffset + header.size! > bytes.length)
          throw new Error('The archive contains a truncated file.')
        // Sparse PAX members are encoded extents, not the logical file bytes.
        // Do not pass those extents, hard links or devices to the file viewer.
        const sparse = Object.keys(header.pax ?? {}).some(key => /sparse/i.test(key))
        const kind = header.type === 'directory' ? 'directory' : header.type === 'link' || header.type === 'symlink' ? 'link'
          : header.type === 'file' && !sparse ? 'file' : 'special'
        yield {name: header.name, bytes: header.size!, kind, encrypted: false, source: header}
        for await (const _chunk of stream) { /* Drain the vendor parser without copying member data. */ }
      }
    } finally {parser.destroy()}
  }
  async read(entry: ArchiveMember, output: WritableStream<Uint8Array>) {
    const header = entry.source as Header
    const writer = output.getWriter()
    try {await writer.write(this.#bytes!.subarray(header.byteOffset, header.byteOffset + entry.bytes!)); await writer.close()}
    finally {writer.releaseLock()}
  }
  async write(entries: readonly ArchiveMember[], changes: ReadonlyMap<number, ArchiveChange>, additions: readonly ArchiveAddition[],
    output: WritableStream<Uint8Array>) {
    const encoder = pack(), writer = output.getWriter()
    // Start draining before adding members: tar-stream uses backpressure.
    // One bounded sink counts headers and padding as well as member content.
    const drained = (async () => {
      try {for await (const chunk of encoder) await writer.write(chunk as Uint8Array); await writer.close()}
      finally {writer.releaseLock()}
    })()
    void drained.catch(error => encoder.destroy(error as Error))
    let total = 0
    const add = async (header: Parameters<typeof encoder.entry>[0], bytes: Uint8Array) => {
      total += bytes.length
      if (total > archiveLimits.bytes) throw new Error('Rewriting a TAR exceeds the 64 MiB content allowance.')
      await new Promise<void>((resolve, reject) => encoder.entry(header, bytes, error => error ? reject(error) : resolve()))
    }
    try {
      for (const [index, entry] of entries.entries()) {
        const change = changes.get(index)
        if (change?.remove) continue
        const header = entry.source as Header
        // Sparse encodings have a logical size and encoded extents. The vendor
        // packer does not preserve them through this ordinary member API.
        if (Object.keys(header.pax ?? {}).some(key => /sparse/i.test(key)))
          throw new Error('TAR sparse entries cannot be preserved by this writer.')
        // tar-stream treats mode 0 as missing and substitutes 0644/0755.
        // Rewriting another entry cannot silently broaden these permissions.
        if (header.mode === 0) throw new Error('TAR zero-permission entries cannot be preserved by this writer.')
        const bytes = change?.bytes ?? this.#bytes!.subarray(header.byteOffset, header.byteOffset + entry.bytes!)
        const next = {...header, name: change?.name ?? header.name, size: bytes.length,
          ...header.pax ? {pax: {...header.pax,
            ...change?.name === undefined || !('path' in header.pax) ? {} : {path: change.name},
            ...change?.bytes === undefined || !('size' in header.pax) ? {} : {size: String(bytes.length)}}} : {}}
        await add(next, bytes)
      }
      for (const entry of additions) await add({name: entry.name, size: entry.bytes.length, type: 'file', mode: 0o644}, entry.bytes)
      encoder.finalize()
      await drained
    } catch (error) {
      encoder.destroy(error as Error)
      await drained.catch(() => {})
      throw error
    }
  }
  close() {this.#bytes = undefined}
}
