import { join } from "node:path"
import type { Hash } from "./tape/hash.ts"
import { readHashText } from "./tape/hash.ts"
import type { Draft } from "./tape/block.ts"
import { draftOf, idOf } from "./tape/block.ts"
import { momentOf } from "./processor/fold.ts"
import { signedDraft } from "./tape/sign.ts"
import { peerIdentity } from "./world/peer.ts"
import { die, flagOf, flagsOf } from "./infra/cli.ts"
import type { ClosurePage, TracePage, WireDraft } from "./server/wire.ts"

/**
 * The peer road, from the shell: speak to another machine by key.
 *
 *   npx tsx peer.ts id [--key <dir>]
 *   npx tsx peer.ts send <peerUrl> "<text>" [--block sha256:…]... [--key <dir>]
 *   npx tsx peer.ts land <peerUrl> <root> [--from url] [--key <dir>]
 *
 * Identity lives beside the tape (peer.key, minted at first use) — `id`
 * prints the public key to hand to the far machine's BERRY_PEERS. Every
 * request is ONE closure landed through the far door's one verb, SIGNED
 * AT THE ROOT: the bundle's top record carries the one signature value
 * (tape/sign.ts) over the root's address, and content addressing extends
 * the proof to every record beneath it — the same records land under the
 * same addresses, so re-landing costs exactly the changed path. `send`
 * composes the input
 * itself — its words, the blocks it names — and spells the MOMENT it
 * leads with (the far edge as this sender last saw it): an edge points
 * only at what stands, so order rides in the record and a repeat is the
 * same block. `land` reads a root's reach off this machine's door,
 * carries each payload across the plane, and lands the closure on the
 * peer.
 */

const args = process.argv.slice(2)
const verb = args[0]

const identity = peerIdentity(flagOf(args, "--key") ?? join(import.meta.dirname, ".berry"))

/** The one landing: the drafts, then the signed root on top. */
const landOn = async (base: string, drafts: readonly WireDraft[], root: Hash): Promise<readonly string[]> => {
  const landed = await fetch(`${base}/closure`, { method: "POST", body: JSON.stringify({ records: [...drafts, signedDraft(identity.sign(root), "process")] }) })
  if (!landed.ok) die(`land refused: ${await landed.text()}`)
  return ((await landed.json()) as { landed: string[] }).landed
}

if (verb === "id") {
  console.log(identity.name)
} else if (verb === "send") {
  const peerUrl = args[1]
  const text = args[2]
  if (peerUrl === undefined || text === undefined || text.startsWith("--")) {
    die('usage: peer.ts send <peerUrl> "<text>" [--block sha256:…]... [--key <dir>]')
  }
  const blocks = flagsOf(args, "--block").map((spelled) => {
    const block = readHashText(spelled)
    if (block === undefined) die(`peer: --block ${spelled} is not an address`)
    return block as Hash
  })
  // the moment this word leads with: the far edge as the sender sees it —
  // THE MOMENT's one law (momentOf), read off the far trace page
  const far = await fetch(`${peerUrl as string}/trace`)
  if (!far.ok) die(`trace refused: ${await far.text()}`)
  const page = (await far.json()) as TracePage
  const moment = momentOf({ ...(page.tip === undefined ? {} : { tip: page.tip as Hash }), inputQueue: page.queue as readonly Hash[] })
  const input: Draft = draftOf(
    { kind: "input", content: [{ kind: "text", text: text as string }, ...blocks.map((block) => ({ kind: "block" as const, block }))] },
    "process",
    ...(moment === undefined ? [] : [moment as Hash]),
  )
  const landed = await landOn(peerUrl as string, [input], idOf(input))
  console.log(`sent as ${identity.name.slice(0, 24)}… — input ${landed[0]} landed; the far trace shows a process input`)
} else if (verb === "land") {
  const peerUrl = args[1]
  const root = args[2] === undefined ? undefined : readHashText(args[2] as string)
  if (peerUrl === undefined || root === undefined) die("usage: peer.ts land <peerUrl> <root> [--from url] [--key <dir>]")
  const from = flagOf(args, "--from") ?? "http://127.0.0.1:8787"
  const page = await fetch(`${from}/closure?root=${encodeURIComponent(root as string)}`)
  if (!page.ok) die(`read refused: ${await page.text()}`)
  const { records } = (await page.json()) as ClosurePage
  // payloads ride the plane, before the descriptors that name them: a
  // descriptor whose payload never crossed would stand as a tombstone on
  // the peer (a payload dead at the source stays one)
  for (const record of records) {
    if (record.body.kind !== "bytes") continue
    const payload = await fetch(`${from}/blob?descriptor=${encodeURIComponent(record.id)}`)
    if (!payload.ok || payload.body === null) continue
    const poured = await fetch(`${peerUrl as string}/blob`, {
      method: "POST",
      headers: { "content-type": record.body.mediaType },
      body: payload.body,
      duplex: "half",
    } as RequestInit)
    if (!poured.ok) die(`blob refused: ${await poured.text()}`)
  }
  // a block travels as its draft: the peer's tape mints the same address
  const drafts: WireDraft[] = records.map(({ parents, body, provenance }) => ({ parents, body, provenance }))
  const landed = await landOn(peerUrl as string, drafts, root as Hash)
  console.log(`landed ${landed.length} records on the peer; root ${root} — the same address there as here`)
} else {
  die("usage: peer.ts id | peer.ts send <peerUrl> \"<text>\" | peer.ts land <peerUrl> <root>")
}
