import { createPublicKey, verify } from "node:crypto"
import type { Hash } from "./hash.ts"
import { isCanonicalAddress, isJsonRecord } from "./hash.ts"
import type { Body, Draft, Provenance } from "./block.ts"
import { draftOf, recordOfContent } from "./block.ts"

/**
 * THE ONE SIGNATURE VALUE (§8): `{ over, key, sig }` — `over` the address
 * the key attests, `key` the signer's NAME (`ed25519:<64 hex>`: the
 * algorithm spelled in the name, as `sha256:` is spelled in an address),
 * `sig` the signature, lowercase hex. Because an address hashes its
 * parents, one signature over a root attests the whole closure beneath
 * it. A signature is CONTENT — there is no signature block type: it
 * rides a data record's json part (signedDraft), the record naming
 * `over` as a typed block part so the exposure law carries what was
 * signed; it lands anywhere, forwards unchanged, and ONE pure reader
 * verifies it wherever it stands — the door at its threshold, a program
 * over the record later, a tool's pair before it lands. Identity is a
 * signature's key: the machine's own key lives beside the tape
 * (world/peer.ts, the signer); this module knows only the value and its
 * verdict. Never authority: the fold does not read it (§8 — provenance
 * stays what the port knew).
 */
export type Signature = Readonly<{ over: Hash; key: string; sig: string }>

/** The attestation preimage: a domain tag and the address. The tag
 * lives in the signed bytes, never in the text — a key that attests
 * addresses can never be made to sign another scheme's bytes. */
const DOMAIN = "berry:sign:1\n"
const utf8 = new TextEncoder()
export const preimageOf = (over: Hash): Uint8Array => utf8.encode(`${DOMAIN}${over}`)

const KEY = /^ed25519:[0-9a-f]{64}$/
const SIG = /^[0-9a-f]{128}$/

/** The one spelling of a machine's name — the roster and the value's
 * `key` read it alike. */
export const isKeyName = (text: string): boolean => KEY.test(text)

/** Pure hex → bytes: the core's one host grant is node:crypto — the
 * Buffer global would be a second surface the grant never named. */
const bytesOfHex = (hex: string): Uint8Array => {
  const out = new Uint8Array(hex.length / 2)
  for (let at = 0; at < out.length; at += 1) out[at] = Number.parseInt(hex.slice(2 * at, 2 * at + 2), 16)
  return out
}

/** The 12-byte SPKI prefix that turns a raw ed25519 public key into the
 * DER form the host crypto reads — a constant of the algorithm. */
const SPKI_PREFIX = bytesOfHex("302a300506032b6570032100")

/** The one strict reader: exactly the three fields, each in its
 * canonical spelling — a malformed value is not a signature, one shape
 * everywhere (a second reader would drift). */
export const readSignature = (value: unknown): Signature | undefined => {
  if (!isJsonRecord(value) || Object.keys(value).length !== 3) return undefined
  const over = value["over"]
  const key = value["key"]
  const sig = value["sig"]
  if (!isCanonicalAddress(over) || typeof key !== "string" || !KEY.test(key) || typeof sig !== "string" || !SIG.test(sig)) return undefined
  return { over, key, sig }
}

/** THE ONE PURE VERDICT: does `sig` verify over the tagged `over` under
 * `key`? Total — hostile material answers false, never a throw: a
 * verifier that crashes is a door held open. */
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

/** The signature as a record — the one composer: `{ signature: value }`
 * in the json part, `over` as a typed block part. Whoever lands it names
 * the hand it rides on: a machine speaking to a peer wears `process`. */
export const signedDraft = (value: Signature, provenance: Provenance): Draft =>
  draftOf(
    {
      kind: "data",
      content: [
        { kind: "json", value: { signature: { over: value.over as string, key: value.key, sig: value.sig } } },
        { kind: "block", block: value.over },
      ],
    },
    provenance,
  )

/** The reader of a signature record: a data record whose first json
 * part carries `{ signature: value }`, or nothing. */
export const signatureOf = (body: Body): Signature | undefined =>
  body.kind === "data" ? readSignature(recordOfContent(body.content)?.["signature"]) : undefined
