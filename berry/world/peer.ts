import { createPrivateKey, createPublicKey, generateKeyPairSync, sign } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { Hash } from "../tape/hash.ts"
import { isJsonRecord, readHashText } from "../tape/hash.ts"
import type { Block, Body, Content, Draft, Part } from "../tape/block.ts"
import { draftOf, idOf, manifestOf, recordOfContent } from "../tape/block.ts"
import type { Bytes } from "../tape/bytes.ts"
import type { Signature } from "../tape/sign.ts"
import { isKeyName, preimageOf, signedDraft } from "../tape/sign.ts"
import type { BlockReader } from "../tape/closure.ts"
import { closureOf } from "../tape/closure.ts"
import { bundleOf } from "../tape/bundle.ts"
import { momentOf } from "../processor/fold.ts"
import type { Handler, HandlerOutcome, ToolWire } from "../processor/instructions.ts"
import type { RestProgram } from "../processor/processor.ts"
import { argsOf, failure, resolve } from "../processor/instructions.ts"
import type { Registers } from "../processor/registers.ts"
import { DISK_REGISTER } from "./disk.ts"
import { treeOf } from "./tree.ts"

/**
 * Peers (§8): another machine, named by its public key. Identity mints
 * at first use and lives BESIDE the tape (peer.key), never on it —
 * authenticity is a door concern, and as AUTHORITY it is unrepresentable
 * inside the tape by design. The name is the key spelled like an
 * address, algorithm first: `ed25519:<64 hex>` — it stands in a peer's
 * roster and in every signature value's `key`. The private half stays
 * behind this closure — used, never seen: the signer attests ADDRESSES
 * (tape/sign.ts — the one value, the one verdict) and nothing else.
 *
 * Beside the identity stand the ROSTER (the machines this one knows),
 * the WORD (a peer's input names its speaker) and the far road of
 * `send` (the world's port to another machine's door) — the whole of
 * what the world layer knows about peers, in one place.
 */

