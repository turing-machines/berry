import { createPrivateKey, createPublicKey, generateKeyPairSync, sign } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { Address } from "../memory/address.ts"
import type { Content, Part } from "../memory/block.ts"
import { Block, BlockDraft } from "../memory/block.ts"
import { Bundle } from "../memory/bundle.ts"
import type { Json } from "../memory/codec.ts"
import { CanonicalCodec } from "../memory/codec.ts"
import { Graph } from "../memory/graph.ts"
import type { Memory } from "../memory/memory.ts"
import type { ToolDefinition } from "../processor/port.ts"
import type { Signature } from "./sign.ts"
import { isKeyName, preimageOf, signatureOf, signedDraft, verifySignature } from "./sign.ts"
import type { Tool, ToolInvocation } from "./tool.ts"
import { toolArguments } from "./tool.ts"

/**
 * Peers (§12): another machine, named by its public key. Identity mints at
 * first use and lives BESIDE the root (`peer.key`), never in Memory —
 * authenticity is a door concern, and as AUTHORITY it is unrepresentable
 * inside the record by design. The name is the key spelled like an address,
 * algorithm first: `ed25519:<64 hex>` — it stands in a peer's roster and in
 * every signature value's `key`. The private half stays behind this closure —
 * used, never seen: the signer attests ADDRESSES (world/sign.ts — the one
 * value, the one verdict) and nothing else.
 *
 * Beside the identity stand the ROSTER (the machines this one knows), the
 * MESSAGE (a peer's word names its sender in content), THE DOOR's admission
 * (PeerDoor — the world half of `POST /peer`) and the far road of `deliver` —
 * the whole of what the world layer knows about peers, in one place.
 */

export type PeerIdentity = Readonly<{
  /** the machine's public name: `ed25519:<64 hex>` — hand it to a peer's roster */
  name: string
  /** attest an address: the one signature value, this machine's key */
  sign: (over: Address) => Signature
}>

/** Load the machine's identity from `<dir>/peer.key`, minting one on first
 * use — the way the machine directory itself appears at first boot. */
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
 * THE ROSTER: the machines this one KNOWS — data beside the root, never in
 * it. Knowing is the operator's act: a roster the model could re-bind would
 * let one peer's word introduce another — so the file is the truth. One
 * file, `peers.json`: `{ "<name>": { url?, note? } }` — the NAME is the key
 * (identity), the PLACE is a separate fact: a machine behind a wall has a
 * name and no place — it may write here, and nothing can be sent there. THE
 * FILE IS READ LIVE: the door admits by it at every bundle and `deliver`
 * reads it at every use, so an added peer takes effect at once. A roster
 * that fails to read at power-on refuses the boot; one that breaks while
 * the machine runs keeps the last good reading — the door never widens on a
 * torn file.
 */
export type Roster = Readonly<{ [name: string]: Readonly<{ url?: string; note?: string }> }>

export const ROSTER_FILE = "peers.json"

/** Read `<dir>/peers.json`; no file is an empty roster; a malformed one
 * refuses loudly — a mistyped name never matches a signature's key and
 * would stay silently deaf. */
