import { createPrivateKey, createPublicKey, generateKeyPairSync, sign } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { Hash } from "../tape/hash.ts"
import { isJsonRecord, parseAddress } from "../tape/hash.ts"
import type { Block, Body, Content, Draft, Part } from "../tape/block.ts"
import { TRACE_KINDS, blockAddressesOf, draftOf, idOf, manifestOf, recordOfContent, textOfBody } from "../tape/block.ts"
import type { BlobStore } from "../tape/blob-store.ts"
import type { Signature } from "../tape/sign.ts"
import { isKeyName, preimageOf, signedDraft } from "../tape/sign.ts"
import type { BlockReader } from "../tape/closure.ts"
import { closureOf } from "../tape/closure.ts"
import { bundleOf } from "../tape/bundle.ts"
import { callOf, predecessorOf, walkWindow } from "../processor/chain.ts"
import type { Handler, HandlerOutcome, ToolDefinition } from "../processor/handler.ts"
import type { Dispatcher } from "../processor/policy.ts"
import { argsOf, faultOf, messageOf } from "../processor/handler.ts"
import { resolve } from "../processor/resolve.ts"
import type { Registers } from "../processor/registers.ts"
import { writeRegister } from "../processor/registers.ts"
import { DISK_REGISTER, partitionRemounting } from "./disk.ts"
import type { Port } from "./port.ts"
import type { Clock } from "./clock.ts"
import { timestamped } from "./clock.ts"
import { treeOf } from "./tree.ts"

/**
 * Peers (§8): another machine, named by its public key. Identity assigns
 * at first use and lives BESIDE the tape (peer.key), never on it —
 * authenticity is an endpoint concern, and as AUTHORITY it is unrepresentable
 * inside the tape by design. The name is the key written like an
 * address, algorithm first: `ed25519:<64 hex>` — it stands in a peer's
 * roster and in every signature value's `key`. The private half stays
 * behind this closure — used, never seen: the signer attests ADDRESSES
 * (tape/sign.ts — the one value, the one verdict) and nothing else.
 *
 * Beside the identity stand the ROSTER (the machines this one knows),
 * the MESSAGE (a peer's input names its sender) and the far road of
 * `send` (the world's port to another machine's endpoint) — the whole of
 * what the world layer knows about peers, in one place.
 */

export type PeerIdentity = Readonly<{
  /** the machine's public name: `ed25519:<64 hex>` — hand it to a peer's roster */
  name: string
  /** attest an address: the one signature value, this machine's key */
  sign: (over: Hash) => Signature
}>

/** Load the machine's identity from `<dir>/peer.key`, assigning one on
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
 * relation): a roster the model could re-bind would let one peer's message
 * introduce another — so the file is the truth, and the `peers`
 * partition the model reads is its projection. One file, `peers.json`:
 * `{ "<name>": { url?, note? } }` — the NAME is the key (identity), the
 * PLACE is a separate fact: a machine behind a wall has a name and no
 * place — it may write here, and nothing can be sent there until a
 * link it opens itself carries the message. THE FILE IS READ LIVE: the
 * endpoint admits by it at every bundle, deliver and the return program
 * read it at every use, and its entries commit as the `peers` partition
 * (`load peers` lists the machines this one knows) whenever a tool call
 * looks — so `peer.ts add` takes effect at once (three live
 * introductions in one evening each cost a restart while the roster was
 * a power-on read). A roster that fails to read at power-on refuses the
 * boot; one that breaks while the machine runs keeps the last good
 * reading — the endpoint never widens on a torn file.
 */
/** An entry: the place of the machine's endpoint (`url`), or the NAME of a
 * relay that holds its mail (`via` — a machine behind a wall: it reads
 * the relay, nobody writes it), or neither (it may write here, nothing
 * reaches it); `note` is the operator's. */
export type Roster = Readonly<{ [name: string]: Readonly<{ url?: string; via?: string; note?: string }> }>

export const ROSTER_FILE = "peers.json"

/** The partition's register name, one statement: `load peers`. */
export const PEERS_REGISTER = "peers"

/** Read `<dir>/peers.json`; no file is an empty roster; a malformed one
 * refuses at power-on, loudly — a mistyped name never matches a
 * signature's key and would stay silently deaf. */