export type PeerIdentity = Readonly<{
  /** the machine's public name: `ed25519:<64 hex>` — hand it to a peer's roster */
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

/**
 * THE ROSTER: the machines this one KNOWS — data beside the tape, never
 * on it. Knowing is the operator's act (the price of a write is a
 * relation): a roster the model could re-bind would let one peer's word
 * introduce another — so the file is the truth, and the `peers`
 * partition the model reads is its projection. One file, `peers.json`:
 * `{ "<name>": { url?, note? } }` — the NAME is the key (identity), the
 * PLACE is a separate fact: a machine behind a wall has a name and no
 * place — it may write here, and nothing can be sent there until a
 * link it opens itself carries the word. THE FILE IS READ LIVE: the
 * door admits by it at every bundle, deliver and the return program
 * read it at every use, and its entries land as the `peers` partition
 * (`load peers` lists the machines this one knows) whenever a gesture
 * looks — so `peer.ts add` takes effect at once (three live
 * introductions in one evening each cost a restart while the roster was
 * a power-on read). A roster that fails to read at power-on refuses the
 * boot; one that breaks while the machine runs keeps the last good
 * reading — the door never widens on a torn file.
 */
/** An entry: the place of the machine's door (`url`), or the NAME of a
 * relay that holds its mail (`via` — a machine behind a wall: it reads
 * the relay, nobody writes it), or neither (it may write here, nothing
 * reaches it); `note` is the operator's. */
export type Roster = Readonly<{ [name: string]: Readonly<{ url?: string; via?: string; note?: string }> }>

export const ROSTER_FILE = "peers.json"

/** The partition's register name, one spelling: `load peers`. */
export const PEERS_REGISTER = "peers"

/** Read `<dir>/peers.json`; no file is an empty roster; a malformed one
 * refuses at power-on, loudly — a misspelled name never matches a
 * signature's key and would stay silently deaf. */
export const readRoster = (dir: string): Roster => {
  const path = join(dir, ROSTER_FILE)
  if (!existsSync(path)) return {}
  let value: unknown
  try {
    value = JSON.parse(readFileSync(path, "utf8"))
  } catch (error) {
    throw new Error(`roster: ${path} is not JSON — ${String(error instanceof Error ? error.message : error).slice(0, 120)}`)
  }
  if (!isJsonRecord(value)) throw new Error(`roster: ${path} must be { "<ed25519:…>": { url?, note? } } — one entry per machine this one knows`)
  const out: { [name: string]: { url?: string; note?: string } } = {}
  for (const [name, entry] of Object.entries(value)) {
    if (!isKeyName(name)) {
      throw new Error(`roster: ${JSON.stringify(name.slice(0, 24))} is not a machine's name — ed25519:<64 hex>, the name \`peer.ts id\` prints on that machine`)
    }
    const row = isJsonRecord(entry) ? entry : {}
    const url = row["url"]
    const via = row["via"]
    const note = row["note"]
    if (url !== undefined && (typeof url !== "string" || !/^https?:\/\//.test(url))) {
      throw new Error(`roster: ${name.slice(0, 24)}… has no usable url — an absolute http(s) URL of that machine's door, or none`)
    }
    if (via !== undefined && (typeof via !== "string" || !isKeyName(via))) {
      throw new Error(`roster: ${name.slice(0, 24)}… names no usable relay — via: the NAME of a machine that holds its mail (ed25519:<64 hex>)`)
    }
    out[name] = {
      ...(url === undefined ? {} : { url: url.replace(/\/+$/, "") }),
      ...(via === undefined ? {} : { via }),
      ...(typeof note === "string" ? { note } : {}),
    }
  }
  return out
}

/** The roster as a LIVE reader: `<dir>/peers.json` re-read when its
 * mtime moves, the last good reading kept when a later read fails. The
 * first reading happens at once — a malformed file refuses the boot. */
export const rosterOf = (dir: string): (() => Roster) => {
  const path = join(dir, ROSTER_FILE)
  const mtimeOf = (): number => {
    try {
      return statSync(path).mtimeMs
    } catch {
      return -1
    }
  }
  let seen = mtimeOf()
  let held = readRoster(dir)
  return () => {
    const now = mtimeOf()
    if (now === seen) return held
    try {
      held = readRoster(dir)
      seen = now
    } catch {
      /* the last good reading stands — the door never widens on a torn file */
    }
    return held
  }
}

/** Write the roster whole — the shell road (`peer.ts add`) edits through here. */
export const writeRoster = (dir: string, roster: Roster): void => {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, ROSTER_FILE), `${JSON.stringify(roster, null, 2)}\n`, "utf8")
}

/** The roster as a partition: a tree whose children are the machines'
 * NAMES, each leaf the entry's json — the same manifest convention the
 * catalog lands by. `load peers` lists them; `load peers/<name>` reads
 * one; `send { to: <name> }` speaks to it. */
export const rosterTree = (roster: Roster): Readonly<{ root: Hash; drafts: readonly Draft[] }> =>
  treeOf(Object.fromEntries(Object.entries(roster).map(([name, entry]) => [name, JSON.stringify(entry)])))

/**
 * A PEER'S WORD NAMES ITS SPEAKER: the input's first json part carries
 * `{ peer: name }`. The sender spells it (a bundle lands verbatim — the
 * same address on every machine), the door checks it against the key
 * that signed the root, and the model and the glass read WHO spoke
 * where the words stand: the compile carries content, never
 * provenance, so a name that rode only in provenance would be a name
 * nobody could read — a standing program's words say `{ process }`
 * the same way. The moment it leads with is the sender's (§8).
 */
export const peerWord = (speaker: string, content: Content, moment?: Hash, returned?: Hash): Draft =>
  draftOf(
    { kind: "input", content: [{ kind: "json", value: { peer: speaker, ...(returned === undefined ? {} : { returned: returned as string }) } }, ...content] },
    "process",
    ...(moment === undefined ? [] : [moment]),
  )

/** The one reader of a word's speaker: a machine's name in the leading
 * json part, or nothing. */
export const speakerOf = (body: Body): string | undefined => {
  if (body.kind !== "input") return undefined
  const held = recordOfContent(body.content)?.["peer"]
  return typeof held === "string" && isKeyName(held) ? held : undefined
}

