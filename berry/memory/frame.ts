import { Address, type MemoryDomain } from "./address.ts"

/** CRC-32 (IEEE 802.3), table-driven — the frame's own check, spelled here
 * so the memory layer stays a pure algebra over bytes and one hash. */
const CRC_TABLE = new Uint32Array(256).map((_, n) => {
  let c = n
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})
export const crc32 = (bytes: Uint8Array): number => {
  let c = 0xffffffff
  for (let at = 0; at < bytes.length; at += 1) c = (CRC_TABLE[(c ^ (bytes[at] as number)) & 0xff] as number) ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

/**
 * THE FRAME: the one byte form of a memory entry wherever entries travel or
 * rest — a segment of the record on disk, a Bundle on the wire, an archive.
 *
 *   u32 length ‖ u32 crc32 ‖ u8 domain ‖ u8 encoding ‖ multihash ‖ body
 *
 * The CRC covers everything after itself and catches a torn or garbage
 * tail cheaply (the Kafka/RocksDB lesson); the multihash — code 0x12
 * sha2-256, length 0x20, digest — names the entry so an index is rebuilt by
 * reading headers alone, and so a later hash is a rewrite, not a retrofit;
 * the encoding byte lets a body rest compressed while `read(address)` still
 * answers the exact canonical bytes. Identity stays sha256 over the
 * canonical bytes with the domain tag: the frame carries it, never defines
 * it.
 */
export const SHA256_CODE = 0x12
export const SHA256_BYTES = 0x20
export const FRAME_HEADER_BYTES = 4 + 4 + 1 + 1 + 2 + SHA256_BYTES

export const RAW = 0
/** zstd, with the dictionary the enclosing epoch names. */
export const ZSTD = 1

const DOMAIN_BYTE: Readonly<Record<MemoryDomain, number>> = { blob: 0, block: 1 }
const DOMAIN_OF: readonly MemoryDomain[] = ["blob", "block"]

export type Frame = Readonly<{ domain: MemoryDomain; encoding: number; digest: Uint8Array; body: Uint8Array }>
export type FrameHeader = Readonly<{ length: number; crc: number; domain: MemoryDomain; encoding: number; digest: Uint8Array }>

export const digestOf = (address: Address): Uint8Array => Uint8Array.from(Buffer.from(address.digest, "hex"))
export const addressOf = (digest: Uint8Array): Address => Address.parse(`sha256:${Buffer.from(digest).toString("hex")}`)

const view = (bytes: Uint8Array): DataView => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
/** A plain Uint8Array copy, never a Buffer view: the witness law pins the prototype. */
const copy = (bytes: Uint8Array, from: number, to: number): Uint8Array => Uint8Array.prototype.slice.call(bytes, from, to)

export const encodeFrame = (frame: Frame): Uint8Array => {
  if (frame.digest.length !== SHA256_BYTES) throw new Error("frame digest must be 32 bytes")
  if (!Number.isSafeInteger(frame.encoding) || frame.encoding < 0 || frame.encoding > 255) throw new Error("frame encoding must be one byte")
  const out = new Uint8Array(FRAME_HEADER_BYTES + frame.body.length)
  const header = view(out)
  header.setUint32(0, frame.body.length)
  out[8] = DOMAIN_BYTE[frame.domain]
  out[9] = frame.encoding
  out[10] = SHA256_CODE
  out[11] = SHA256_BYTES
  out.set(frame.digest, 12)
  out.set(frame.body, FRAME_HEADER_BYTES)
  header.setUint32(4, crc32(out.subarray(8)))
  return out
}

/** The header at `at`, or undefined when the bytes end before one stands. */
export const readFrameHeader = (bytes: Uint8Array, at: number): FrameHeader | undefined => {
  if (at + FRAME_HEADER_BYTES > bytes.length) return undefined
  const header = view(bytes.subarray(at, at + FRAME_HEADER_BYTES))
  const domain = DOMAIN_OF[bytes[at + 8] as number]
  if (domain === undefined) throw new Error("frame names an unknown domain")
  if (bytes[at + 10] !== SHA256_CODE || bytes[at + 11] !== SHA256_BYTES) throw new Error("frame names an unknown hash")
  return { length: header.getUint32(0), crc: header.getUint32(4), domain, encoding: bytes[at + 9] as number, digest: copy(bytes, at + 12, at + 12 + SHA256_BYTES) }
}

/** One frame at `at`, verified by its CRC; undefined when the bytes end
 * before the frame does (a torn tail), thrown when the bytes lie. */
export const readFrame = (bytes: Uint8Array, at: number): Readonly<{ frame: Frame; next: number }> | undefined => {
  const header = readFrameHeader(bytes, at)
  if (header === undefined) return undefined
  const next = at + FRAME_HEADER_BYTES + header.length
  if (next > bytes.length) return undefined
  if (crc32(bytes.subarray(at + 8, next)) !== header.crc) throw new Error("frame checksum does not match its bytes")
  return { frame: { domain: header.domain, encoding: header.encoding, digest: header.digest, body: copy(bytes, at + FRAME_HEADER_BYTES, next) }, next }
}
