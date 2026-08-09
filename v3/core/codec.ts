import { createHash } from "node:crypto"
import type { JsonValue } from "./json.ts"
import { fault } from "./fault.ts"

/**
 * The one versioned canonical codec (ARCHITECTURE §3, law 1). It validates,
 * hashes, sizes, stores, imports and exports blocks; there is no second
 * serializer. Canonical form: no whitespace, object keys sorted by UTF-16
 * code units, one ECMAScript number encoding, finite numbers only.
 */
export const CODEC_VERSION = 1

/** Maximum canonical encoded block size for this codec version (§3 law 6). */
export const MAX_ENCODED_BLOCK_BYTES = 262_144

export type Opaque<T, Name extends string> = T & { readonly __type: Name }

export type BlockId = Opaque<string, "BlockId">
export type BlobId = Opaque<string, "BlobId">
export type Bytes = Uint8Array

const MAX_DEPTH = 128

const encodeValue = (value: JsonValue, depth: number, path: string): string => {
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
    return "[" + value.map((item, i) => encodeValue(item, depth + 1, `${path}[${i}]`)).join(",") + "]"
  }
  const record = value as Readonly<{ [key: string]: JsonValue }>
  const keys = Object.keys(record).sort()
  const members: string[] = []
  for (const key of keys) {
    const member = record[key]
    if (member === undefined) throw fault("codec_value_not_json", { path: `${path}.${key}`, observed: "undefined" })
    members.push(JSON.stringify(key) + ":" + encodeValue(member, depth + 1, `${path}.${key}`))
  }
  return "{" + members.join(",") + "}"
}

export const canonicalJsonText = (value: JsonValue): string => encodeValue(value, 0, "$")

const utf8 = new TextEncoder()

export const canonicalJsonBytes = (value: JsonValue): Bytes => utf8.encode(canonicalJsonText(value))

export const sha256Hex = (...chunks: readonly Bytes[]): string => {
  const hash = createHash("sha256")
  for (const chunk of chunks) hash.update(chunk)
  return hash.digest("hex")
}

/**
 * Canonical digest text: `sha256:<64 lowercase hex>` (§3). The block/blob
 * domain split lives in the hashed preimage, never in the text; the field
 * carrying a digest defines its role.
 */
const DIGEST_TEXT = /^sha256:[0-9a-f]{64}$/
const BARE_HEX = /^[0-9a-f]{64}$/

export const DIGEST_SHAPE = "sha256:<64 lowercase hex>"

const parseDigest = (text: string, code: string): string => {
  if (typeof text !== "string" || !DIGEST_TEXT.test(text)) {
    throw fault(code, { expected: DIGEST_SHAPE, observed: typeof text === "string" ? text.slice(0, 80) : typeof text })
  }
  return text
}

export const blockIdFromText = (text: string): BlockId => parseDigest(text, "block_id_invalid") as BlockId

export const blobIdFromText = (text: string): BlobId => parseDigest(text, "blob_id_invalid") as BlobId

/**
 * Charitable digest reader for model-authored addresses (§3, §13 Priors
 * first): a bare 64-hex digest restores its `sha256:` tag. Returns the
 * canonical text plus the applied reading, or undefined when the input is
 * not a digest in any enumerated shape.
 */
export const readDigestText = (
  text: string,
): Readonly<{ digest: string; reading?: string }> | undefined => {
  const trimmed = text.trim()
  if (DIGEST_TEXT.test(trimmed)) return { digest: trimmed }
  if (BARE_HEX.test(trimmed)) {
    return { digest: `sha256:${trimmed}`, reading: "restored sha256: tag on bare 64-hex digest" }
  }
  return undefined
}

const BLOCK_DOMAIN = "berry:block"
const BLOB_DOMAIN_PREFIX = utf8.encode(`berry:blob:${CODEC_VERSION}:`)

export type BlockPreimage = Readonly<{
  type: string
  payload: JsonValue
  provenance: Readonly<{ kind: string; data: JsonValue }>
  parents: readonly string[]
}>

const blockPreimageValue = (record: BlockPreimage): JsonValue => [
  BLOCK_DOMAIN,
  CODEC_VERSION,
  record.type,
  record.payload,
  { data: record.provenance.data, kind: record.provenance.kind },
  record.parents,
]

/** BlockId law (§3 law 5): hash of the one canonical encoding of the domain
 * tag, codec version, type, payload, provenance and ordered parents. */
export const blockIdFor = (record: BlockPreimage): BlockId =>
  `sha256:${sha256Hex(canonicalJsonBytes(blockPreimageValue(record)))}` as BlockId

/** Canonical encoded size used by the codec-version size admission (§3 law 6). */
export const encodedBlockSize = (record: BlockPreimage): number =>
  canonicalJsonBytes(blockPreimageValue(record)).byteLength

/** BlobId law (§3 law 5): hash of the blob domain tag, codec version and bytes. */
export const blobIdForBytes = (bytes: Bytes): BlobId =>
  `sha256:${sha256Hex(BLOB_DOMAIN_PREFIX, bytes)}` as BlobId
