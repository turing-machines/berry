import { createHash } from "node:crypto"

/**
 * Hashes and THE ONE SERIALIZER.
 *
 * A hash is the name the tape gives a write: `sha256:<64 hex>` — the
 * content's digest, self-describing, so the road to a future algorithm
 * stays open. A RECORD writes hashes canonically or it is not a record
 * (isHash) — the one strict reader; how the model spells one — the
 * ADDRESS it reads and writes, `#` and twelve hex of the digest — is the
 * processor's business (the address table), not the medium's.
 *
 * THE DOMAINS (D1, I2 — RFC 9162 §2.1.1): two kinds of bytes stand under
 * the hash law — a LEAF (raw payload bytes) and a RECORD (canonical
 * record bytes) — and each is hashed under its own first byte, so the
 * bytes of one kind can never carry the name of the other (a leaf that
 * happens to spell a record is not that record): the encoding is
 * injective across kinds, second-preimage resistant between them. The
 * tag rides the hash input alone; the notation of an address is one.
 *
 * The canonical serializer is single: sorted keys, no whitespace, UTF-8.
 * The log, closures and identity all ride it — a second framing of durable
 * bytes does not exist.
 */

export type Hash = string & { readonly __brand: "hash" }

export type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json }

/** The json-record test, stated once: a record value is an object — never
 * null, never an array. Every tolerant reader narrows through here,
 * whatever the wire handed it — hence the unknown. */
export const isJsonRecord = (value: unknown): value is { readonly [key: string]: Json } =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const STRICT = /^sha256:[0-9a-f]{64}$/

const utf8 = new TextEncoder()
const utf8back = new TextDecoder("utf-8", { fatal: true })

/** The kind of bytes a hash names. */
export type Domain = "leaf" | "record"

const DOMAIN_TAG: Readonly<{ [domain in Domain]: Uint8Array }> = { leaf: new Uint8Array([0x00]), record: new Uint8Array([0x01]) }

export const hashOf = (domain: Domain, bytes: Uint8Array): Hash =>
  `sha256:${createHash("sha256").update(DOMAIN_TAG[domain]).update(bytes).digest("hex")}` as Hash

/** The bare hex of a hash — the one place the dress is cut: a leaf's
 * file name writes the digest and never learns where the prefix ends. */
export const digestOf = (hash: Hash): string => hash.slice("sha256:".length)

/** The strict reader of a record's own hashes: a durable record writes a
 * hash exactly one way — the one serializer writes lowercase hex, and any
 * other notation is not a record. */
export const isHash = (text: unknown): text is Hash => typeof text === "string" && STRICT.test(text)

export const canonicalText = (value: Json): string => {
  if (value === null || typeof value === "boolean" || typeof value === "string") return JSON.stringify(value)
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("canonical: non-finite number")
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) return `[${value.map((held) => canonicalText(held)).join(",")}]`
  const object = value as { readonly [key: string]: Json }
  const keys = Object.keys(object).sort()
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalText(object[key] as Json)}`).join(",")}}`
}

export const canonicalBytes = (value: Json): Uint8Array => utf8.encode(canonicalText(value))

export const textOfBytes = (bytes: Uint8Array): string => utf8back.decode(bytes)