/** A word that RETURNS: its head names the word it answers — the return
 * program's own footprint (below), and the structural fact that stops
 * the program on the far side: a return wakes no return. */
export const returnedOf = (body: Body): Hash | undefined => {
  if (body.kind !== "input") return undefined
  const held = recordOfContent(body.content)?.["returned"]
  return typeof held === "string" ? readHashText(held) : undefined
}

/** The instrument's wire, resident with its handler — control rides the
 * code, never the partition. */
export const DELIVER_WIRE: ToolWire = {
  "name": "deliver",
  "description": "Deliver an input to ANOTHER MACHINE, by its name (ed25519:…, as `load peers` lists it or as its word's leading { peer } spells it). Your words land on that machine's tape as an input wearing your name and run when that machine next cycles; its reply arrives here as an input leading with { peer } — end your turn to wait for it. One-way: nothing runs here, the recorded result is the ack. To hand that machine a file, a folder or a record, CARRY it in `blocks` (by name, path or sha256:… address) — never paste its contents into input: each block lands there under the same address, the words name it, and a named one appears in that machine's workspace at uploads/<name> (a folder lands whole). A note for a suspended context on THIS machine is `send`, not deliver.",
  "parameters": {
    "type": "object",
    "properties": {
      "to": {
        "type": "string",
        "description": "a machine's name: ed25519:<64 hex>"
      },
      "input": {
        "type": "string",
        "description": "the words to deliver — that machine's next input"
      },
      "blocks": {
        "type": "array",
        "items": { "type": "string" },
        "description": "standing material to carry along — a file, a workspace folder (disk/workspace/trip), a record — by name, path or sha256:… address; never a trace record"
      }
    },
    "required": [
      "to",
      "input"
    ]
  }
}

const TRACE_KINDS: readonly string[] = ["input", "output", "result"]

/** What the partition knows of a spelled address: the entry of the first
 * manifest in the `disk` tree that names it — by the RECORD's address
 * (a leaf, a descriptor, a subtree) or by a payload's KEY (a file's own
 * content hash, `sha256sum`'s word: the ring mounts every workspace
 * file as a descriptor whose blob is exactly that) — and the name it
 * wears there, the last segment of its path. Two priors the live tapes
 * keep showing meet their mechanism here: a block the model spells by
 * address (the way `load` answered it) still lands on the far side under
 * its name (a live sender carried a video by its address, the word
 * promised uploads/<name>, and nothing stood there), and a frame the
 * model names by the hash a program printed still travels as the file
 * it is (a live seat returned three `sha256sum` lines and the asker
 * read block_unknown thrice) — the same charity the glass already
 * reads an address by. Nothing found: nameless, or no record. */
const inDisk = (read: BlockReader, registers: Registers, spelled: Hash): Readonly<{ address: Hash; name: string }> | undefined => {
  const root = registers.bindings.get(DISK_REGISTER)
  if (root === undefined) return undefined
  const stack: Hash[] = [root]
  const seen = new Set<string>()
  while (stack.length > 0) {
    const at = stack.pop() as Hash
    if (seen.has(at as string)) continue
    seen.add(at as string)
    const block = read(at)
    if (block === undefined) continue
    for (const [name, child] of Object.entries(manifestOf(block.body) ?? {})) {
      if (child === (spelled as string)) return { address: child as Hash, name }
      const held = read(child as Hash)
      if (held?.body.kind === "bytes" && held.body.blob === spelled) return { address: child as Hash, name }
      stack.push(child as Hash)
    }
  }
  return undefined
}

type Carried = Readonly<{ blocks: readonly Hash[]; names: Readonly<{ [address: string]: string }> }>

/** The blocks a deliver carries, resolved by the one addressing law (a
 * name, a path, an address) — standing material only: a trace record
 * enters a tape only through its own gesture (§8), so the far door would
 * refuse it and the reach of one is the whole history behind it. The
 * block's NAME rides to the far side (the attachment law): a spelled
 * name or path's last segment, or — for a bare address — the name the
 * partition gives it; a record the partition does not name rides
 * nameless. */
