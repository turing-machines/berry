import { join } from "node:path"
import type { Hash } from "./tape/hash.ts"
import { parseAddress } from "./tape/hash.ts"
import { idOf } from "./tape/block.ts"
import { isKeyName, signedDraft } from "./tape/sign.ts"
import { predecessorOf } from "./processor/chain.ts"
import type { Draft } from "./tape/block.ts"
import { encodeBundle, withRoot } from "./tape/bundle.ts"
import { peerIdentity, peerMessage, readRoster, writeRoster } from "./world/peer.ts"
import { hostClock } from "./adapters/host-clock.ts"
import { die, flagOf, flagsOf } from "./infra/cli.ts"
import type { TracePage } from "./server/wire.ts"

/**
 * The peer road, from the shell: speak to another machine by name.
 *
 *   npx tsx peer.ts id                                    [--dir <machine dir>]
 *   npx tsx peer.ts add <name> [--url <endpointUrl>] [--via <relayName>] [--note "…"] [--dir <machine dir>]
 *   npx tsx peer.ts send <name|endpointUrl> "<text>" [--block sha256:…]... [--dir <machine dir>]
 *   npx tsx peer.ts commit <name|endpointUrl> <root> [--from url]      [--dir <machine dir>]
 *
 * The machine's directory (BERRY_DIR, default berry/.berry) holds its
 * identity (peer.key, assigned at first use — `id` prints the public name
 * to hand to the far machine) and its ROSTER (peers.json — the machines
 * it knows: `add` introduces one by name, with the place of its endpoint
 * when known, or the NAME of a relay that holds its mail (`--via` — a
 * machine behind a wall reads the relay, nobody writes it); a name with
 * neither may write here and cannot be written to). A far machine is written by its NAME where the roster
 * knows its place, or by its endpoint's URL outright. Every request is ONE
 * BUNDLE (tape/bundle.ts — the closure's byte form) committed through the
 * far endpoint's one verb, SIGNED AT THE ROOT: the bundle's top record
 * carries the one signature value (tape/sign.ts) over the root's
 * address, and content addressing extends the proof to every record
 * beneath it — the same records commit under the same addresses, so
 * re-target costs exactly the changed path. `send` composes the input
 * itself — its words, the blocks it names — NAMING ITS SENDER (the
 * leading { peer } the far endpoint checks against the signing key) and
 * writing the PREDECESSOR it leads with (the far tip as this sender last
 * saw it): an edge points only at what stands, so order rides in the
 * record and a repeat is the same block. `commit` reads a root's bundle
 * off this machine's endpoint — records and payloads, one stream — puts
 * the signed root on top and streams the very bytes into the peer.
 */

const args = process.argv.slice(2)
const verb = args[0]

const dir = flagOf(args, "--dir") ?? process.env["BERRY_DIR"] ?? join(import.meta.dirname, ".berry")
const identity = peerIdentity(dir)

/** A far machine's target: a roster name resolves to its endpoint, or to
 * the mail of the relay it reads; anything else is an endpoint URL itself. */
const endpointOf = (written: string): string => {
  if (!isKeyName(written)) return `${written.replace(/\/+$/, "")}/closure`
  const roster = readRoster(dir)
  const entry = roster[written]
  if (entry === undefined) die(`peer: the roster knows no ${written.slice(0, 24)}… — peer.ts add <name> --url <endpointUrl> introduces it`)
  if (entry?.url !== undefined) return `${entry.url}/closure`
  const relay = entry?.via === undefined ? undefined : roster[entry.via]
  if (relay?.url === undefined) die(`peer: the roster knows ${written.slice(0, 24)}… but no place and no relay with a place — peer.ts add <name> --url <endpointUrl> | --via <relayName>`)
  return `${relay?.url as string}/mail?to=${encodeURIComponent(written)}`
}

/** The one target: a bundle with the signed root on top — into an endpoint,
 * or into a relay's mail. */
const postTo = async (target: string, drafts: readonly Draft[], root: Hash): Promise<readonly string[]> => {
  const committed = await fetch(target, { method: "POST", body: await encodeBundle([...drafts, signedDraft(identity.sign(root), "process")]) })
  if (!committed.ok) die(`commit refused: ${await committed.text()}`)
  const receipt = (await committed.json()) as { committed?: string[]; mail?: string }
  return receipt.committed ?? [receipt.mail as string]
}

