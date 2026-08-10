import { createHash } from "node:crypto"
import type { JsonValue } from "./json.ts"
import { fault } from "./fault.ts"

export type Opaque<T, Name extends string> = T & { readonly __type: Name }

export type BlockId = Opaque<string, "BlockId">
export type BlobId = Opaque<string, "BlobId">
export type Bytes = Uint8Array

/**
 * What a BlockId hashes (§4.5): the block domain tag, codec version, type,
 * payload, provenance and ordered parents. Structural strings here — the
 * branded callers assign into it, and the codec stays cycle-free of Block.
 */
export type BlockPreimage = Readonly<{
  type: string
  payload: JsonValue
  provenance: Readonly<{ kind: string; data: JsonValue }>
  parents: readonly string[]
}>

const MAX_DEPTH = 128

const utf8 = new TextEncoder()

/**
 * §2.3: canonical key order is Unicode code-point order — identical to
 * UTF-8 byte order, so a non-JS reimplementation mints the same IDs.
 * The host's default string sort compares UTF-16 code units, which
 * disagrees above U+FFFF: an astral key's lead surrogate (0xD800-0xDBFF)
 * sorts below U+E000-U+FFFF keys though its code point is higher.
 */
const compareCodePoints = (a: string, b: string): number => {
  let i = 0
  while (i < a.length && i < b.length) {
    const ca = a.codePointAt(i) as number
    const cb = b.codePointAt(i) as number
    if (ca !== cb) return ca - cb
    i += ca > 0xffff ? 2 : 1
  }
  return a.length - b.length
}

/**
 * The one canonical JSON codec (§2.3): finite numbers only, one number
 * encoding, one object-key order; host iteration never affects an ID. Its
 * version bounds the maximum encoded block size — larger payloads are blobs.
 * Only this codec mints IDs (§2.2); domain and codec-version tags live in
 * the hashed preimage, never in the digest text (§2.1).
 *
 * The class is not exported: `CODEC` is the single instance, so a second
 * serializer is unrepresentable.
 */
class CanonicalCodec {
  readonly version = 1
  readonly maxEncodedBlockBytes = 262_144

  /** Canonical text: no whitespace, keys sorted by Unicode code point
   * (UTF-8 byte order). */
  text(value: JsonValue): string {
    return this.encode(value, 0, "$")
  }

  bytes(value: JsonValue): Bytes {
    return utf8.encode(this.text(value))
  }

  /** Byte length of the canonical block encoding measured for §2.3. */
  encodedBlockSize(preimage: BlockPreimage): number {
    return this.bytes(this.blockEnvelope(preimage)).byteLength
  }

  blockId(preimage: BlockPreimage): BlockId {
    return this.digest(this.bytes(this.blockEnvelope(preimage))) as BlockId
  }

  blobId(bytes: Bytes): BlobId {
    return this.digest(utf8.encode(`berry:blob:${this.version}\n`), bytes) as BlobId
  }

  private blockEnvelope(preimage: BlockPreimage): JsonValue {
    return {
      domain: "berry:block",
      v: this.version,
      type: preimage.type,
      payload: preimage.payload,
      provenance: { kind: preimage.provenance.kind, data: preimage.provenance.data },
      parents: preimage.parents,
    }
  }

  private digest(...chunks: readonly Bytes[]): string {
    const hash = createHash("sha256")
    for (const chunk of chunks) hash.update(chunk)
    return `sha256:${hash.digest("hex")}`
  }

  private encode(value: JsonValue, depth: number, path: string): string {
    if (depth > MAX_DEPTH) throw fault("codec_depth_exceeded", { max: MAX_DEPTH, path })
    if (value === null) return "null"
    switch (typeof value) {
      case "boolean":
        return value ? "true" : "false"
      case "number":
        if (!Number.isFinite(value)) throw fault("codec_number_not_finite", { path, observed: String(value) })
        return JSON.stringify(value)
      case "string":
        return JSON.stringify(value)
      case "object":
        break
      default:
        throw fault("codec_value_not_json", { path, observed: typeof value })
    }
    if (Array.isArray(value)) {
      return "[" + value.map((item, i) => this.encode(item, depth + 1, `${path}[${i}]`)).join(",") + "]"
    }
    const record = value as Readonly<{ [key: string]: JsonValue }>
    const keys = Object.keys(record).sort(compareCodePoints)
    const members: string[] = []
    for (const key of keys) {
      const member = record[key]
      if (member === undefined) throw fault("codec_value_not_json", { path: `${path}.${key}`, observed: "undefined" })
      members.push(JSON.stringify(key) + ":" + this.encode(member, depth + 1, `${path}.${key}`))
    }
    return "{" + members.join(",") + "}"
  }
}

export const CODEC = new CanonicalCodec()

/**
 * Digest text form (§2.1): `sha256:<64 lowercase hex>`. The carrying field
 * defines a digest's role; parsing validates the encoding (§2.2).
 */
const DIGEST_TEXT = /^sha256:[0-9a-f]{64}$/
const BARE_HEX = /^[0-9a-f]{64}$/

const DIGEST_SHAPE = "sha256:<64 lowercase hex>"

const parseDigest = (text: string, code: string): string => {
  if (typeof text !== "string" || !DIGEST_TEXT.test(text)) {
    throw fault(code, { expected: DIGEST_SHAPE, observed: typeof text === "string" ? text.slice(0, 80) : typeof text })
  }
  return text
}

export const blockIdFromText = (text: string): BlockId => parseDigest(text, "block_id_invalid") as BlockId

export const blobIdFromText = (text: string): BlobId => parseDigest(text, "blob_id_invalid") as BlobId

/**
 * Enumerated charitable reading (§17 Priors 2): a bare 64-hex digest
 * restores its `sha256:` tag. Anything else undisambiguated is refused by
 * the caller. Returns the canonical text plus whether the reading applied.
 */
export const readDigestText = (text: string): Readonly<{ text: string; restored: boolean }> | undefined => {
  if (DIGEST_TEXT.test(text)) return { text, restored: false }
  if (BARE_HEX.test(text)) return { text: `sha256:${text}`, restored: true }
  return undefined
}
