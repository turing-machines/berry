import { join } from "node:path"
import type { Hash } from "./tape/hash.ts"
import { readHashText } from "./tape/hash.ts"
import { idOf } from "./tape/block.ts"
import { isKeyName, signedDraft } from "./tape/sign.ts"
import { momentOf } from "./processor/fold.ts"
import type { Draft } from "./tape/block.ts"
import { encodeBundle, withRoot } from "./tape/bundle.ts"
import { peerIdentity, peerWord, readRoster, writeRoster } from "./world/peer.ts"
import { hostClock } from "./adapters/host-clock.ts"
import { die, flagOf, flagsOf } from "./infra/cli.ts"
import type { TracePage } from "./server/wire.ts"

/**
 * The peer road, from the shell: speak to another machine by name.
 *
 *   npx tsx peer.ts id                                    [--dir <machine dir>]
 *   npx tsx peer.ts add <name> [--url <doorUrl>] [--via <relayName>] [--note "…"] [--dir <machine dir>]
 *   npx tsx peer.ts send <name|doorUrl> "<text>" [--block sha256:…]... [--dir <machine dir>]
 *   npx tsx peer.ts land <name|doorUrl> <root> [--from url]      [--dir <machine dir>]
 *
 * The machine's directory (BERRY_DIR, default berry/.berry) holds its
 * identity (peer.key, minted at first use — `id` prints the public name
 * to hand to the far machine) and its ROSTER (peers.json — the machines
 * it knows: `add` introduces one by name, with the place of its door
 * when known, or the NAME of a relay that holds its mail (`--via` — a
 * machine behind a wall reads the relay, nobody writes it); a name with
 * neither may write here and cannot be written to). A far machine is spelled by its NAME where the roster
 * knows its place, or by its door's URL outright. Every request is ONE
 * BUNDLE (tape/bundle.ts — the closure's byte form) landed through the
 * far door's one verb, SIGNED AT THE ROOT: the bundle's top record
 * carries the one signature value (tape/sign.ts) over the root's
 * address, and content addressing extends the proof to every record
 * beneath it — the same records land under the same addresses, so
 * re-landing costs exactly the changed path. `send` composes the input
 * itself — its words, the blocks it names — NAMING ITS SPEAKER (the
 * leading { peer } the far door checks against the signing key) and
 * spelling the MOMENT it leads with (the far edge as this sender last
 * saw it): an edge points only at what stands, so order rides in the
 * record and a repeat is the same block. `land` reads a root's bundle
 * off this machine's door — records and payloads, one stream — puts
 * the signed root on top and pours the very bytes into the peer.
 */

const args = process.argv.slice(2)
const verb = args[0]

const dir = flagOf(args, "--dir") ?? process.env["BERRY_DIR"] ?? join(import.meta.dirname, ".berry")
const identity = peerIdentity(dir)

/** A far machine's landing: a roster name resolves to its door, or to
 * the mail of the relay it reads; anything else is a door URL itself. */
const doorOf = (spelled: string): string => {
  if (!isKeyName(spelled)) return `${spelled.replace(/\/+$/, "")}/closure`
  const roster = readRoster(dir)
  const entry = roster[spelled]
  if (entry === undefined) die(`peer: the roster knows no ${spelled.slice(0, 24)}… — peer.ts add <name> --url <doorUrl> introduces it`)
  if (entry?.url !== undefined) return `${entry.url}/closure`
  const relay = entry?.via === undefined ? undefined : roster[entry.via]
  if (relay?.url === undefined) die(`peer: the roster knows ${spelled.slice(0, 24)}… but no place and no relay with a place — peer.ts add <name> --url <doorUrl> | --via <relayName>`)
  return `${relay?.url as string}/mail?to=${encodeURIComponent(spelled)}`
}

/** The one landing: a bundle with the signed root on top — into a door,
 * or into a relay's mail. */
const landOn = async (landing: string, drafts: readonly Draft[], root: Hash): Promise<readonly string[]> => {
  const landed = await fetch(landing, { method: "POST", body: await encodeBundle([...drafts, signedDraft(identity.sign(root), "process")]) })
  if (!landed.ok) die(`land refused: ${await landed.text()}`)
  const receipt = (await landed.json()) as { landed?: string[]; mail?: string }
  return receipt.landed ?? [receipt.mail as string]
}

