import { createPublicKey, sign as hostSign } from "node:crypto"
import { verify as hostVerify } from "node:crypto"
import type { KeyObject } from "node:crypto"
import type { JsonValue } from "./json.ts"
import { isJsonObject } from "./json.ts"
import { fault } from "./fault.ts"
import type { BlockId } from "./codec.ts"
import { blockIdFromText, utf8 } from "./codec.ts"

/**
 * The one canonical signature value (§15 sys_sign): `{ over, alg, key,
 * sig }` — `over` the domain-tagged pinned BlockId the attestation key
 * signed, `key` the public part, `sig` the signature. Because a BlockId
 * hashes its parents, one signature over a tip attests the entire
 * trajectory beneath it — one seal over a bundle's root seals the whole
 * closure. There is no signature block type: a foreign signature
 * arrives as ordinary content carrying this same value, and ONE pure
 * reader verifies it wherever it stands — settlement before commit, the
 * outward door at its threshold, any later reader over the record.
 */
export type SignatureValue = Readonly<{
  over: BlockId
  alg: "ed25519"
  key: string
  sig: string
}>

/** The attestation discipline's preimage: the domain-tagged BlockId
 * (§2.1 — domain tags live in the signed bytes, never in the text). */
const SIGN_DOMAIN = "berry:sign:1\n"

const preimageOf = (over: BlockId): Uint8Array => utf8.encode(`${SIGN_DOMAIN}${over}`)

const PUBLIC_HEX = /^[0-9a-f]{64}$/
const SIG_HEX = /^[0-9a-f]{128}$/

/** The one spelling of "a valid ed25519 public key hex" — composition's
 * peer reader consumes this instead of restating the pattern. */
export const isPublicKeyHex = (text: string): boolean => PUBLIC_HEX.test(text)

/** The 12-byte SPKI prefix that turns a raw ed25519 public key into the
 * DER form the host crypto reads — a constant of the algorithm. */
const SPKI_PREFIX = Uint8Array.from(Buffer.from("302a300506032b6570032100", "hex"))

/** The one strict reader of a stored signature value — the §4.7
 * exposure, the door and every later verification decode through it, so
 * a malformed value is one fault everywhere, never three shapes. */
export const decodeSignatureValue = (value: JsonValue): SignatureValue => {
  if (isJsonObject(value)) {
    const keys = Object.keys(value).sort()
    const over = value["over"]
    const key = value["key"]
    const sig = value["sig"]
    if (
      keys.length === 4 &&
      keys[0] === "alg" &&
      keys[1] === "key" &&
      keys[2] === "over" &&
      keys[3] === "sig" &&
      value["alg"] === "ed25519" &&
      typeof over === "string" &&
      typeof key === "string" &&
      PUBLIC_HEX.test(key) &&
      typeof sig === "string" &&
      SIG_HEX.test(sig)
    ) {
      return { over: blockIdFromText(over), alg: "ed25519", key, sig }
    }
  }
  throw fault("signature_invalid", {
    expected: "{ over: sha256:<64 hex>, alg: \"ed25519\", key: <64 hex>, sig: <128 hex> }",
    observed: isJsonObject(value) ? Object.keys(value).sort() : typeof value,
  })
}

/**
 * THE ONE PURE READER's verdict: does `sig` verify over the domain-tagged
 * `over` under `key`? Total — malformed material answers false, never a
 * throw: a verifier that crashes on hostile bytes is a door that can be
 * held open.
 */
export const verifySignature = (value: SignatureValue): boolean => {
  try {
    const raw = Uint8Array.from(Buffer.from(value.key, "hex"))
    const spki = new Uint8Array(SPKI_PREFIX.byteLength + raw.byteLength)
    spki.set(SPKI_PREFIX, 0)
    spki.set(raw, SPKI_PREFIX.byteLength)
    const key = createPublicKey({ key: Buffer.from(spki), format: "der", type: "spki" })
    return hostVerify(null, preimageOf(value.over), key, Buffer.from(value.sig, "hex"))
  } catch {
    return false
  }
}

/** The public part of a private key, lowercase hex — the last 32 bytes
 * of its SPKI form, the same bytes `verifySignature` reconstructs. */
const publicKeyHexOf = (privateKey: KeyObject): string => {
  const spki = createPublicKey(privateKey).export({ format: "der", type: "spki" })
  return Buffer.from(spki.subarray(spki.byteLength - 32)).toString("hex")
}

/**
 * The attestation signer over one private key (§15.S2): a
 * key carries its discipline at composition — this one signs the
 * domain-tagged pinned BlockId, nothing else, and there is no per-call
 * algorithm switch. The key material stays behind the closure — used,
 * never seen: nothing beyond the public part ever leaves.
 */
export const attestationSigner = (privateKey: KeyObject): Readonly<{ key: string; sign(over: BlockId): SignatureValue }> => {
  const key = publicKeyHexOf(privateKey)
  return {
    key,
    sign: (over: BlockId): SignatureValue => ({
      over,
      alg: "ed25519",
      key,
      sig: hostSign(null, preimageOf(over), privateKey).toString("hex"),
    }),
  }
}