const carriedOf = (ctx: Readonly<{ read: BlockReader; registers: Registers; ring?: string }>, spelled: readonly string[]): Readonly<{ refused: HandlerOutcome } | Carried> => {
  const blocks: Hash[] = []
  const names: { [address: string]: string } = {}
  for (const word of spelled) {
    // a bare file name falls to the ring's cwd, as it does for load: the
    // model stands beside its programs and names their files bare
    const bare = ctx.ring !== undefined && !word.includes("/") && readHashText(word) === undefined
    const spelledAddress = readHashText(word)
    // a spelled address that is no record here may be a payload's KEY the
    // partition knows — the file it names travels as its descriptor
    const known = spelledAddress === undefined || ctx.read(spelledAddress) !== undefined ? undefined : inDisk(ctx.read, ctx.registers, spelledAddress)
    const address = known?.address ?? resolve(ctx.read, ctx.registers, word) ?? (bare ? resolve(ctx.read, ctx.registers, `${ctx.ring}/${word}`) : undefined)
    const block = address === undefined ? undefined : ctx.read(address)
    if (address === undefined || block === undefined) {
      return {
        refused: failure("deliver_block_unknown", {
          observed: word.slice(0, 80),
          expected: "blocks: standing names, paths (disk/workspace/trip) or sha256:… addresses of records on this tape",
        }),
      }
    }
    if (TRACE_KINDS.includes(block.body.kind)) {
      return {
        refused: failure("deliver_block_invalid", {
          observed: block.body.kind,
          hint: "a trace record never travels — a machine's thinking enters a tape only through its own gesture; carry standing material: a file, a folder, a data record",
        }),
      }
    }
    if (!blocks.includes(address)) blocks.push(address)
    const name = spelledAddress === undefined ? word.split("/").filter((held) => held !== "").pop() : (known?.name ?? inDisk(ctx.read, ctx.registers, address)?.name)
    if (name !== undefined) names[address as string] = name
  }
  return { blocks, names }
}

/** The sender's PRIOR WORD to a machine, derived from its own chain —
 * walked back from `from` (the trap frame's own address, or the tip):
 * the last deliver pair that posted to that name, or the last return act
 * that returned to it — the address of the word as it stands on the far
 * tape. THE MOMENT's second spelling (§8): through a relay the far edge
 * is not seen, so a word leads with the sender's own prior word — the
 * same words at two moments stay two events (led by nothing they would
 * collapse into one record), and order rides in the record: the second
 * cannot land before the first it leads with. */
const priorWordTo = (read: BlockReader, from: Hash | undefined, to: string): Hash | undefined => {
  let cursor = from
  while (cursor !== undefined) {
    const block = read(cursor)
    if (block === undefined) return undefined
    if (block.body.kind === "result") {
      const record = recordOfContent(block.body.content)
      const posted = record?.["posted"]
      const input = record?.["input"]
      if (posted === to && typeof input === "string") return readHashText(input)
      cursor = block.parents[0]
    } else if (block.body.kind === "output") {
      if (block.body.completion.stop === "policy" && block.provenance === "world") {
        const returned = recordOfContent(block.body.completion.content)?.["returned"]
        if (Array.isArray(returned)) {
          for (const act of [...returned].reverse()) {
            if (isJsonRecord(act) && act["to"] === to && typeof act["input"] === "string") return readHashText(act["input"])
          }
        }
      }
      cursor = block.parents.find((parent) => {
        const held = read(parent)
        return held?.body.kind === "output" || held?.body.kind === "result"
      })
    } else return undefined
  }
  return undefined
}

/** What the instrument and the return program share: this machine's
 * identity, its roster, its plane, its ring, its clocks. */
export type PeerSeat = Readonly<{ identity: PeerIdentity; roster: () => Roster; bytes: Bytes; ring?: string; budgetMs?: number; fetcher?: typeof globalThis.fetch }>

