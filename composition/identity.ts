import { generateKeyPairSync, createPrivateKey } from "node:crypto"
import type { KeyObject } from "node:crypto"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { dirname } from "node:path"
import { fault } from "../core/fault.ts"
import { attestationSigner, isPublicKeyHex } from "../core/sign.ts"
import type { Signers } from "../ports/signer.ts"
import { IDENTITY_SIGNER } from "../ports/signer.ts"
import type { Peer } from "../server/federation.ts"

/**
 * The machine's identity key (§19.3): a composition secret — used,
 * never seen. Minted once at first boot beside the store and stable
 * across reopen; the public part is the machine's name among peers.
 * Receiving needs no key (verification is the public half), so the key
 * exists to SPEAK — and every composed machine can.
 */
export const loadOrMintIdentity = async (path: string): Promise<KeyObject> => {
  try {
    return createPrivateKey(await readFile(path, "utf8"))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
  }
  const pair = generateKeyPairSync("ed25519")
  const pem = pair.privateKey.export({ format: "pem", type: "pkcs8" }) as string
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, pem, { mode: 0o600, flag: "wx" }).catch(async (error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw error // a concurrent boot minted first — its key wins
  })
  return createPrivateKey(await readFile(path, "utf8"))
}

export const identitySigners = (privateKey: KeyObject): Signers => ({
  [IDENTITY_SIGNER]: attestationSigner(privateKey),
})

/**
 * The peer authority knob (§19.3): `BERRY_PEERS` holds the admitted
 * public keys — `label:<64 hex>` entries, comma-separated; a bare key
 * is admitted under its own short prefix. Malformed configuration
 * refuses boot loudly: a silently dropped peer is a door that lies.
 */
export const parsePeers = (raw: string | undefined): readonly Peer[] => {
  if (raw === undefined || raw.trim().length === 0) return []
  const peers: Peer[] = []
  for (const entry of raw.split(",")) {
    const text = entry.trim()
    if (text.length === 0) continue
    const cut = text.lastIndexOf(":")
    const label = cut === -1 ? undefined : text.slice(0, cut).trim()
    const key = (cut === -1 ? text : text.slice(cut + 1)).trim().toLowerCase()
    if (!isPublicKeyHex(key) || (label !== undefined && label.length === 0)) {
      throw fault("peers_invalid", {
        observed: text.slice(0, 80),
        expected: "BERRY_PEERS=<label>:<64 hex public key>,… (label optional)",
      })
    }
    peers.push({ key, label: label ?? key.slice(0, 12) })
  }
  return peers
}