if (verb === "id") {
  console.log(identity.name)
} else if (verb === "add") {
  const name = args[1]
  if (name === undefined || !isKeyName(name)) die("usage: peer.ts add <ed25519:…> [--url <endpointUrl>] [--note \"…\"] — the name `peer.ts id` prints on that machine")
  const url = flagOf(args, "--url")
  const via = flagOf(args, "--via")
  const note = flagOf(args, "--note")
  if (via !== undefined && !isKeyName(via)) die("peer.ts add: --via names a machine — ed25519:<64 hex> — whose endpoint holds the mail")
  const roster = readRoster(dir)
  const held = roster[name as string] ?? {}
  writeRoster(dir, {
    ...roster,
    [name as string]: { ...held, ...(url === undefined ? {} : { url }), ...(via === undefined ? {} : { via }), ...(note === undefined ? {} : { note }) },
  })
  console.log(
    `roster: ${(name as string).slice(0, 24)}… ${url !== undefined ? `at ${url}` : via !== undefined ? `via ${via.slice(0, 24)}…` : "(no place yet)"} — known from now on; its message arrives as an input leading with { peer }`,
  )
} else if (verb === "send") {
  const far = args[1]
  const text = args[2]
  if (far === undefined || text === undefined || text.startsWith("--")) {
    die('usage: peer.ts send <name|endpointUrl> "<text>" [--block sha256:…]... [--dir <machine dir>]')
  }
  const target = endpointOf(far as string)
  const blocks = flagsOf(args, "--block").map((written) => {
    const block = parseAddress(written)
    if (block === undefined) die(`peer: --block ${written} is not an address`)
    return block as Hash
  })
  // the predecessor this message leads with: the far tip as the sender sees it —
  // THE PREDECESSOR's one law (predecessorOf), read off the far trace page; through
  // a relay no tip is seen, and the message leads with nothing
  let predecessor: Hash | undefined
  if (target.endsWith("/closure")) {
    const page = await fetch(`${target.slice(0, -"/closure".length)}/trace`)
    if (!page.ok) die(`trace refused: ${await page.text()}`)
    const held = (await page.json()) as TracePage
    predecessor = predecessorOf({ ...(held.tip === undefined ? {} : { tip: held.tip as Hash }), inputQueue: held.queue as readonly Hash[] })
  }
  const input = peerMessage(identity.name, [{ kind: "text", text: text as string }, ...blocks.map((block) => ({ kind: "block" as const, block }))], {
    ...(predecessor === undefined ? {} : { predecessor }),
    clock: hostClock,
  })
  const committed = await postTo(target, [input], idOf(input))
  console.log(`sent as ${identity.name.slice(0, 24)}… — ${target.includes("/mail?") ? `message ${committed[0]} held by the relay` : `input ${committed[0]} committed; the far trace shows a message leading with { peer }`}`)
} else if (verb === "commit") {
  const far = args[1]
  const root = args[2] === undefined ? undefined : parseAddress(args[2] as string)
  if (far === undefined || root === undefined) die("usage: peer.ts commit <name|endpointUrl> <root> [--from url] [--dir <machine dir>]")
  const target = endpointOf(far as string)
  const from = flagOf(args, "--from") ?? "http://127.0.0.1:8787"
  // the bundle leaves this endpoint as it will commit on that one — records
  // and payloads in one stream; the relay puts its signed root on top
  // and streams the very bytes (a payload dead here travels as its absence
  // and stands there as a tombstone)
  const page = await fetch(`${from}/closure?root=${encodeURIComponent(root as string)}`)
  if (!page.ok || page.body === null) die(`read refused: ${await page.text()}`)
  const committed = await fetch(target, {
    method: "POST",
    body: ReadableStream.from(withRoot(page.body as AsyncIterable<Uint8Array>, signedDraft(identity.sign(root as Hash), "process"))),
    duplex: "half",
  } as RequestInit)
  if (!committed.ok) die(`commit refused: ${await committed.text()}`)
  const receipt = (await committed.json()) as { committed?: string[]; mail?: string }
  console.log(receipt.committed !== undefined ? `committed ${receipt.committed.length} records on the peer; root ${root} — the same address there as here` : `message ${receipt.mail} held by the relay for the peer; root ${root}`)
} else {
  die('usage: peer.ts id | peer.ts add <name> [--url <endpointUrl>] [--via <relayName>] | peer.ts send <name|endpointUrl> "<text>" | peer.ts commit <name|endpointUrl> <root>')
}