/** THE ONE LANDING on a far machine, shared by the instrument and the
 * return program: the moment read off the far door (momentOf's one law),
 * the word wearing this machine's name, the signed root, ONE bundle —
 * the carried records in landing order, the word, the root, then every
 * payload the plane holds — streamed through the far door's one verb.
 * The outcome is a fact (the far address, what travelled) or the fault
 * that teaches. */
const landWord = async (
  seat: PeerSeat,
  read: BlockReader,
  to: string,
  parts: readonly Part[],
  carried: Carried,
  returned: Hash | undefined,
  from: Hash | undefined,
): Promise<Readonly<{ input: Hash; carried: number; payloads: number } | { fault: HandlerOutcome }>> => {
  const fetcher = seat.fetcher ?? globalThis.fetch
  const budgetMs = seat.budgetMs ?? 30_000
  const roster = seat.roster()
  const entry = roster[to]
  if (entry === undefined) {
    return {
      fault: failure("peer_unknown", {
        observed: to.slice(0, 24),
        hint: "this machine's roster holds no such name — `load peers` lists the machines it knows; knowing one is the operator's act (peer.ts add)",
      }),
    }
  }
  // THE ROAD: the machine's own door when it has a place; else the MAIL
  // of a relay it reads (the symmetric link, §8: a machine behind a
  // wall opens the socket itself and pulls); else no road
  const relay = entry.url === undefined && entry.via !== undefined ? roster[entry.via] : undefined
  const mailbox = relay?.url
  if (entry.url === undefined && mailbox === undefined) {
    return {
      fault: failure("peer_unreachable", {
        peer: to,
        hint: "the roster knows this machine's name but no place and no relay with a place — it can write here; nothing can be sent there until the operator adds its url or a `via`",
      }),
    }
  }
  try {
    // the moment this word leads with: the far edge as this sender sees
    // it now — an edge points only at what stands there; through a relay
    // no edge is seen, and the word leads with the sender's own prior
    // word to that machine (nothing, for the first)
    let moment: Hash | undefined = priorWordTo(read, from, to)
    if (entry.url !== undefined) {
      const far = await fetcher(`${entry.url}/trace`, { signal: AbortSignal.timeout(budgetMs) })
      if (!far.ok) return { fault: failure("peer_refused", { peer: to, status: far.status, observed: (await far.text()).slice(0, 200) }) }
      const page = (await far.json()) as Readonly<{ tip?: string; queue?: readonly string[] }>
      moment = momentOf({ ...(page.tip === undefined ? {} : { tip: page.tip as Hash }), inputQueue: (page.queue ?? []) as readonly Hash[] })
    }
    // what travels: the reach of every carried block, leaves before
    // roots; its payloads cross inside the bundle (a descriptor whose
    // payload is dead here travels as its absence and stands there as a
    // tombstone)
    const closure = closureOf(read, carried.blocks)
    const trace = closure.find((block) => TRACE_KINDS.includes(block.body.kind))
    if (trace !== undefined) {
      return { fault: failure("deliver_block_invalid", { observed: trace.id as string, hint: "the carried material reaches a trace record — a machine's thinking never travels; carry standing material alone" }) }
    }
    const payloads = new Set(closure.filter((block) => block.body.kind === "bytes" && seat.bytes.has(block.body.blob)).map((block) => (block.body as { blob: Hash }).blob as string)).size
    const content: Part[] = [
      ...parts,
      ...(Object.keys(carried.names).length === 0 ? [] : [{ kind: "json" as const, value: { attachments: carried.names } }]),
      ...carried.blocks.map((block) => ({ kind: "block" as const, block })),
    ]
    const word = peerWord(seat.identity.name, content, moment, returned)
    const top = signedDraft(seat.identity.sign(idOf(word)), "process")
    const records: Draft[] = [...closure.map(({ parents, body, provenance }) => ({ parents, body, provenance })), word, top]
    const door = entry.url !== undefined ? `${entry.url}/closure` : `${mailbox as string}/mail?to=${encodeURIComponent(to)}`
    const landed = await fetcher(door, {
      method: "POST",
      body: ReadableStream.from(bundleOf(records, seat.bytes)),
      duplex: "half",
      signal: AbortSignal.timeout(budgetMs),
    } as RequestInit)
    if (!landed.ok) return { fault: failure("peer_refused", { peer: to, status: landed.status, observed: (await landed.text()).slice(0, 200) }) }
    return { input: idOf(word), carried: closure.length, payloads }
  } catch (error) {
    return {
      fault: failure("peer_unreachable", {
        peer: to,
        observed: String(error instanceof Error ? error.message : error).slice(0, 200),
        hint: "the far door did not answer within the budget — its place may be down, or behind a wall this road cannot cross",
      }),
    }
  }
}