export const readRoster = (dir: string): Roster => {
  const path = join(dir, ROSTER_FILE)
  if (!existsSync(path)) return {}
  let value: unknown
  try {
    value = JSON.parse(readFileSync(path, "utf8"))
  } catch (error) {
    throw new Error(`roster: ${path} is not JSON — ${messageOf(error).slice(0, 120)}`)
  }
  if (!isJsonRecord(value)) throw new Error(`roster: ${path} must be { "<ed25519:…>": { url?, via?, note? } } — one entry per machine this one knows`)
  const out: { [name: string]: Roster[string] } = {}
  for (const [name, entry] of Object.entries(value)) {
    if (!isKeyName(name)) {
      throw new Error(`roster: ${JSON.stringify(name.slice(0, 24))} is not a machine's name — ed25519:<64 hex>, the name \`peer.ts id\` prints on that machine`)
    }
    const row = isJsonRecord(entry) ? entry : {}
    const url = row["url"]
    const via = row["via"]
    const note = row["note"]
    if (url !== undefined && (typeof url !== "string" || !/^https?:\/\//.test(url))) {
      throw new Error(`roster: ${name.slice(0, 24)}… has no usable url — an absolute http(s) URL of that machine's endpoint, or none`)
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
      /* the last good reading stands — the endpoint never widens on a torn file */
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
 * catalog commits by. `load peers` lists them; `load peers/<name>` reads
 * one; `send { to: <name> }` speaks to it. */
export const rosterTree = (roster: Roster): Readonly<{ root: Hash; drafts: readonly Draft[] }> =>
  treeOf(Object.fromEntries(Object.entries(roster).map(([name, entry]) => [name, JSON.stringify(entry)])))

/** The partition's one target: the roster tree commits (idempotent — an
 * unchanged roster appends nothing) and the register moves. Power-on
 * and the endpoint's remount speak through here; a tool call's outcome speaks
 * the same act as appends and writes (rosterRemounting). */
export const mountRoster = (registers: Registers, port: Pick<Port, "commit">, roster: Roster): void => {
  const { root, drafts } = rosterTree(roster)
  port.commit(drafts)
  writeRegister(registers, { name: PEERS_REGISTER, block: root })
}

/**
 * A PEER'S MESSAGE NAMES ITS SENDER: the input's first json part carries
 * `{ peer: name }`. The sender writes it (a bundle commits verbatim — the
 * same address on every machine), the endpoint checks it against the key
 * that signed the root, and the model and the client read WHO spoke
 * where the words stand: the compile carries content, never
 * provenance, so a name that rode only in provenance would be a name
 * nobody could read — a running program's messages say `{ process }`
 * the same way. What it leads with is the sender's (§8) — both
 * coordinates: the predecessor, and the reading of the sender's own clock, timestamped
 * here once as the message is composed (a message's Date: is the sender's)
 * and committed verbatim on every machine.
 */
export const peerMessage = (sender: string, content: Content, lead: Readonly<{ predecessor?: Hash; inReplyTo?: Hash; clock?: Clock }> = {}): Draft =>
  draftOf(
    {
      kind: "input",
      content: timestamped([{ kind: "json", value: { peer: sender, ...(lead.inReplyTo === undefined ? {} : { inReplyTo: lead.inReplyTo as string }) } }, ...content], lead.clock),
    },
    "process",
    ...(lead.predecessor === undefined ? [] : [lead.predecessor]),
  )

/** The one reader of a message's sender: a machine's name in the leading
 * json part, or nothing. */
export const senderOf = (body: Body): string | undefined => {
  if (body.kind !== "input") return undefined
  const held = recordOfContent(body.content)?.["peer"]
  return typeof held === "string" && isKeyName(held) ? held : undefined
}

/** A message that RETURNS: its head names the message it answers — the return
 * program's own footprint (below), and the structural fact that stops
 * the program on the far side: a return wakes no return. */
export const inReplyToOf = (body: Body): Hash | undefined => {
  if (body.kind !== "input") return undefined
  const held = recordOfContent(body.content)?.["inReplyTo"]
  return typeof held === "string" ? parseAddress(held) : undefined
}

/** The tool's wire, resident with its handler — control rides the
 * code, never the partition. */
export const DELIVER_TOOL: ToolDefinition = {
  "name": "deliver",
  "description": "Deliver an input to ANOTHER MACHINE, by its name (ed25519:…, as `load peers` lists it or as its message's leading { peer } writes it). Your words commit on that machine's tape as an input wearing your name and run when that machine next cycles; its reply arrives here as an input leading with { peer } — end your turn to wait for it. One-way: nothing runs here, the recorded result is the ack. To hand that machine a file, a folder or a record, CARRY it in `blocks` (by name, path or sha256:… address) — never paste its contents into input: each block commits there under the same address, the words name it, and a named one appears in that machine's workspace at uploads/<name> (a folder is written whole). A note for a suspended context on THIS machine is `send`, not deliver.",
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
        "description": "stored material to carry along — a file, a workspace folder (disk/workspace/trip), a record — by name, path or sha256:… address; never a trace record"
      }
    },
    "required": [
      "to",
      "input"
    ]
  }
}

/** What the partition knows of a written address: the entry of the first
 * manifest in the `disk` tree that names it — by the RECORD's address
 * (a leaf, a descriptor, a subtree) or by a payload's KEY (a file's own
 * content hash, `sha256sum`'s word: the workspace mounts every workspace
 * file as a descriptor whose blob is exactly that) — and the name it
 * wears there, the last segment of its path. Two priors the live tapes
 * keep showing meet their mechanism here: a block the model writes by
 * address (the way `load` answered it) still commits on the far side under
 * its name (a live sender carried a video by its address, the message
 * promised uploads/<name>, and nothing stood there), and a frame the
 * model names by the hash a program printed still travels as the file
 * it is (a live model inReplyTo three `sha256sum` lines and the asker
 * read block_unknown thrice) — the same tolerance the client already
 * reads an address by. Nothing found: nameless, or no record. */
const inDisk = (read: BlockReader, registers: Registers, written: Hash): Readonly<{ address: Hash; name: string }> | undefined => {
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
      if (child === (written as string)) return { address: child as Hash, name }
      const held = read(child as Hash)
      if (held?.body.kind === "bytes" && held.body.blob === written) return { address: child as Hash, name }
      stack.push(child as Hash)
    }
  }
  return undefined
}