export const readRoster = (dir: string): Roster => {
  const path = join(dir, ROSTER_FILE)
  if (!existsSync(path)) return {}
  let value: unknown
  try {
    value = JSON.parse(readFileSync(path, "utf8"))
  } catch (error) {
    throw new Error(`roster: ${path} is not JSON — ${error instanceof Error ? error.message.slice(0, 120) : "unreadable"}`)
  }
  if (!CanonicalCodec.isRecord(value)) throw new Error(`roster: ${path} must be { "<ed25519:…>": { url?, note? } } — one entry per machine this one knows`)
  const out: { [name: string]: Roster[string] } = {}
  for (const [name, entry] of Object.entries(value)) {
    if (!isKeyName(name)) {
      throw new Error(`roster: ${JSON.stringify(name.slice(0, 24))} is not a machine's name — ed25519:<64 hex>, the name \`peer.ts id\` prints on that machine`)
    }
    const row = CanonicalCodec.isRecord(entry) ? entry : {}
    const url = row["url"]
    const note = row["note"]
    if (url !== undefined && (typeof url !== "string" || !/^https?:\/\//.test(url))) {
      throw new Error(`roster: ${name.slice(0, 24)}… has no usable url — an absolute http(s) URL of that machine's door, or none`)
    }
    out[name] = {
      ...(url === undefined ? {} : { url: url.replace(/\/+$/, "") }),
      ...(typeof note === "string" ? { note } : {}),
    }
  }
  return out
}

/** The roster as a LIVE reader: `<dir>/peers.json` re-read when its mtime
 * moves, the last good reading kept when a later read fails. The first
 * reading happens at once — a malformed file refuses the boot. */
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

/**
 * A PEER'S MESSAGE NAMES ITS SENDER: the record's first json part carries
 * `{ peer: name }`. The sender writes it (a bundle commits verbatim — the
 * same address on every machine), the door checks it against the key that
 * signed the root, and the model and the client read WHO spoke where the
 * words stand: the compile carries content, never provenance, so a name
 * that rode only in provenance would be a name nobody could read. On the
 * graph machine the message is inert DATA — stored data stays off the
 * primary line (§6) — and the receiving door commits its own input that
 * re-speaks the content on the standing line.
 */
export const peerMessage = (sender: string, content: Content): BlockDraft =>
  BlockDraft.data([{ kind: "json", value: { peer: sender } }, ...content], "world")

/** The one reader of a word's sender: a machine's name in the leading json
 * part of a data message or of the door's committed input, or nothing. */
export const senderOf = (block: Block): string | undefined => {
  if (block.body.kind !== "data" && block.body.kind !== "input") return undefined
  const part = block.body.content.find((held) => held.kind === "json")
  if (part?.kind !== "json" || !CanonicalCodec.isRecord(part.value)) return undefined
  const held = part.value["peer"]
  return typeof held === "string" && isKeyName(held) ? held : undefined
}

/** A machine's thinking enters a record only through its own gesture: no
 * trace record — input, output, result — ever crosses the peer boundary. */
const TRACE_KINDS: readonly string[] = ["input", "output", "result"]

const fault = (code: string, message: string): Content => [{ kind: "json", value: { ok: false, error: { code, message } } }]

export type PeerAdmission =
  | Readonly<{ ok: true; message: string; already?: true }>
  | Readonly<{ refused: string; hint: string }>

export type PeerDoorOptions = Readonly<{
  memory: Memory
  roster: () => Roster
  /** the standing line's tip — the replay fence walks it */
  head: () => Address
  /** commit one machine-side word on the line (staged while a pass runs) */
  word: (content: Content) => void
}>

/**
 * THE DOOR'S ADMISSION (§12): one signed closed Bundle, its single root the
 * signature record over a data message wearing the signing key's name. The
 * door verifies, admits by its own roster, imports the closure, and commits
 * ONE ordinary input on the standing line — the message content plus one
 * typed edge to the signature record. That edge is the replay fence: a
 * re-delivered bundle finds its standing input in the record and commits
 * nothing. Total: hostile bytes answer a refusal, never a throw.
 */
export class PeerDoor {
  readonly #memory: Memory
  readonly #roster: () => Roster
  readonly #head: () => Address
  readonly #word: (content: Content) => void
  /** words staged at the door but not yet visible on the line — the
   * volatile half of the replay fence; the record is the durable half */
  readonly #staged = new Set<string>()

  constructor(options: PeerDoorOptions) {
    this.#memory = options.memory
    this.#roster = options.roster
    this.#head = options.head
    this.#word = options.word
  }

  admit(bytes: Uint8Array): PeerAdmission {
    let bundle: Bundle
    try {
      bundle = Bundle.decode(bytes)
    } catch (error) {
      return { refused: "peer_bundle_invalid", hint: error instanceof Error ? error.message.slice(0, 200) : "not a Berry bundle" }
    }
    const root = bundle.closure.roots[0]
    if (root === undefined || bundle.closure.roots.length !== 1) {
      return { refused: "peer_bundle_invalid", hint: "a peer word is one bundle with one root: the signature record" }
    }
    const entries = new Map(bundle.closure.entries.map((entry) => [entry.address.value, entry] as const))
    const rootEntry = entries.get(root.value)
    const signature = rootEntry instanceof Block ? signatureOf(rootEntry) : undefined
    if (signature === undefined) {
      return { refused: "peer_bundle_invalid", hint: "the root is not a signature record: { signature: { over, key, sig } } with `over` as its block part" }
    }
    if (!verifySignature(signature)) {
      return { refused: "peer_signature_invalid", hint: "the signature does not verify over its address under its key" }
    }
    if (this.#roster()[signature.key] === undefined) {
      return { refused: "peer_unknown", hint: "this machine's roster holds no such name — knowing a machine is the operator's act (peer.ts add)" }
    }
    const message = entries.get(signature.over.value)
    if (!(message instanceof Block) || message.body.kind !== "data") {
      return { refused: "peer_bundle_invalid", hint: "the signed address does not name a data message record inside the bundle" }
    }
    if (senderOf(message) !== signature.key) {
      return { refused: "peer_sender_mismatch", hint: "the message's { peer } name must equal the signing key" }
    }
    const trace = bundle.closure.entries.find((entry) => entry instanceof Block && TRACE_KINDS.includes(entry.body.kind))
    if (trace !== undefined) {
      return { refused: "peer_content_invalid", hint: "a trace record never travels — a machine's thinking enters a record only through its own gesture; carry stored material alone" }
    }
    try {
      bundle.import(this.#memory)
    } catch (error) {
      return { refused: "peer_bundle_invalid", hint: error instanceof Error ? error.message.slice(0, 200) : "the closure did not import" }
    }
    if (this.#staged.has(root.value) || this.#delivered(root)) {
      return { ok: true, message: signature.over.value, already: true }
    }
    this.#staged.add(root.value)
    this.#word([...message.body.content, { kind: "block", block: root }])
    return { ok: true, message: signature.over.value }
  }

  /** The durable replay fence: an input on the standing line already
   * carrying the signature record as a typed content edge. */
  #delivered(root: Address): boolean {
    const seen = new Set<string>()
    let cursor: Address | undefined = this.#head()
    while (cursor !== undefined && !seen.has(cursor.value)) {
      seen.add(cursor.value)
      const block = this.#memory.get(cursor)
      if (block === undefined) return false
      if (block.body.kind === "input" && block.body.content.some((part) => part.kind === "block" && part.block.equals(root))) {
        this.#staged.delete(root.value)
        return true
      }
      cursor = block.parents[0]
    }
    return false
  }
}

export type PeerToolOptions = Readonly<{
  identity: PeerIdentity
  roster: () => Roster
  memory: Memory
  timeoutMs?: number
  fetcher?: typeof globalThis.fetch
}>

/**
 * DELIVER (§12): the door's own act — committing an input — performed on
 * another machine through its door: a world Tool, like run or web-fetch.
 * One-way: nothing runs here; the word runs when that machine next cycles,
 * and its reply arrives as an input leading with { peer }. The message and
 * its signature commit in local Memory first — the durable record of what
 * was said — and the result carries the message as a typed block value, so
 * the sent word stays reachable from the line that spoke it.
 */
export class Deliver implements Tool {
  readonly definition: ToolDefinition = {
    name: "deliver",
    description: "Deliver words to ANOTHER MACHINE, by its name (ed25519:…, as `peers` lists it or as an arriving message's leading { peer } spells it). Your words commit on that machine's record as an input wearing your name and run when that machine next cycles; its reply arrives here later as an input leading with { peer } — end your turn to wait for it. One-way: nothing runs here, the recorded result is the receipt. To hand that machine a stored value, CARRY it in `blocks` by its exact visible address — never paste its contents into input: each carried block commits there under the same address and the words can name it. A trace record never travels.",
    parameters: {
      type: "object",
      properties: {
        to: { type: "string", description: "a machine's name: ed25519:<64 hex>" },
        input: { type: "string", description: "the words to deliver — that machine's next input" },
        blocks: {
          type: "array",
          items: { type: "string" },
          description: "stored values to carry along, each one exact visible address (sha256:… or #…); the whole closure of each travels, payloads included",
        },
      },
      required: ["to", "input"],
      additionalProperties: false,
    },
  }

  readonly #options: PeerToolOptions

  constructor(options: PeerToolOptions) {
    this.#options = options
  }

  async invoke(args: Json, signal?: AbortSignal, invocation?: ToolInvocation): Promise<Content> {
    const fields = toolArguments(this.definition, args)
    const to = fields["to"]
    const input = fields["input"]
    if (typeof to !== "string" || !isKeyName(to)) {
      return fault("deliver_target_missing", "to: a machine's name, ed25519:<64 hex> — `peers` lists the machines this one knows")
    }
    if (typeof input !== "string" || input === "") {
      return fault("deliver_input_missing", "input: the words to deliver — they commit on that machine's record as its input, wearing your name")
    }
    const written = fields["blocks"]
    if (written !== undefined && (!Array.isArray(written) || written.some((held) => typeof held !== "string"))) {
      return fault("deliver_blocks_invalid", 'blocks: ["sha256:…"] — exact visible addresses of stored values')
    }
    const memory = this.#options.memory
    const carried: Address[] = []
    for (const spelling of (written ?? []) as readonly string[]) {
      const resolved = invocation?.references.get(spelling) ?? this.#parsed(spelling)
      if (resolved === undefined || memory.get(resolved) === undefined) {
        return fault("deliver_block_unknown", `blocks: ${spelling.slice(0, 80)} does not name a standing Block — carry exact visible addresses`)
      }
      if (!carried.some((held) => held.equals(resolved))) carried.push(resolved)
    }
    if (carried.length > 0) {
      const reach = new Graph(memory).closure(carried)
      const trace = reach.entries.find((entry) => entry instanceof Block && TRACE_KINDS.includes(entry.body.kind))
      if (trace !== undefined) {
        return fault("deliver_block_invalid", "the carried material reaches a trace record — a machine's thinking never travels; carry stored material alone")
      }
    }
    const roster = this.#options.roster()
    const entry = roster[to]
    if (entry === undefined) {
      return fault("peer_unknown", "this machine's roster holds no such name — `peers` lists the machines it knows; knowing one is the operator's act (peer.ts add)")
    }
    if (entry.url === undefined) {
      return fault("peer_unreachable", "the roster knows this machine's name but no place — it can write here; nothing can be sent there until the operator adds its url")
    }
    const message = memory.append(peerMessage(this.#options.identity.name, [
      { kind: "text", text: input },
      ...carried.map((block): Part => ({ kind: "block", block })),
    ]))
    const signature = memory.append(signedDraft(this.#options.identity.sign(message)))
    const bytes = Bundle.export(memory, [signature]).encode()
    const timeoutMs = this.#options.timeoutMs ?? 30_000
    const fetcher = this.#options.fetcher ?? globalThis.fetch
    const lease = signal === undefined ? AbortSignal.timeout(timeoutMs) : AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
    let answer: Response
    try {
      answer = await fetcher(`${entry.url}/peer`, {
        method: "POST",
        headers: { "content-type": "application/octet-stream" },
        body: bytes,
        signal: lease,
      })
    } catch (error) {
      return fault("peer_unreachable", `the far door did not answer within the budget — ${error instanceof Error ? error.message.slice(0, 160) : "unreachable"}`)
    }
    if (!answer.ok) {
      const observed = (await answer.text().catch(() => "")).slice(0, 200)
      return fault("peer_refused", `the far door refused with HTTP ${answer.status}${observed === "" ? "" : ` — ${observed}`}`)
    }
    const receipt = (await answer.json().catch(() => ({}))) as Readonly<{ already?: boolean }>
    return [
      {
        kind: "json",
        value: {
          ok: true,
          posted: to,
          ...(receipt.already === true ? { already: true } : {}),
          ...(carried.length === 0 ? {} : { carried: carried.length }),
          note: "the word stands on that machine's record wearing your name; it runs when that machine next cycles, and its reply arrives here as an input leading with { peer } — end your turn to wait",
        },
      },
      { kind: "block", block: message },
    ]
  }

  #parsed(spelling: string): Address | undefined {
    try {
      return Address.parse(spelling)
    } catch {
      return undefined
    }
  }
}

/** The live roster as an ordinary read: the machines this one knows, and
 * its own name — what `deliver` addresses and a peer's roster needs. */
export class Peers implements Tool {
  readonly definition: ToolDefinition = {
    name: "peers",
    description: "List the machines this one knows: each network name (ed25519:…) with its reachable url and the operator's note, plus this machine's own name — the name to hand a peer's operator. The roster is the operator's file; deliver speaks to a listed name.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
  }

  readonly #identity: PeerIdentity
  readonly #roster: () => Roster

  constructor(options: Readonly<{ identity: PeerIdentity; roster: () => Roster }>) {
    this.#identity = options.identity
    this.#roster = options.roster
  }

  invoke(args: Json): Promise<Content> {
    toolArguments(this.definition, args)
    const roster = this.#roster()
    return Promise.resolve([{ kind: "json", value: { ok: true, self: this.#identity.name, peers: roster as unknown as Json } }])
  }
}
