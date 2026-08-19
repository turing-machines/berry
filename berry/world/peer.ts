import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

/**
 * Peers (§8): another machine, named by its public key. Identity mints
 * at first use and lives BESIDE the tape (peer.key), never on it —
 * authenticity is a door concern, and inside the tape it is
 * unrepresentable by design. A peer request signs the exact bytes of its
 * body; the far door verifies at admission, and admission is the whole
 * proof-moment: past the door, provenance stays a record of what the
 * port knew, never authority. The signature is one line over the body —
 * content addressing extends the proof to every record beneath a root,
 * so the same records land under the same addresses on every machine.
 */

export type PeerIdentity = Readonly<{
  /** the machine's public name: base64 SPKI — hand it to a peer's BERRY_PEERS */
  spki: string
  /** sign the exact bytes a request will carry */
  sign: (body: Uint8Array) => string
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
  const spki = createPublicKey(privateKey).export({ format: "der", type: "spki" }).toString("base64")
  return {
    spki,
    sign: (body) => sign(null, Buffer.from(body), privateKey).toString("base64"),
  }
}

/** The door's side: does this signature, by this public key, cover these
 * exact bytes? Junk keys and torn signatures answer false, never throw —
 * the door teaches with its own fault envelope. */
export const verifyPeer = (spki: string, signature: string, body: Uint8Array): boolean => {
  try {
    const key = createPublicKey({ key: Buffer.from(spki, "base64"), format: "der", type: "spki" })
    return verify(null, Buffer.from(body), key, Buffer.from(signature, "base64"))
  } catch {
    return false
  }
}
