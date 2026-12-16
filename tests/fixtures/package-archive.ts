import {crc32, deflateRawSync} from 'node:zlib'
import {TarArchive} from '../../adapters/archive/tar.ts'

// Small standards-based ZIP writer for malformed-input witnesses; production
// decoding uses the shared ZIP adapter. Duplicate names and modes are intentional test inputs.
export function archive(entries: readonly Readonly<{name: string; content: string | Uint8Array; mode?: number}>[]): Uint8Array {
  const local: Buffer[] = [], central: Buffer[] = []
  let offset = 0
  for (const entry of entries) {
    const name = Buffer.from(entry.name), raw = Buffer.from(entry.content), compressed = deflateRawSync(raw)
    const header = Buffer.alloc(30)
    header.writeUInt32LE(0x04034b50); header.writeUInt16LE(20, 4); header.writeUInt16LE(0x800, 6); header.writeUInt16LE(8, 8)
    header.writeUInt32LE(crc32(raw), 14); header.writeUInt32LE(compressed.length, 18); header.writeUInt32LE(raw.length, 22); header.writeUInt16LE(name.length, 26)
    local.push(header, name, compressed)
    const record = Buffer.alloc(46)
    record.writeUInt32LE(0x02014b50); record.writeUInt16LE(0x314, 4); header.copy(record, 6, 4, 28)
    record.writeUInt32LE(((entry.mode ?? 0x81a4) << 16) >>> 0, 38); record.writeUInt32LE(offset, 42)
    central.push(record, name); offset += header.length + name.length + compressed.length
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16)
  return Buffer.concat([...local, directory, end])
}

export async function tarArchive(entries: readonly Readonly<{name: string; content: string | Uint8Array}>[]): Promise<Uint8Array> {
  const tar = new TarArchive(new Uint8Array()), chunks: Uint8Array[] = []
  try {
    await tar.write([], new Map(), entries.map(entry => ({name: entry.name, bytes: Buffer.from(entry.content)})),
      new WritableStream<Uint8Array>({write(chunk) {chunks.push(chunk)}}))
    return Buffer.concat(chunks)
  } finally {tar.close()}
}