if (verb === "id") {
  console.log(identity.name)
} else if (verb === "add") {
  const name = args[1]
  if (name === undefined || !isKeyName(name)) die("usage: peer.ts add <ed25519:…> [--url <doorUrl>] [--note \"…\"] — the name `peer.ts id` prints on that machine")
  const url = flagOf(args, "--url")
  const via = flagOf(args, "--via")
  const note = flagOf(args, "--note")
  if (via !== undefined && !isKeyName(via)) die("peer.ts add: --via names a machine — ed25519:<64 hex> — whose door holds the mail")
  const roster = readRoster(dir)
  const held = roster[name as string] ?? {}
  writeRoster(dir, {
    ...roster,
    [name as string]: { ...held, ...(url === undefined ? {} : { url }), ...(via === undefined ? {} : { via }), ...(note === undefined ? {} : { note }) },
  })
  console.log(
    `roster: ${(name as string).slice(0, 24)}… ${url !== undefined ? `at ${url}` : via !== undefined ? `via ${via.slice(0, 24)}…` : "(no place yet)"} — known from now on; its word arrives as an input leading with { peer }`,
  )
} else if (verb === "send") {
  const far = args[1]
  const text = args[2]
  if (far === undefined || text === undefined || text.startsWith("--")) {
    die('usage: peer.ts send <name|doorUrl> "<text>" [--block sha256:…]... [--dir <machine dir>]')
  }
  const landing = doorOf(far as string)
  const blocks = flagsOf(args, "--block").map((spelled) => {
    const block = readHashText(spelled)
    if (block === undefined) die(`peer: --block ${spelled} is not an address`)
    return block as Hash
  })
  // the moment this word leads with: the far edge as the sender sees it —
  // THE MOMENT's one law (momentOf), read off the far trace page; through
  // a relay no edge is seen, and the word leads with nothing
  let moment: Hash | undefined
  if (landing.endsWith("/closure")) {
    const page = await fetch(`${landing.slice(0, -"/closure".length)}/trace`)
    if (!page.ok) die(`trace refused: ${await page.text()}`)
    const held = (await page.json()) as TracePage
    moment = momentOf({ ...(held.tip === undefined ? {} : { tip: held.tip as Hash }), inputQueue: held.queue as readonly Hash[] })
  }
  const input = peerWord(identity.name, [{ kind: "text", text: text as string }, ...blocks.map((block) => ({ kind: "block" as const, block }))], {
    ...(moment === undefined ? {} : { moment }),
    clock: hostClock,
  })
  const landed = await landOn(landing, [input], idOf(input))
  console.log(`sent as ${identity.name.slice(0, 24)}… — ${landing.includes("/mail?") ? `letter ${landed[0]} held by the relay` : `input ${landed[0]} landed; the far trace shows a word leading with { peer }`}`)
} else if (verb === "land") {
  const far = args[1]
  const root = args[2] === undefined ? undefined : readHashText(args[2] as string)
  if (far === undefined || root === undefined) die("usage: peer.ts land <name|doorUrl> <root> [--from url] [--dir <machine dir>]")
  const landing = doorOf(far as string)
  const from = flagOf(args, "--from") ?? "http://127.0.0.1:8787"
  // the bundle leaves this door as it will land on that one — records
  // and payloads in one stream; the relay puts its signed root on top
  // and pours the very bytes (a payload dead here travels as its absence
  // and stands there as a tombstone)
  const page = await fetch(`${from}/closure?root=${encodeURIComponent(root as string)}`)
  if (!page.ok || page.body === null) die(`read refused: ${await page.text()}`)
  const landed = await fetch(landing, {
    method: "POST",
    body: ReadableStream.from(withRoot(page.body as AsyncIterable<Uint8Array>, signedDraft(identity.sign(root as Hash), "process"))),
    duplex: "half",
  } as RequestInit)
  if (!landed.ok) die(`land refused: ${await landed.text()}`)
  const receipt = (await landed.json()) as { landed?: string[]; mail?: string }
  console.log(receipt.landed !== undefined ? `landed ${receipt.landed.length} records on the peer; root ${root} — the same address there as here` : `letter ${receipt.mail} held by the relay for the peer; root ${root}`)
} else {
  die('usage: peer.ts id | peer.ts add <name> [--url <doorUrl>] [--via <relayName>] | peer.ts send <name|doorUrl> "<text>" | peer.ts land <name|doorUrl> <root>')
}
