import { join } from "node:path"
import { readHashText } from "./tape/hash.ts"
import { peerIdentity } from "./world/peer.ts"
import type { ClosurePage, WireDraft } from "./server/wire.ts"

/**
 * The peer road, from the shell: speak to another processor by key.
 *
 *   npx tsx peer.ts id [--key <dir>]
 *   npx tsx peer.ts send <peerUrl> "<text>" [--block sha256:…] [--key <dir>]
 *   npx tsx peer.ts land <peerUrl> <root> [--from url] [--key <dir>]
 *
 * Identity lives beside the tape (peer.key, minted at first use) — `id`
 * prints the public key to hand to the far machine's BERRY_PEERS. Every
 * request signs the exact bytes of its body; the far door verifies at
 * admission. `land` reads the root's reach off this machine's door and
 * lands it on the peer: the same records land under the same addresses,
 * so re-landing costs exactly the changed path. `send` delivers words
 * that arrive wearing process provenance — the far trace says an
 * external processor spoke.
 */

const args = process.argv.slice(2)
const verb = args[0]
const flag = (name: string): string | undefined => {
  const at = args.indexOf(name)
  return at >= 0 ? args[at + 1] : undefined
}
const die = (teaching: string): never => {
  console.error(teaching)
  process.exit(2)
}

const identity = peerIdentity(flag("--key") ?? join(import.meta.dirname, ".berry"))

const post = async (base: string, path: string, body: string): Promise<Response> =>
  fetch(`${base}${path}`, {
    method: "POST",
    body,
    headers: { "x-berry-peer": identity.spki, "x-berry-signature": identity.sign(Buffer.from(body)) },
  })

if (verb === "id") {
  console.log(identity.spki)
} else if (verb === "send") {
  const peerUrl = args[1]
  const text = args[2]
  if (peerUrl === undefined || text === undefined || text.startsWith("--")) {
    die('usage: peer.ts send <peerUrl> "<text>" [--block sha256:…] [--key <dir>]')
  }
  const spelled = flag("--block")
  const block = spelled === undefined ? undefined : readHashText(spelled)
  if (spelled !== undefined && block === undefined) die(`peer: --block ${spelled} is not an address`)
  const body = JSON.stringify({ text, ...(block === undefined ? {} : { block: block as string }) })
  const sent = await post(peerUrl as string, "/send", body)
  if (!sent.ok) die(`send refused: ${await sent.text()}`)
  console.log(`sent as ${identity.spki.slice(0, 16)}… — the far trace shows a process input`)
} else if (verb === "land") {
  const peerUrl = args[1]
  const root = args[2] === undefined ? undefined : readHashText(args[2] as string)
  if (peerUrl === undefined || root === undefined) die("usage: peer.ts land <peerUrl> <root> [--from url] [--key <dir>]")
  const from = flag("--from") ?? "http://127.0.0.1:8787"
  const page = await fetch(`${from}/closure?root=${encodeURIComponent(root as string)}`)
  if (!page.ok) die(`read refused: ${await page.text()}`)
  const { records } = (await page.json()) as ClosurePage
  // a block travels as its draft: the peer's tape mints the same address
  const drafts: WireDraft[] = records.map(({ parents, body, provenance }) => ({ parents, body, provenance }))
  const body = JSON.stringify({ records: drafts })
  const landed = await post(peerUrl as string, "/closure", body)
  if (!landed.ok) die(`land refused: ${await landed.text()}`)
  console.log(`landed ${drafts.length} records on the peer; root ${root} — the same address there as here`)
} else {
  die("usage: peer.ts id | peer.ts send <peerUrl> \"<text>\" | peer.ts land <peerUrl> <root>")
}