/**
 * DELIVER (§8): the port's own act — `Port.deliver` lands an input on
 * THIS tape — performed on another machine's tape through its door: a
 * world instrument, like run or web-fetch, never the monitor's (the
 * monitor's post mails a process image here; nothing of that mechanism
 * is this one). One-way: nothing runs here, the word runs when that
 * machine next cycles, and its reply arrives as an input naming ITS
 * peer. The roster gives the place; a name it lacks teaches the
 * operator's act, a name without a place teaches the wall.
 */
export const peerDeliver = (seat: PeerSeat): Handler => {
  return async ({ read, registers, args, call }) => {
    const input = argsOf(args)
    const to = typeof input["to"] === "string" ? input["to"] : undefined
    const note = typeof input["input"] === "string" ? input["input"] : undefined
    if (to === undefined || !isKeyName(to)) {
      return failure("deliver_target_missing", {
        ...(to === undefined ? {} : { observed: to.slice(0, 40) }),
        expected: "to: a machine's name, ed25519:<64 hex> — `load peers` lists the machines this one knows; a process on this machine is mailed with send",
      })
    }
    if (note === undefined || note === "") {
      return failure("deliver_input_missing", { expected: "input: the words to deliver — they land on that machine's tape as its input, wearing your name" })
    }
    const spelledBlocks = input["blocks"]
    if (spelledBlocks !== undefined && (!Array.isArray(spelledBlocks) || spelledBlocks.some((held) => typeof held !== "string"))) {
      return failure("deliver_blocks_invalid", { expected: 'blocks: ["disk/workspace/trip", "sha256:…"] — names, paths or addresses of standing records' })
    }
    const carried = carriedOf({ read, registers, ...(seat.ring === undefined ? {} : { ring: seat.ring }) }, (spelledBlocks ?? []) as readonly string[])
    if ("refused" in carried) return carried.refused
    const landed = await landWord(seat, read, to, [{ kind: "text", text: note }], carried, undefined, call)
    if ("fault" in landed) return landed.fault
    return {
      content: [
        {
          kind: "json",
          value: {
            posted: to,
            input: landed.input as string,
            ...(landed.carried === 0 ? {} : { carried: landed.carried, payloads: landed.payloads }),
            note: "the word stands on that machine's tape wearing your name; it runs when that machine next cycles, and its reply arrives here as an input leading with { peer } — end your turn to wait",
          },
        },
      ],
    }
  }
}

/** The `peers` partition rides a gesture's outcome the way the ring
 * does: the roster tree re-lands (idempotent — an unchanged roster
 * appends nothing) and the register moves, so `load peers` shows the
 * roster as the file stands. */
export const rosterRemounting = (handler: Handler, roster: () => Roster): Handler => {
  return async (ctx) => {
    const outcome = await handler(ctx)
    const { root, drafts } = rosterTree(roster())
    return { ...outcome, appends: [...(outcome.appends ?? []), ...drafts], writes: [...(outcome.writes ?? []), { name: PEERS_REGISTER, block: root }] }
  }
}

/** A turn's boundary on the chain: a halt, or a cut / a return — any
 * output that is not a model's trap. */
const isBoundary = (block: Block): boolean => block.body.kind === "output" && block.body.completion.stop !== "trap"

const ADDRESS_IN_PROSE = /sha256:[0-9a-f]{64}/g