type Attachments = Readonly<{ blocks: readonly Hash[]; names: Readonly<{ [address: string]: string }> }>

/** The blocks a deliver carries, resolved by the one addressing law (a
 * name, a path, an address) — stored material only: a trace record
 * enters a tape only through its own tool call (§8), so the far endpoint would
 * refuse it and the reach of one is the whole history behind it. The
 * block's NAME rides to the far side (the attachment law): a written
 * name or path's last segment, or — for a bare address — the name the
 * partition gives it; a record the partition does not name rides
 * nameless. */
const attachmentsOf = (ctx: Readonly<{ read: BlockReader; registers: Registers; cwd?: string }>, written: readonly string[]): Readonly<{ refused: HandlerOutcome } | Attachments> => {
  const blocks: Hash[] = []
  const names: { [address: string]: string } = {}
  for (const reference of written) {
    // a bare file name falls to the workspace's cwd, as it does for load: the
    // model stands beside its programs and names their files bare
    const writtenAddress = parseAddress(reference)
    const bare = ctx.cwd !== undefined && !reference.includes("/") && writtenAddress === undefined
    // a written address that is no record here may be a payload's KEY the
    // partition knows — the file it names travels as its descriptor
    const known = writtenAddress === undefined || ctx.read(writtenAddress) !== undefined ? undefined : inDisk(ctx.read, ctx.registers, writtenAddress)
    const address = known?.address ?? resolve(ctx.read, ctx.registers, reference) ?? (bare ? resolve(ctx.read, ctx.registers, `${ctx.cwd}/${reference}`) : undefined)
    const block = address === undefined ? undefined : ctx.read(address)
    if (address === undefined || block === undefined) {
      return {
        refused: faultOf("deliver_block_unknown", {
          observed: reference.slice(0, 80),
          expected: "blocks: bound names, paths (disk/workspace/trip) or sha256:… addresses of records on this tape",
        }),
      }
    }
    if (TRACE_KINDS.includes(block.body.kind)) {
      return {
        refused: faultOf("deliver_block_invalid", {
          observed: block.body.kind,
          hint: "a trace record never travels — a machine's thinking enters a tape only through its own tool call; carry stored material: a file, a folder, a data record",
        }),
      }
    }
    if (!blocks.includes(address)) blocks.push(address)
    const name = writtenAddress === undefined ? reference.split("/").filter((held) => held !== "").pop() : (known?.name ?? inDisk(ctx.read, ctx.registers, address)?.name)
    if (name !== undefined) names[address as string] = name
  }
  return { blocks, names }
}

