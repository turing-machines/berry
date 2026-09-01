import { createPublicKey, verify } from "node:crypto"
import { Address } from "../memory/address.ts"
import type { Block, Provenance } from "../memory/block.ts"
import { BlockDraft } from "../memory/block.ts"
import { CanonicalCodec } from "../memory/codec.ts"

/**
 * THE ONE SIGNATURE VALUE (§12): `{ over, key, sig }` — `over` the Address
 * the key attests, `key` the signer's network name (`ed25519:<64 hex>`: the
 * algorithm spelled in the name, as `sha256:` is spelled in an address),
 * `sig` the signature, lowercase hex. Because an Address hashes its parents,
 * one signature over a root attests the whole closure beneath it. A
 * signature is CONTENT — there is no signature block kind: it rides a data
 * record's json part (signedDraft), the record naming `over` as a typed
 * block part so the parent law carries what was signed; it lands anywhere,
 * forwards unchanged, and ONE pure reader verifies it wherever it stands —
 * the door at its threshold, a third machine without re-signing, a program
 * over the record later. Identity is a signature's key: the machine's own
 * key lives beside the root (world/peer.ts, the signer); this module knows
 * only the value and its verdict. Never authority: no register fold reads it.
 */
export type Signature = Readonly<{ over: Address; key: string; sig: string }>

/** The attestation preimage: a domain tag and the address. The tag lives in
 * the signed bytes, never in the text — a key that attests addresses can
 * never be made to sign another scheme's bytes. */
const DOMAIN = "berry:sign:1\n"
const utf8 = new TextEncoder()
export const preimageOf = (over: Address): Uint8Array => utf8.encode(`${DOMAIN}${over.value}`)

const KEY = /^ed25519:[0-9a-f]{64}$/
const SIG = /^[0-9a-f]{128}$/

/** The one spelling of a machine's network name — the roster and the
 * value's `key` read it alike. */
export const isKeyName = (text: string): boolean => KEY.test(text)

/** Pure hex → bytes: the layer's host grant is node:crypto — the Buffer
 * global would be a second surface the grant never named. */
const bytesOfHex = (hex: string): Uint8Array => {
  const out = new Uint8Array(hex.length / 2)
  for (let at = 0; at < out.length; at += 1) out[at] = Number.parseInt(hex.slice(2 * at, 2 * at + 2), 16)
  return out
}

/** The 12-byte SPKI prefix that turns a raw ed25519 public key into the DER
 * form the host crypto reads — a constant of the algorithm. */
const SPKI_PREFIX = bytesOfHex("302a300506032b6570032100")

/** The one strict reader: exactly the three fields, each in its canonical
 * spelling — a malformed value is not a signature, one shape everywhere. */
export const readSignature = (value: unknown): Signature | undefined => {
  if (!CanonicalCodec.isRecord(value) || Object.keys(value).length !== 3) return undefined
  const over = value["over"]
  const key = value["key"]
  const sig = value["sig"]
  if (typeof over !== "string" || typeof key !== "string" || !KEY.test(key) || typeof sig !== "string" || !SIG.test(sig)) return undefined
  const address = Address.of(over)
  return address === undefined ? undefined : { over: address, key, sig }
}

/** THE ONE PURE VERDICT: does `sig` verify over the tagged `over` under
 * `key`? Total — hostile material answers false, never a throw: a verifier
 * that crashes is a door held open. */
export const verifySignature = (value: Signature): boolean => {
  try {
    const raw = bytesOfHex(value.key.slice("ed25519:".length))
    const spki = new Uint8Array(SPKI_PREFIX.length + raw.length)
    spki.set(SPKI_PREFIX, 0)
    spki.set(raw, SPKI_PREFIX.length)
    // node reads any TypedArray as DER at runtime; only the typing spells Buffer
    const key = createPublicKey({ key: spki as unknown as Buffer, format: "der", type: "spki" })
    return verify(null, preimageOf(value.over), key, bytesOfHex(value.sig))
  } catch {
    return false
  }
}

/** The signature as a record — the one composer: `{ signature: value }` in
 * the json part, `over` as a typed block part. */
export const signedDraft = (value: Signature, provenance: Provenance = "world"): BlockDraft =>
  BlockDraft.data(
    [
      { kind: "json", value: { signature: { over: value.over.value, key: value.key, sig: value.sig } } },
      { kind: "block", block: value.over },
    ],
    provenance,
  )

/** The reader of a signature record: a data record whose first json part
 * carries `{ signature: value }`, or nothing. */
export const signatureOf = (block: Block): Signature | undefined => {
  if (block.body.kind !== "data") return undefined
  const part = block.body.content.find((held) => held.kind === "json")
  if (part?.kind !== "json" || !CanonicalCodec.isRecord(part.value)) return undefined
  return readSignature(part.value["signature"])
}
