import {isDigest} from '../../runtime/memory/reference.ts'
import {constants, zstdCompressSync, zstdDecompressSync} from 'node:zlib'

export const blobCodec = Object.freeze({raw: 0, zstd: 1, binary: 2} as const)
const compressThreshold = 512
export const inlineThreshold = 2048

export function decodeRowJson(row: Readonly<Record<string, unknown>>, limit: number) {
  if (typeof row.payload === 'string') return row.payload
  if (row.data instanceof Uint8Array) return decodeJsonBlob(Number(row.codec), row.data, Number(row.raw_bytes), limit)
  throw new Error('Stored content is unavailable or exceeds byte limit')
}

export function digestToBytes(ref: string): Uint8Array {
  if (!isDigest(ref)) throw new Error('Invalid content reference')
  return Buffer.from(ref.slice(7), 'hex')
}

export function bytesToDigest(bytes: Uint8Array): string {
  if (bytes.byteLength !== 32) throw new Error('Invalid stored digest')
  return 'sha256:' + Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('hex')
}

export function encodeJsonBlob(json: string): Readonly<{codec: 0 | 1; rawBytes: number; data: Uint8Array}> {
  const raw = Buffer.from(json, 'utf8')
  if (raw.byteLength >= compressThreshold) {
    const compressed = zstdCompressSync(raw, {params: {[constants.ZSTD_c_compressionLevel]: 3}})
    if (compressed.byteLength < raw.byteLength) {
      return {codec: 1, rawBytes: raw.byteLength, data: compressed}
    }
  }
  return {codec: 0, rawBytes: raw.byteLength, data: raw}
}

export function decodeJsonBlob(codec: number, data: Uint8Array, rawBytes: number, byteLimit: number): string {
  if (!Number.isSafeInteger(rawBytes) || rawBytes < 0 || rawBytes > byteLimit) {
    throw new Error('Stored content is unavailable or exceeds byte limit')
  }
  if (codec === blobCodec.raw) {
    if (data.byteLength !== rawBytes) throw new Error('Stored content size mismatch')
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('utf8')
  }
  if (codec === blobCodec.zstd) {
    let out: Buffer
    try {out = zstdDecompressSync(data, {maxOutputLength: byteLimit})}
    catch {throw new Error('Corrupt stored content')}
    if (out.byteLength !== rawBytes) throw new Error('Stored content size mismatch')
    return out.toString('utf8')
  }
  throw new Error('Unsupported stored blob codec')
}