/** The sender's PRIOR MESSAGE to a machine, derived from its own chain —
 * walked back from `from` (the trap frame's own address, or the tip):
 * the last deliver pair that posted to that name, or the last return act
 * that replied to it — the address of the message as it stands on the far
 * tape. THE PREDECESSOR's second statement (§8): through a relay the far tip
 * is not seen, so a message leads with the sender's own prior message — the
 * same words at two moments stay two events (led by nothing they would
 * collapse into one record), and order rides in the record: the second
 * cannot commit before the first it leads with. */
const lastMessageTo = (read: BlockReader, from: Hash | undefined, to: string): Hash | undefined => {
  for (const { block } of walkWindow(read, from, undefined)) {
    if (block.body.kind === "result") {
      const record = recordOfContent(block.body.content)
      const input = record?.["input"]
      if (record?.["posted"] === to && typeof input === "string") return parseAddress(input)
    } else if (block.body.kind === "output" && block.body.completion.stop === "policy" && block.provenance === "world") {
      const inReplyTo = recordOfContent(block.body.completion.content)?.["replied"]
      for (const act of Array.isArray(inReplyTo) ? [...inReplyTo].reverse() : []) {
        if (isJsonRecord(act) && act["to"] === to && typeof act["input"] === "string") return parseAddress(act["input"])
      }
    }
  }
  return undefined
}

/** What the tool and the return program share: this machine's
 * identity, its roster, its blob store, its workspace, its clocks — the wall clock
 * of the world (the message's timestamp) and the budget. */
export type PeerDeps = Readonly<{ identity: PeerIdentity; roster: () => Roster; bytes: BlobStore; cwd?: string; budgetMs?: number; clock?: Clock; fetcher?: typeof globalThis.fetch }>

/** THE ONE COMMITTING on a far machine, shared by the tool and the
 * return program: the predecessor read off the far endpoint (predecessorOf's one law),
 * the message wearing this machine's name, the signed root, ONE bundle —
 * the attached records in commit order, the message, the root, then every
 * payload the blob store holds — streamed through the far endpoint's one verb.
 * The outcome is a fact (the far address, what travelled) or the fault
 * that states. */