/**
 * THE RETURN PROGRAM FOR A MACHINE'S WORD (§8, §13's debt along the
 * Wheeler edge, over the federation edge): a turn that a peer's word
 * woke and that RESTS — a halt, no deliver to that peer — is returned to
 * it by the machine: the halt's words travel as that peer's input,
 * leading with `{ peer, returned: <the word it answers> }`, every
 * address the words spell carried along as a block (named by the
 * partition). The class this kills was measured live twice on one
 * afternoon: a seat answered a machine's question with a halt to its
 * own operator, and the asker waited forever — the very class the
 * monitor's return program kills for a called context (a seat that
 * spelled its return as prose inside a halt). The discriminator is
 * structural and derived from the tape alone: the turn's drawn inputs
 * include a peer's word that is NOT itself a return, and the turn's
 * results show no deliver to that peer; a RETURN WAKES NO RETURN, so
 * the exchange terminates by construction — ask, answer, rest — and the
 * courtesy loop is unrepresentable. The act lands on the chain as the
 * machine's own output (`policy`, world provenance — the world's program
 * spoke, never the seat) naming what was returned where, so the next
 * look finds a boundary and a fire cannot repeat, through power-off and
 * back; a far door that refuses is recorded the same way, once, and the
 * seat sees it on its next compile.
 */
export const peerReturn = (seat: PeerSeat): RestProgram => {
  return async ({ read, registers, chain }) => {
    if (chain.status !== "open" || chain.tip === undefined) return undefined
    const halt = read(chain.tip)
    if (halt?.body.kind !== "output" || halt.body.completion.stop !== "halt" || halt.provenance !== "model") return undefined
    // the turn: from the halt back to the previous boundary — the words
    // it drew, the peers it delivered to
    const asked = new Map<string, Hash>()
    const answered = new Set<string>()
    const calls = new Map<string, string>() // a deliver output's address → its `to`
    let cursor: Hash | undefined = chain.tip
    while (cursor !== undefined) {
      const block = read(cursor)
      if (block === undefined) break
      if (block.body.kind === "output") {
        if (cursor !== chain.tip && isBoundary(block)) break
        let next: Hash | undefined
        for (const parent of block.parents) {
          const held = read(parent)
          if (held === undefined) continue
          if (next === undefined && (held.body.kind === "output" || held.body.kind === "result")) next = parent
          else if (held.body.kind === "input") {
            const speaker = speakerOf(held.body)
            if (speaker !== undefined && returnedOf(held.body) === undefined && !asked.has(speaker)) asked.set(speaker, parent)
          }
        }
        for (const call of block.body.completion.calls ?? (block.body.completion.call === undefined ? [] : [block.body.completion.call])) {
          const to = call.tool === "deliver" ? argsOf(call.args)["to"] : undefined
          if (typeof to === "string") calls.set(cursor as string, to)
        }
        cursor = next
      } else if (block.body.kind === "result") {
        const to = calls.get(block.body.call as string) ?? (() => {
          const output = read(block.body.call)
          if (output?.body.kind !== "output") return undefined
          const held = output.body.completion.calls?.[block.body.at ?? 0] ?? output.body.completion.call
          const spelled = held?.tool === "deliver" ? argsOf(held.args)["to"] : undefined
          return typeof spelled === "string" ? spelled : undefined
        })()
        if (to !== undefined && typeof recordOfContent(block.body.content)?.["posted"] === "string") answered.add(to)
        cursor = block.parents[0]
      } else break
    }
    const owed = [...asked].filter(([peer]) => !answered.has(peer))
    if (owed.length === 0) return undefined
    // the rest's words, and every address they spell — carried as blocks
    const text = halt.body.completion.content
      .filter((part): part is Extract<Part, { kind: "text" }> => part.kind === "text")
      .map((part) => part.text)
      .join("")
    const spelled = [...new Set(text.match(ADDRESS_IN_PROSE) ?? [])].filter((address) => {
      const block = read(address as Hash)
      if (block !== undefined) return !TRACE_KINDS.includes(block.body.kind)
      return inDisk(read, registers, address as Hash) !== undefined // a payload's key the partition names
    })
    const carried = carriedOf({ read, registers }, spelled)
    const blocks: Carried = "refused" in carried ? { blocks: [], names: {} } : carried
    const returned: { to: string; over: string; input?: string; fault?: string }[] = []
    for (const [peer, word] of owed) {
      const landed = await landWord(seat, read, peer, text === "" ? [] : [{ kind: "text", text }], blocks, word, chain.tip)
      returned.push({ to: peer, over: word as string, ...("fault" in landed ? { fault: String(recordOfContent(landed.fault.content)?.["fault"] ?? "peer_unreachable") } : { input: landed.input as string }) })
    }
    return {
      appends: [draftOf({ kind: "output", completion: { stop: "policy", content: [{ kind: "json", value: { returned } }] } }, "world", chain.tip)],
    }
  }
}

