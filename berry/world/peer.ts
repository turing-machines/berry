import { createPrivateKey, createPublicKey, generateKeyPairSync, sign } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { Hash } from "../tape/hash.ts"
import type { Signature } from "../tape/sign.ts"
import { preimageOf } from "../tape/sign.ts"

/**
 * Peers (§8): another machine, named by its public key. Identity mints
 * at first use and lives BESIDE the tape (peer.key), never on it —
 * authenticity is a door concern, and as AUTHORITY it is unrepresentable
 * inside the tape by design. The name is the key spelled like an
 * address, algorithm first: `ed25519:<64 hex>` — it stands in a peer's
 * roster and in every signature value's `key`. The private half stays
 * behind this closure — used, never seen: the signer attests ADDRESSES
 * (tape/sign.ts — the one value, the one verdict) and nothing else.
 */

export type PeerIdentity = Readonly<{
  /** the machine's public name: `ed25519:<64 hex>` — hand it to a peer's BERRY_PEERS */
  name: string
  /** attest an address: the one signature value, this machine's key */
  sign: (over: Hash) => Signature
}>

/** Load the machine's identity from `<dir>/peer.key`, minting one on
 * first use — the way the tape directory itself appears at first boot. */
export const peerIdentity = (dir: string): PeerIdentity => {
  const path = join(dir, "peer.key")
  let pem: string
  if (existsSync(path)) {
    pem = readFileSync(path, "utf8")
  } else {
    const pair = generateKeyPairSync("ed25519")
    pem = pair.privateKey.export({ format: "pem", type: "pkcs8" }).toString()
    mkdirSync(dir, { recursive: true })
    writeFileSync(path, pem, { mode: 0o600 })
  }
  const privateKey = createPrivateKey(pem)
  // the raw public key is the last 32 bytes of its SPKI form — the same
  // bytes the verdict reconstructs
  const spki = createPublicKey(privateKey).export({ format: "der", type: "spki" })
  const name = `ed25519:${spki.subarray(spki.length - 32).toString("hex")}`
  return {
    name,
    sign: (over) => ({ over, key: name, sig: sign(null, preimageOf(over), privateKey).toString("hex") }),
  }
}