const sendMessage = async (
  deps: PeerDeps,
  read: BlockReader,
  to: string,
  parts: readonly Part[],
  attachments: Attachments,
  inReplyTo: Hash | undefined,
  from: Hash | undefined,
): Promise<Readonly<{ input: Hash; carried: number; payloads: number } | { fault: HandlerOutcome }>> => {
  const fetcher = deps.fetcher ?? globalThis.fetch
  const budgetMs = deps.budgetMs ?? 30_000
  const roster = deps.roster()
  const entry = roster[to]
  if (entry === undefined) {
    return {
      fault: faultOf("peer_unknown", {
        observed: to.slice(0, 24),
        hint: "this machine's roster holds no such name — `load peers` lists the machines it knows; knowing one is the operator's act (peer.ts add)",
      }),
    }
  }
  // THE ROAD: the machine's own endpoint when it has a place; else the MAIL
  // of a relay it reads (the symmetric link, §8: a machine behind a
  // wall opens the socket itself and pulls); else no road
  const relay = entry.url === undefined && entry.via !== undefined ? roster[entry.via] : undefined
  const mailbox = relay?.url
  if (entry.url === undefined && mailbox === undefined) {
    return {
      fault: faultOf("peer_unreachable", {
        peer: to,
        hint: "the roster knows this machine's name but no place and no relay with a place — it can write here; nothing can be sent there until the operator adds its url or a `via`",
      }),
    }
  }
  try {
    // the predecessor this message leads with: the far tip as this sender sees
    // it now — an edge points only at what stands there; through a relay
    // no tip is seen, and the message leads with the sender's own prior
    // message to that machine (nothing, for the first)
    let predecessor: Hash | undefined = lastMessageTo(read, from, to)
    if (entry.url !== undefined) {
      const far = await fetcher(`${entry.url}/trace`, { signal: AbortSignal.timeout(budgetMs) })
      if (!far.ok) return { fault: faultOf("peer_refused", { peer: to, status: far.status, observed: (await far.text()).slice(0, 200) }) }
      const page = (await far.json()) as Readonly<{ tip?: string; queue?: readonly string[] }>
      predecessor = predecessorOf({ ...(page.tip === undefined ? {} : { tip: page.tip as Hash }), inputQueue: (page.queue ?? []) as readonly Hash[] })
    }
    // what travels: the reach of every attached block, leaves before
    // roots; its payloads cross inside the bundle (a descriptor whose
    // payload is dead here travels as its absence and stands there as a
    // tombstone)
    const closure = closureOf(read, attachments.blocks)
    const trace = closure.find((block) => TRACE_KINDS.includes(block.body.kind))
    if (trace !== undefined) {
      return { fault: faultOf("deliver_block_invalid", { observed: trace.id as string, hint: "the carried material reaches a trace record — a machine's thinking never travels; carry stored material alone" }) }
    }
    const payloads = new Set(closure.filter((block) => block.body.kind === "bytes" && deps.bytes.has(block.body.blob)).map((block) => (block.body as { blob: Hash }).blob as string)).size
    const content: Part[] = [
      ...parts,
      ...(Object.keys(attachments.names).length === 0 ? [] : [{ kind: "json" as const, value: { attachments: attachments.names } }]),
      ...attachments.blocks.map((block) => ({ kind: "block" as const, block })),
    ]
    const message = peerMessage(deps.identity.name, content, {
      ...(predecessor === undefined ? {} : { predecessor }),
      ...(inReplyTo === undefined ? {} : { inReplyTo }),
      ...(deps.clock === undefined ? {} : { clock: deps.clock }),
    })
    const top = signedDraft(deps.identity.sign(idOf(message)), "process")
    const records: readonly Draft[] = [...closure, message, top] // a block is its draft plus the id the tape assigned; the one serializer reads the draft alone
    const target = entry.url !== undefined ? `${entry.url}/closure` : `${mailbox as string}/mail?to=${encodeURIComponent(to)}`
    const committed = await fetcher(target, {
      method: "POST",
      body: ReadableStream.from(bundleOf(records, deps.bytes)),
      duplex: "half",
      signal: AbortSignal.timeout(budgetMs),
    } as RequestInit)
    if (!committed.ok) return { fault: faultOf("peer_refused", { peer: to, status: committed.status, observed: (await committed.text()).slice(0, 200) }) }
    return { input: idOf(message), carried: closure.length, payloads }
  } catch (error) {
    return {
      fault: faultOf("peer_unreachable", {
        peer: to,
        observed: messageOf(error).slice(0, 200),
        hint: "the far endpoint did not answer within the budget — its place may be down, or behind a wall this road cannot cross",
      }),
    }
  }
}

/**
 * DELIVER (§8): the port's own act — `Port.deliver` commits an input on
 * THIS tape — performed on another machine's tape through its endpoint: a
 * world tool, like run or web-fetch, never the monitor's (the
 * monitor's post mails a process image here; nothing of that mechanism
 * is this one). One-way: nothing runs here, the message runs when that
 * machine next cycles, and its reply arrives as an input naming ITS
 * peer. The roster gives the place; a name it lacks states the
 * operator's act, a name without a place states the wall.
 */
