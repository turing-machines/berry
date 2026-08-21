import { createHash } from "node:crypto"

/**
 * Addresses and THE ONE SERIALIZER (§2.1, §11).
 *
 * An address is the output of a write: `sha256:<64 hex>` — self-describing,
 * so the endpoint to a future algorithm stays open. Case has two readers: a
 * RECORD writes addresses canonically or it is not a record
 * (isCanonicalAddress); MODEL-WRITTEN text restores wrong case and leaves
 * prose alone (parseAddress).
 *
 * The canonical serializer is single: sorted keys, no whitespace, UTF-8.
 * The log, closures and identity all ride it — a second framing of durable
 * bytes does not exist (§12.8).
 */

export type Hash = string & { readonly __mint: "tape" }

export type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json }

/** The json-record test, stated once: a record value is an object — never
 * null, never an array. Every tolerant reader narrows through here,
 * whatever the wire handed it — hence the unknown. */
export const isJsonRecord = (value: unknown): value is { readonly [key: string]: Json } =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const STRICT = /^sha256:[0-9a-f]{64}$/
/** What model-written text may mean as an address: the dress optional,
 * the case free — one relaxed notation beside the one strict one. */
const SPELLED = /^(?:sha256:)?([0-9a-fA-F]{64})$/

const utf8 = new TextEncoder()
const utf8back = new TextDecoder("utf-8", { fatal: true })

export const addressOf = (bytes: Uint8Array): Hash =>
  `sha256:${createHash("sha256").update(bytes).digest("hex")}` as Hash

/** The bare hex of an address — the one place the dress is cut: a
 * payload's file name, a wire call id, a program copy's path all write
 * the digest, and none of them learns where the prefix ends. */
export const digestOf = (hash: Hash): string => hash.slice("sha256:".length)

/** The incremental twin of addressOf — the ONE address law for payloads
 * that never stand whole in memory: update eats chunks, digest assigns the
 * same address addressOf would. */
export const addressStream = (): Readonly<{ update: (bytes: Uint8Array) => void; digest: () => Hash }> => {
  const digest = createHash("sha256")
  return {
    update: (bytes) => void digest.update(bytes),
    digest: () => `sha256:${digest.digest("hex")}` as Hash,
  }
}

/** The strict reader of a record's own addresses: a durable record writes
 * an address exactly one way — the one serializer writes lowercase hex, and
 * any other notation is not a record. Model-written text goes through
 * parseAddress instead, where wrong case restores. */
export const isCanonicalAddress = (text: unknown): text is Hash => typeof text === "string" && STRICT.test(text)

/** The reader of a model-written address: wrong case restores, and a
 * BARE 64-hex digest restores its dress too — nothing else looks like
 * one, and a live model written the hex without the prefix four faults
 * in a row. Prose stays prose. (A binding NAMED as bare 64 hex would
 * read as an address instead — the pathological name loses to the
 * unmistakable digest.) */
export const parseAddress = (text: string): Hash | undefined => {
  const digest = SPELLED.exec(text)?.[1]
  return digest === undefined ? undefined : (`sha256:${digest.toLowerCase()}` as Hash)
}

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

/** The tolerant twin of textOfBytes — world bytes speak as text only
 * when they ARE UTF-8; anything else stays bytes for the blob store, never
 * mojibake. Every sink that decides text-or-payload decides through here. */
export const textOr = (bytes: Uint8Array): string | undefined => {
  try {
    return utf8back.decode(bytes)
  } catch {
    return undefined
  }
}

/** The clip over bytes cuts by CHARACTERS, never bytes: `stream: true`
 * holds back a multibyte character the byte clip tore — a live fault clip
 * once ended in a replacement character and stated mojibake instead of
 * the content's own lead. */
export const clipChars = (bytes: Uint8Array, limit: number): string =>
  new TextDecoder("utf-8").decode(bytes.slice(0, limit), { stream: true })