/**
 * THE SYMMETRIC LINK (§8): a machine behind a wall has a name and no
 * place — nobody can write its door — so it OPENS the socket itself: for
 * every relay its roster names (`via`), it holds a WebSocket to that
 * relay's door (the notices that carry no data) and, on each notice and
 * on each connect, pulls its mail — the bundles other machines left for
 * it — and pours each into its OWN door: the sender's signature is
 * verified here, admission is by this machine's roster, the moment and
 * the order ride in the records, a repeat is the same record (a restart
 * re-pulls everything, idempotent). The relay is trusted for
 * availability alone — it reads what it holds, and sealing the letters
 * to the recipient's key is a floor of its own. The world's program,
 * like revival: it lives beside the door, never in the machine.
 */
export const pullMail = (
  seat: Readonly<{ identity: PeerIdentity; roster: () => Roster; door: string; intervalMs?: number; fetcher?: typeof globalThis.fetch }>,
): (() => void) => {
  const fetcher = seat.fetcher ?? globalThis.fetch
  const intervalMs = seat.intervalMs ?? 10_000
  const seen = new Set<string>()
  const sockets = new Map<string, WebSocket>()
  let stopped = false
  const pull = async (place: string): Promise<void> => {
    try {
      const res = await fetcher(`${place}/mail?to=${encodeURIComponent(seat.identity.name)}`, { signal: AbortSignal.timeout(30_000) })
      if (!res.ok) return
      const page = (await res.json()) as Readonly<{ mail: readonly Readonly<{ id: string; bundle: string }>[] }>
      for (const letter of page.mail) {
        if (seen.has(letter.id)) continue
        const bundle = await fetcher(`${place}/blob?descriptor=${encodeURIComponent(letter.bundle)}`, { signal: AbortSignal.timeout(600_000) })
        if (!bundle.ok || bundle.body === null) continue
        const landed = await fetcher(`${seat.door}/closure`, { method: "POST", body: bundle.body, duplex: "half", signal: AbortSignal.timeout(600_000) } as RequestInit)
        // landed, or refused by this machine's own door (its diary says why): either way the letter is read
        if (landed.ok || (landed.status >= 400 && landed.status < 500)) seen.add(letter.id)
      }
    } catch {
      /* the relay is away; the next notice or tick pulls again */
    }
  }
  const tick = (): void => {
    if (stopped) return
    const roster = seat.roster()
    const relays = new Set(Object.values(roster).map((entry) => entry.via).filter((via): via is string => via !== undefined))
    for (const relay of relays) {
      const place = roster[relay]?.url
      if (place === undefined || sockets.has(relay)) continue
      let socket: WebSocket
      try {
        socket = new WebSocket(`${place.replace(/^http/, "ws")}/events`)
      } catch {
        continue
      }
      sockets.set(relay, socket)
      socket.addEventListener("open", () => void pull(place))
      socket.addEventListener("message", (event) => {
        try {
          const notice = JSON.parse(String(event.data)) as { kind?: string }
          if (notice.kind === "tape") void pull(place)
        } catch {
          /* not a notice */
        }
      })
      socket.addEventListener("close", () => sockets.delete(relay))
      socket.addEventListener("error", () => sockets.delete(relay))
    }
  }
  const timer = setInterval(tick, intervalMs)
  tick()
  return () => {
    stopped = true
    clearInterval(timer)
    for (const socket of sockets.values()) socket.close()
    sockets.clear()
  }
}