export const peerDeliver = (deps: PeerDeps): Handler => {
  return async ({ read, registers, args, call }) => {
    const input = argsOf(args)
    const to = typeof input["to"] === "string" ? input["to"] : undefined
    const note = typeof input["input"] === "string" ? input["input"] : undefined
    if (to === undefined || !isKeyName(to)) {
      return faultOf("deliver_target_missing", {
        ...(to === undefined ? {} : { observed: to.slice(0, 40) }),
        expected: "to: a machine's name, ed25519:<64 hex> — `load peers` lists the machines this one knows; a process on this machine is mailed with send",
      })
    }
    if (note === undefined || note === "") {
      return faultOf("deliver_input_missing", { expected: "input: the words to deliver — they commit on that machine's tape as its input, wearing your name" })
    }
    const writtenBlocks = input["blocks"]
    if (writtenBlocks !== undefined && (!Array.isArray(writtenBlocks) || writtenBlocks.some((held) => typeof held !== "string"))) {
      return faultOf("deliver_blocks_invalid", { expected: 'blocks: ["disk/workspace/trip", "sha256:…"] — names, paths or addresses of stored records' })
    }
    const attachments = attachmentsOf({ read, registers, ...(deps.cwd === undefined ? {} : { cwd: deps.cwd }) }, (writtenBlocks ?? []) as readonly string[])
    if ("refused" in attachments) return attachments.refused
    const committed = await sendMessage(deps, read, to, [{ kind: "text", text: note }], attachments, undefined, call)
    if ("fault" in committed) return committed.fault
    return {
      content: [
        {
          kind: "json",
          value: {
            posted: to,
            input: committed.input as string,
            ...(committed.carried === 0 ? {} : { carried: committed.carried, payloads: committed.payloads }),
            note: "the message stands on that machine's tape wearing your name; it runs when that machine next cycles, and its reply arrives here as an input leading with { peer } — end your turn to wait",
          },
        },
      ],
    }
  }
}

/** The `peers` partition rides a tool call's outcome the way the workspace
 * does (the one decorator, world/disk.ts), so `load peers` shows the
 * roster as the file stands. */
export const rosterRemounting = (handler: Handler, roster: () => Roster): Handler =>
  partitionRemounting(handler, PEERS_REGISTER, () => rosterTree(roster()))

/** A turn's boundary on the chain: a halt, or a preemption / a return — any
 * output that is not a model's trap. */
const isBoundary = (block: Block): boolean => block.body.kind === "output" && block.body.completion.stop !== "trap"

const FULL_ADDRESS_IN_TEXT = /sha256:[0-9a-f]{64}/g

/**
 * THE RETURN PROGRAM FOR A MACHINE'S MESSAGE (§8, §13's pending work along the
 * Wheeler edge, over the federation edge) — a program on the processor's
 * ONE choice seam: the dispatcher's commit branch, consulted when the
 * spine has nothing to run. A turn that a peer's message
 * woke and that IDLES — a halt, no deliver to that peer — is returned to
 * it by the machine: the halt's words travel as that peer's input,
 * leading with `{ peer, inReplyTo: <the message it answers> }`, every
 * typed reference attached by its full address (named by the partition),
 * with full addresses in older prose still tolerated. The class this
 * kills was measured live twice on one
 * afternoon: a model answered a machine's question with a halt to its
 * own operator, and the asker waited forever — the very class the
 * monitor's return program kills for a called context (a model that
 * wrote its return as prose inside a halt). The discriminator is
 * structural and derived from the tape alone: the turn's drawn inputs
 * include a peer's message that is NOT itself a return, and the turn's
 * results show no deliver to that peer; a RETURN WAKES NO RETURN, so
 * the exchange terminates by construction — ask, answer, rest — and the
 * courtesy loop is unrepresentable. The act commits on the chain as the
 * machine's own output (`policy`, world provenance — the world's program
 * spoke, never the model) naming what was replied where, so the next
 * look finds a boundary and a fire cannot repeat, through power-off and
 * back; a far endpoint that refuses is recorded the same way, once, and the
 * model sees it on its next compile.
 */
export const peerReply = (deps: PeerDeps, read: BlockReader): Dispatcher => {
  return async ({ registers, chain }) => {
    if (chain.status !== "open" || chain.tip === undefined) return undefined
    const halt = read(chain.tip)
    if (halt?.body.kind !== "output" || halt.body.completion.stop !== "halt" || halt.provenance !== "model") return undefined
    // the turn: from the halt back to the previous boundary — the words
    // it drew, the peers it delivered to (the one chain walk)
    const asked = new Map<string, Hash>()
    const answered = new Set<string>()
    for (const { block, drawn } of walkWindow(read, chain.tip, undefined)) {
      if (block.id !== chain.tip && isBoundary(block)) break
      for (const parent of drawn) {
        const message = read(parent)
        const sender = message === undefined ? undefined : senderOf(message.body)
        if (message !== undefined && sender !== undefined && inReplyToOf(message.body) === undefined && !asked.has(sender)) asked.set(sender, parent)
      }
      if (block.body.kind !== "result") continue
      const call = callOf(read, block.body.call, block.body.at ?? 0)
      const to = call?.tool === "deliver" ? argsOf(call.args)["to"] : undefined
      if (typeof to === "string" && typeof recordOfContent(block.body.content)?.["posted"] === "string") answered.add(to)
    }
    const outstanding = [...asked].filter(([peer]) => !answered.has(peer))
    if (outstanding.length === 0) return undefined
    // The idle turn's words and their typed references travel together.
    // Full addresses in older text remain tolerated. New abbreviated address
    // references need no expansion here because admission already appended
    // the full typed edge. Thus no tape-local prefix crosses federation.
    const text = textOfBody(halt.body)
    const addresses = [...new Set([...(text.match(FULL_ADDRESS_IN_TEXT) ?? []), ...blockAddressesOf(halt.body.completion.content)])].filter((address) => {
      const block = read(address as Hash)
      if (block !== undefined) return !TRACE_KINDS.includes(block.body.kind)
      return inDisk(read, registers, address as Hash) !== undefined // a payload's key the partition names
    })
    const attachments = attachmentsOf({ read, registers }, addresses)
    const blocks: Attachments = "refused" in attachments ? { blocks: [], names: {} } : attachments
    const replied: { to: string; over: string; input?: string; fault?: string }[] = []
    for (const [peer, message] of outstanding) {
      const committed = await sendMessage(deps, read, peer, text === "" ? [] : [{ kind: "text", text }], blocks, message, chain.tip)
      replied.push({ to: peer, over: message as string, ...("fault" in committed ? { fault: String(recordOfContent(committed.fault.content)?.["fault"] ?? "peer_unreachable") } : { input: committed.input as string }) })
    }
    return {
      commit: [draftOf({ kind: "output", completion: { stop: "policy", content: [{ kind: "json", value: { replied } }] } }, "world", chain.tip)],
    }
  }
}

/**
 * THE SYMMETRIC LINK (§8): a machine behind a wall has a name and no
 * place — nobody can write its endpoint — so it OPENS the socket itself: for
 * every relay its roster names (`via`), it holds a WebSocket to that
 * relay's endpoint (the notifications that carry no data) and, on each notification and
 * on each connect, pulls its mail — the bundles other machines left for
 * it — and streams each into its OWN endpoint: the sender's signature is
 * verified here, admission is by this machine's roster, the predecessor and
 * the order ride in the records, a repeat is the same record (a restart
 * re-pulls everything, idempotent). The relay is trusted for
 * availability alone — it reads what it holds, and sealing the messages
 * to the recipient's key is a floor of its own. The world's program,
 * like respawn: it lives beside the endpoint, never in the machine.
 */
export const pullMail = (
  deps: Readonly<{ identity: PeerIdentity; roster: () => Roster; endpoint: string; intervalMs?: number; fetcher?: typeof globalThis.fetch }>,
): (() => void) => {
  const fetcher = deps.fetcher ?? globalThis.fetch
  const intervalMs = deps.intervalMs ?? 10_000
  const seen = new Set<string>()
  const sockets = new Map<string, WebSocket>()
  let stopped = false
  const pull = async (place: string): Promise<void> => {
    try {
      const res = await fetcher(`${place}/mail?to=${encodeURIComponent(deps.identity.name)}`, { signal: AbortSignal.timeout(30_000) })
      if (!res.ok) return
      const page = (await res.json()) as Readonly<{ mail: readonly Readonly<{ id: string; bundle: string }>[] }>
      for (const message of page.mail) {
        if (seen.has(message.id)) continue
        const bundle = await fetcher(`${place}/blob?descriptor=${encodeURIComponent(message.bundle)}`, { signal: AbortSignal.timeout(600_000) })
        if (!bundle.ok || bundle.body === null) continue
        const committed = await fetcher(`${deps.endpoint}/closure`, { method: "POST", body: bundle.body, duplex: "half", signal: AbortSignal.timeout(600_000) } as RequestInit)
        // committed, or refused by this machine's own endpoint (its log says why): either way the message is read
        if (committed.ok || (committed.status >= 400 && committed.status < 500)) seen.add(message.id)
      }
    } catch {
      /* the relay is away; the next notification or tick pulls again */
    }
  }
  const tick = (): void => {
    if (stopped) return
    const roster = deps.roster()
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
          const notification = JSON.parse(String(event.data)) as { kind?: string }
          if (notification.kind === "tape") void pull(place)
        } catch {
          /* not a notification */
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
