import type { Hash, Json } from "../tape/hash.ts"
import { isJsonRecord } from "../tape/hash.ts"
import type { Block, Body, Content } from "../tape/block.ts"
import { blocksOf, callsOf, contentOfBody, recordOfContent } from "../tape/block.ts"
import type { BlockReader } from "../tape/closure.ts"
import type { BlobStore } from "../tape/blob-store.ts"
import { concatBytes, payloadOf } from "../tape/blob-store.ts"
import type { Registers } from "./registers.ts"
import { namesOf, spineOf } from "./registers.ts"
import type { Address, Addresses } from "./address.ts"
import { collapse, addressTokensOf, assignedIn, isAddressOf, mapAddressTokens } from "./address.ts"
import type { ToolDefinition } from "./tools.ts"
import { CALL, LOAD, frameCallOf, operandOf } from "./tools.ts"
import type { Limits } from "./limits.ts"
import { ProcessorException } from "./exceptions.ts"

/**
 * COMPILE — the window (P§4.5): a deterministic, lossy projection of the
 * closure of the registers' names into at most W characters, with the
 * relocation table beside it. V1 deterministic in (R, σ|cl(R)); V2 ≤ W;
 * V3 reads only cl(R); V4 addresses ⊆ cl(R). The policy (D5) is the base
 * cursor plus addresses: the messages are the records of base..head in
 * commit order; everything older is reachable only by address (LOAD) —
 * never the suffix of the stream (T11: a window that is a function of a
 * bounded suffix makes the processor a finite transducer). THE MESSAGES
 * ARE THE SPINE: the records from the base (exclusive) up to the head along
 * parents[0] — this computation's chain alone, O(window) reads per step
 * (H3); what hangs off the chain (a stored value, a child's records behind
 * a resume) is reached by address, never rendered. What the computation
 * must always see — its system text — is the projection of the record its
 * frame names as the declaration: the block the tag names at the top, the
 * record at `system` under a closed call. When the rendering exceeds W the
 * oldest messages collapse to their address lines first (never the
 * argument's, never the head's); a core that still exceeds W is
 * context_overflow.
 *
 * THE ARGUMENT STANDS: a computation is an activation — the answer to one
 * record, its frame — and the frame names its DECLARATION and carries its
 * ARGUMENT, as an activation record holds a pointer and the arguments
 * beside the return address. There is no code here: the memory is a graph
 * of records, an address names a record, and a record is what a
 * declaration and what a datum are alike. At the top the frame is the
 * input that woke the run (D14: the world's words wake the run, a turn of
 * words with no call ends it): the tag block is its declaration, the input
 * its argument. Under a closed call the frame is the call record: its
 * `system` operand is an ADDRESS — the record it names, any record, is the
 * child's declaration, its projection the child's system text (a routine
 * of the image, words the caller stored, a note: named, never copied into
 * the frame; the top frame, the genesis, IS its declaration — it carries
 * the words the port composed at power-on, and names itself) — its `input`
 * operand — when the caller gave one; a procedure
 * of arity zero runs on its declaration alone — the argument. A window that does
 * not show its own argument is not a function of it — so the argument, when
 * the frame carries one, heads the window wherever the base stands: at the
 * top the input answered — inside base..head one of the messages; when the
 * base has moved past it, first, before the messages since the base — under
 * a frame the call's `input`, written as the first message under the call
 * record's address; the argument never collapses (it and the head's record
 * are the irreducible core). Read off a live tape: the executor moved its base
 * past the input with empty words, was shown a window holding no task, and
 * invented one — in another language.
 *
 * THE VISIBLE SET is the law of what the window may name (§3.10, Miller
 * Lemma 3): the registers' own names, the records rendered in the window
 * and their parents, the names the system text renders (the tag block's
 * parents at the top; the call record's and the declaration's under a
 * frame), and the names rendered INSIDE a block the window expands (a
 * load's target, a call's value) — the children of a delivered shallow
 * projection. THE WINDOW SHOWS NO RAW ADDRESS: every visible name the
 * window writes — the column, a collapsed line, an address inside words
 * or rendered json — is spelled as the table's address, so what the
 * executor reads is exactly what it may designate (the relocation map is
 * one coding for every rendered token, D6). Address-shaped prose without
 * a typed edge is rendered as `address-like(…)`, never in operand syntax:
 * the durable words stay verbatim, while VIEW keeps the address bus typed.
 * AND SPELLING IS DELIVERY: the
 * render is the one authority on what the window handed the executor —
 * a name it spells beyond the enumerated set (a range's columns) enters
 * the table by the act, so a shown column the executor may not copy is
 * unrepresentable.
 *
 * THE ZIPPER (§4.5, D2): no block enters the window whole beyond the
 * zipper bound — a message shows its first `zipper` characters and a tail
 * naming where `load { from, offset }` continues; a load's answer shows
 * the slice it asked for. So no block is too large to read, by
 * construction: block_too_large is not an outcome of this machine. The
 * readable text of a block is its content's words, or — for a bytes
 * descriptor of a textual media type — its payload read off the leaves
 * (cl(R) reaches them through the descriptor); a binary payload is a
 * stated line: its kind and size, for a program or a reading model.
 */
export type MessageBlock =
  | Readonly<{ type: "text"; text: string }>
  | Readonly<{ type: "tool_use"; id: string; name: string; input: Json }>
  | Readonly<{ type: "tool_result"; tool_use_id: string; content: string; is_error?: boolean }>
  /** A PAYLOAD THE WINDOW NAMES — a binary descriptor the window expands (an input's attachment, a load's target),
   * beside its stated line: the descriptor's name, its media type and size — never its bytes. The processor knows bytes
   * and media types and nothing of pictures: the oracle's adapter — a device — reads the payload off memory by this
   * name and carries it the way its dialect and its model's modalities allow, or does not. */
  | Readonly<{ type: "payload"; descriptor: Hash; mediaType: string; size: number }>

export type Message = Readonly<{ role: "user" | "assistant" | "tool"; blocks: readonly MessageBlock[] }>

/** The window as the oracle reads it. `addresses` is the relocation table — the VISIBLE SET, every name the executor may
 * designate. VIEW emits operand syntax only through this table; therefore a second set of merely printed tokens would be
 * duplicate state, not information. A token outside the table is a guess (G3) — parse refuses it when handed back. */
export type Context = Readonly<{ system: string; tools: readonly ToolDefinition[]; messages: readonly Message[]; addresses: Addresses; size: number }>

/** What the window reads from: the decoded blocks and the leaves their descriptors name. */
export type Store = Readonly<{ read: BlockReader; leaves: Pick<BlobStore, "read" | "has"> }>

/** A declared media type whose payload is words when it decodes. */
export const isTextual = (mediaType: string): boolean => /^text\/|json|xml|javascript/.test(mediaType.split(";")[0] ?? "")

/** The table's spelling of a name — the one notation the window writes;
 * `has` tells a visible name from a string that merely looks like one. */
type Spell = ((hash: Hash) => Address) & Readonly<{ has: (hash: Hash) => boolean; named: (address: Address) => Hash | undefined }>

/** The wire's pairing id — the output record's address and the slot, one
 * composer: tool_use and tool_result spell it identically or the wire
 * unpairs them. */
const useIdOf = (record: Address, at: number): string => `${record}:${at}`

/** A json with every visible name — wherever it stands, a value or a key —
 * spelled as the table writes it: the window shows no raw address. */
const nameWrittenAs = (address: Address, names: readonly Hash[], spell: Spell): Hash | undefined => {
  const assigned = spell.named(address)
  if (assigned !== undefined && names.includes(assigned)) return assigned
  return names.find((name) => isAddressOf(address, name))
}

/** Durable speech may contain address-shaped prose, but VIEW is an
 * addressed language: an operand-shaped token is relocated through its
 * typed block part or loses operand syntax. This is a projection only —
 * the immutable record keeps the executor's exact words. */
const spokenOf = (text: string, names: readonly Hash[], spell: Spell): string =>
  mapAddressTokens(text, (address) => {
    const name = nameWrittenAs(address, names, spell)
    return name === undefined ? `address-like(${address.slice(1)})` : spell(name)
  })

const spelledJson = (value: Json, spell: Spell, names: readonly Hash[] = []): Json => {
  if (typeof value === "string") return spell.has(value as Hash) ? spell(value as Hash) : spokenOf(value, names, spell)
  if (Array.isArray(value)) return value.map((held) => spelledJson(held, spell, names))
  if (isJsonRecord(value)) return Object.fromEntries(Object.entries(value).map(([key, held]) => [spell.has(key as Hash) ? spell(key as Hash) : spokenOf(key, names, spell), spelledJson(held, spell, names)]))
  return value
}

/** A content's words: text as written, a json as its canonical text, a
 * named block as its address line (load expands it). Text parts run into
 * each other exactly as written; parts of different kinds stand one space
 * apart unless a side already breathes — a json part once glued to the
 * word after it read as one token. */
const textOf = (content: Content, read: BlockReader, spell: Spell, names: readonly Hash[] = blocksOf(content)): string => {
  let out = ""
  content.forEach((part, at) => {
    let spoken: string
    if (part.kind === "text") spoken = spokenOf(part.text, names, spell)
    // a visible name inside a json — a value or a KEY — is written as its address: the one coding of every rendered token
    else if (part.kind === "json") spoken = JSON.stringify(spelledJson(part.value, spell, names))
    else {
      const block = read(part.block)
      spoken = block === undefined ? `[${spell(part.block)}]` : collapse(block, spell(part.block))
    }
    const before = content[at - 1]
    if (before !== undefined && !(before.kind === "text" && part.kind === "text") && out !== "" && spoken !== "" && !/\s$/.test(out) && !/^\s/.test(spoken)) out += " "
    out += spoken
  })
  return out
}

/** THE PAYLOADS a message names: every binary descriptor among the given records — an input's attachment, a load's
 * target — whose leaves stand; a textual payload is words already (the zipper reads it), a payload whose leaves the
 * store lacks names nothing (its stated line stands). */
const payloadsOf = (blocks: readonly Block[], store: Store): MessageBlock[] => {
  const out: MessageBlock[] = []
  for (const block of blocks) {
    if (block.body.kind !== "bytes" || isTextual(block.body.mediaType)) continue
    if (!block.body.chunks.every((chunk) => store.leaves.has(chunk.leaf))) continue
    out.push({ type: "payload", descriptor: block.id, mediaType: block.body.mediaType, size: block.body.size })
  }
  return out
}

/** The words of a textual payload — a CHARITABLE, TOTAL reader: the
 * declared charset when the platform knows it, UTF-8 otherwise, malformed
 * bytes as replacement characters — never a throw (the window is total,
 * V1–V3; a fetched page declaring Charset=ISO-8859-1 once killed a live
 * run through the strict record decoder). The strict reader stays the
 * medium's, for canonical record bytes; the world's payloads are read as
 * the world wrote them. */
export const textOfPayload = (bytes: Uint8Array, mediaType: string): string => {
  const charset = /charset=([^;\s"']+)/i.exec(mediaType)?.[1]
  try {
    return new TextDecoder(charset ?? "utf-8").decode(bytes)
  } catch {
    return new TextDecoder("utf-8").decode(bytes) // an unknown label: UTF-8 with replacement characters
  }
}

/** The readable text of one block: its words, or its payload's words. */
const readableOf = (block: Block, store: Store, spell: Spell): string => {
  const body: Body = block.body
  if (body.kind !== "bytes") return textOf(contentOfBody(body), store.read, spell)
  if (!isTextual(body.mediaType)) return `${collapse(block, spell(block.id))} — a binary payload: a program or a reading model takes it`
  // Payload bytes carry no typed block parts: an address-shaped sequence
  // in fetched text is prose, even when it happens to spell a visible
  // name. Apply the same VIEW law as record text before it reaches the bus.
  return spokenOf(textOfPayload(concatBytes([...payloadOf(store.leaves, body)]), body.mediaType), [], spell)
}

/** The zipper: the focus `from`..`from + zipper` of a text and, when more
 * remains, the tail that names the next focus — `load { from, offset }`. */
const zipperOf = (text: string, address: string, from: number, limits: Limits): string => {
  if (from > 0 && from >= text.length) return `…(the record has ${text.length} characters; offset ${from} is past its end)`
  const at = Math.max(0, Math.min(from, text.length))
  const end = Math.min(text.length, at + limits.zipper)
  const focus = text.slice(at, end)
  const rest = text.length - end
  return `${at === 0 ? "" : `…(offset ${at}) `}${focus}${rest === 0 ? "" : ` …[+${rest} chars: load { from: "${address}", offset: ${end} }]`}`
}

/** Every rendered record shows its own address first: the window's Env is
 * the list of visible names, and the executor must be able to designate
 * any rendered record (set_base, load) — so the address is written, never
 * guessed. The record's own words ride the zipper from 0. */
const headed = (block: Block, text: string, limits: Limits, spell: Spell): string => `[${spell(block.id)}] ${zipperOf(text, spell(block.id), 0, limits)}`

/** The block a result EXPANDS in the window — the delivered projection
 * whose own names become visible: a load's target (the record the call
 * asked for), a closed call's value (the child's terminal record). */
const expandedOf = (block: Block, read: BlockReader): Readonly<{ tool: string; named: Block; upTo?: Block; args: Json }> | undefined => {
  const body = block.body
  if (body.kind !== "result") return undefined
  const call = read(body.call)
  const use = call?.body.kind === "output" ? callsOf(call.body.completion)[body.at ?? 0] : undefined
  if (use === undefined || (use.tool !== LOAD && use.tool !== CALL)) return undefined
  if (recordOfContent(body.content)?.["error"] !== undefined) return undefined
  const targets = blocksOf(body.content).flatMap((name) => read(name) ?? [])
  const named = targets[0]
  // a range's pair names both ends — [from, to]; a single load's pair names its one record
  return named === undefined ? undefined : { tool: use.tool, named, ...(targets.length > 1 ? { upTo: targets[1] } : {}), args: use.args }
}

/** The zipper's focus a load asked for — its own `offset` operand (the call
 * record carries it; the pair names the call), a whole number or 0. */
const offsetOf = (args: Json): number => {
  const asked = isJsonRecord(args) ? args["offset"] : undefined
  return typeof asked === "number" && asked > 0 ? Math.floor(asked) : 0
}

/** THE RANGE'S PROJECTION — the chain from `from` up to `to` as ONE value, oldest first (block transfer: the walk is
 * the chain's, backward; the reading is forward): each record's words behind its column, an output's calls beside its
 * words so a trajectory reads whole; a record past the budget shows its own zipper. The budget cuts BETWEEN records
 * and the tail names where to continue — `load { from, to }` again: the cursor of a stretch is an address, as the
 * cursor of one value is an offset. Payloads stay descriptors — load one record to take its payload. */
const stretchOf = (from: Block, to: Block, store: Store, limits: Limits, spell: Spell): string => {
  const chain: Block[] = []
  for (const held of spineOf(store.read, to.id)) {
    chain.push(held)
    if (held.id === from.id) break
  }
  chain.reverse()
  const lines: string[] = []
  let spent = 0
  for (const [at, held] of chain.entries()) {
    const body = held.body
    const calls = body.kind === "output" ? callsOf(body.completion).map((call) => ` ⟨${call.tool} ${JSON.stringify(spelledJson(call.args, spell, blocksOf(body.completion.content)))}⟩`).join("") : ""
    const text = `${readableOf(held, store, spell)}${calls}`
    if (lines.length > 0 && spent + text.length > limits.zipper) {
      lines.push(`…[+${chain.length - at} records: load { from: "${spell(held.id)}", to: "${spell(to.id)}" }]`)
      break
    }
    lines.push(`[${spell(held.id)}] ${text.length > limits.zipper ? zipperOf(text, spell(held.id), 0, limits) : text}`)
    spent += Math.min(text.length, limits.zipper)
  }
  return lines.join("\n")
}

const messageOf = (block: Block, store: Store, limits: Limits, spell: Spell): Message | undefined => {
  const { read } = store
  const body = block.body
  if (body.kind === "input") {
    // an input's attachments — the descriptors it names as block parts — are named beside its words for the oracle's adapter
    const attached = blocksOf(body.content).flatMap((name) => read(name) ?? [])
    return { role: "user", blocks: [{ type: "text", text: headed(block, textOf(body.content, read, spell), limits, spell) }, ...payloadsOf(attached, store)] }
  }
  if (body.kind === "output") {
    // the record's block parts are the names its words and calls designated — provenance edges (record.ts), already
    // written where they were designated; rendering them again would teach the executor to copy collapsed lines
    const names = blocksOf(body.completion.content)
    const text = textOf(body.completion.content.filter((part) => part.kind !== "block"), read, spell, names)
    const uses = callsOf(body.completion).map((call, at): MessageBlock => ({ type: "tool_use", id: useIdOf(spell(block.id), at), name: call.tool, input: spelledJson(call.args, spell, names) }))
    return { role: "assistant", blocks: [{ type: "text", text: headed(block, text, limits, spell) }, ...uses] }
  }
  if (body.kind === "result") {
    const error = recordOfContent(body.content)?.["error"]
    const expanded = expandedOf(block, read)
    let content: string
    let payloads: readonly MessageBlock[] = []
    if (expanded?.tool === LOAD && expanded.upTo !== undefined) {
      // a range's answer: the stretch itself, oldest first — stretchOf above
      content = `[${spell(block.id)}] ${stretchOf(expanded.named, expanded.upTo, store, limits, spell)}`
    } else if (expanded?.tool === LOAD) {
      // a load's answer: the named block's readable text, the slice the call asked for; a binary payload's statement stands whole.
      // THE PROJECTION SHOWS THE CHILDREN'S NAMES (Miller): the record's parents its words do not already name — the previous
      // record, its tag, its base, its frame — follow as `parents:` so the chain behind a loaded record is one load away
      const { named } = expanded
      const from = offsetOf(expanded.args)
      const stated = named.body.kind === "bytes" && !isTextual(named.body.mediaType)
      const inWords = new Set(blocksOf(contentOfBody(named.body)))
      const links = named.parents.filter((parent) => !inWords.has(parent) && read(parent) !== undefined)
      content = `[${spell(block.id)}] ${stated ? readableOf(named, store, spell) : zipperOf(readableOf(named, store, spell), spell(named.id), from, limits)}${links.length === 0 ? "" : `\nparents: ${links.map(spell).join(" ")}`}`
      payloads = payloadsOf([named], store)
    } else if (expanded?.tool === CALL) {
      // a closed call's result: the child's terminal record expands one level — the value, not a pointer to it
      content = headed(block, textOf(contentOfBody(expanded.named.body), read, spell), limits, spell)
    } else {
      content = headed(block, textOf(body.content, read, spell), limits, spell)
    }
    return { role: "tool", blocks: [{ type: "tool_result", tool_use_id: useIdOf(spell(body.call), body.at ?? 0), content, ...(error === undefined ? {} : { is_error: true }) }, ...payloads] }
  }
  return undefined // data, bytes, unknown kinds: reachable by address, never a message
}

/** A PAIR THAT NAMES ONE RECORD IS A POINTER TO IT: the answer of store,
 * tree or load is a result whose content is that one block part (a json
 * of metadata beside at most), and the executor keeps the PAIR's address —
 * the column it saw — where it means the value. A load of such a pair
 * reads the record it names (one hop of the harness), so `load { from:
 * <the pair> }` shows the stored words, and the tree's pair reads as the
 * tree — its names beside their addresses. Any other result — words, a
 * fact, a fault — is read as itself. */
export const valueOf = (read: BlockReader, name: Hash): Hash => {
  const block = read(name)
  if (block?.body.kind !== "result") return name
  const parts = block.body.content
  const named = blocksOf(parts)
  return named.length === 1 && parts.every((part) => part.kind !== "text") ? (named[0] as Hash) : name
}

/** THE DECLARATION of a closed call: the record its call record's `system`
 * names — an ADDRESS, resolved among the call record's own parents (a
 * written address is an edge, so the record is a parent of the frame), a
 * pair followed to its value. Any record: at an address stands a record,
 * and its projection — the way the window renders any record — is the
 * child's system text. Nothing when the operand is no address (the
 * dispatch refuses such a call). */
export const declarationOf = (read: BlockReader, frame: Hash): Block | undefined => {
  const call = frameCallOf(read, frame)
  const asked = call === undefined ? undefined : operandOf(call.args, "system")
  const named = asked === undefined ? undefined : read(frame)?.parents.find((parent) => isAddressOf(asked, parent))
  return named === undefined ? undefined : read(valueOf(read, named))
}

/** The system text of an activation: the projection of the record its frame
 * names as the declaration — under a closed call the record at `system`,
 * at the top the block the tag names (the genesis) — rendered as the window
 * renders any record: words as written, a json canonical with its visible
 * names spelled as addresses, a named block as its address line, a textual
 * payload as its text. One reader for both. */
const systemOf = (registers: Registers, store: Store, spell: Spell): string => {
  const declaration = registers.frame === undefined ? store.read(registers.tag) : declarationOf(store.read, registers.frame)
  return declaration === undefined ? "" : readableOf(declaration, store, spell)
}

/** The frame's argument under a closed call: the call's `input`, the child's
 * first message, headed with the call record's address — the frame is
 * visible (a register's name), so the message's column is a lawful operand. */
const frameArgumentOf = (registers: Registers, read: BlockReader, limits: Limits, spell: Spell): Message | undefined => {
  if (registers.frame === undefined) return undefined
  const call = frameCallOf(read, registers.frame)
  const input = call === undefined ? undefined : operandOf(call.args, "input")
  const frame = read(registers.frame)
  const names = frame?.body.kind === "output" ? blocksOf(frame.body.completion.content) : []
  return input === undefined || frame === undefined ? undefined : { role: "user", blocks: [{ type: "text", text: headed(frame, spokenOf(input, names, spell), limits, spell) }] }
}

const sizeOf = (system: string, tools: readonly ToolDefinition[], messages: readonly Message[]): number =>
  system.length + JSON.stringify(tools).length + JSON.stringify(messages).length

/** THE ARGUMENT of the computation when it stands below the base: the input
 * the run answers — the latest input on the chain, with the inputs delivered
 * in the same breath before it (a contiguous group on the spine) — found by
 * walking the spine down from the base (registers.ts spineOf); nothing when
 * an input stands inside base..head already (it is a message there), and
 * nothing under a frame (the child's argument is the call's `input` —
 * frameArgumentOf; the spine below its call record is the caller's). */
const argumentOf = (read: BlockReader, registers: Registers, rendered: readonly Block[]): readonly Block[] => {
  if (registers.frame !== undefined || rendered.some((block) => block.body.kind === "input")) return []
  const inputs: Block[] = []
  for (const block of spineOf(read, registers.base)) {
    if (block.body.kind === "input") inputs.unshift(block)
    else if (inputs.length > 0) break
  }
  return inputs
}

export const compile = (store: Store, registers: Registers, tools: readonly ToolDefinition[], limits: Limits): Context => {
  const { read } = store
  // THE MESSAGES ARE THE SPINE: the records from the base (exclusive) up to the head along parents[0] — the chain of this
  // computation alone, O(window) reads per step (H3); the closure behind a record is reached by address, never rendered
  // (a closed call's child hangs off the resume result as a link, its records are not the caller's window)
  const since = [...spineOf(read, registers.head, registers.base)].reverse()
  const argument = argumentOf(read, registers, since)
  const records = [...argument, ...since]
  // THE VISIBLE SET: names(R); the names the system text renders — the parents of the block whose content it is: the tag block at
  // the top, and under a frame the call record, whose `system` operand is the child's text (the addresses the caller wrote into it
  // ride the call record as edges, so the caller hands the child records by writing their addresses); every rendered record and
  // its parents; the names inside every block the window expands
  const visible = new Set<Hash>(namesOf(registers))
  for (const parent of read(registers.tag)?.parents ?? []) visible.add(parent)
  for (const parent of (registers.frame === undefined ? undefined : read(registers.frame))?.parents ?? []) visible.add(parent)
  for (const parent of (registers.frame === undefined ? undefined : declarationOf(read, registers.frame))?.parents ?? []) visible.add(parent) // the names the declaration renders
  for (const block of records) {
    visible.add(block.id)
    for (const parent of block.parents) visible.add(parent)
    for (const parent of expandedOf(block, read)?.named.parents ?? []) visible.add(parent)
  }
  // THE RENDER GROWS THE TABLE (D6): the table is seeded with the enumerated names, and every further name the window
  // spells — a range's columns, any record a delivered projection writes — is assigned INTO the table by the very act of
  // spelling, so what the window shows is designatable BY CONSTRUCTION: a shown column outside the table cannot exist.
  // Read off a live tape: a range showed a note's column, the table lacked it, and the executor was refused its own
  // honest copy three turns running — the machine's render is the one authority on what it delivered.
  const addresses = new Map<Address, Hash>()
  const spelled = new Map<Hash, Address>()
  const deliver = (hash: Hash): Address => {
    const standing = spelled.get(hash)
    if (standing !== undefined) return standing
    const address = assignedIn(addresses, hash)
    spelled.set(hash, address)
    return address
  }
  for (const name of visible) deliver(name)
  const spell: Spell = Object.assign(deliver, { has: (hash: Hash) => spelled.has(hash), named: (address: Address) => addresses.get(address) })
  const system = systemOf(registers, store, spell)
  const messages: Message[] = []
  const sources: Hash[] = []
  const framed = frameArgumentOf(registers, read, limits, spell)
  if (framed !== undefined) {
    messages.push(framed)
    sources.push(registers.frame as Hash)
  }
  // THE ARGUMENT FIRST, then the stretch; the argument never collapses
  const pinned = new Set<Hash>(argument.map((block) => block.id))
  for (const block of argument) {
    const message = messageOf(block, store, limits, spell)
    if (message !== undefined) {
      messages.push(message)
      sources.push(block.id)
    }
  }
  // THE CUT STANDS AS ITS NAME (BLIND/truncate, Miller: a blinded position is replaced by its name): the base record — the
  // message the window begins after — stands at the head of the stretch as its address line, the way a folded message does,
  // so the executor sees where its window was cut and can name or load the base (names(R) are rendered, not only visible:
  // a live model, asked by itself where its base stood, invented an address); nothing at the genesis or a frame's start
  const cut = registers.base === registers.tag || registers.base === registers.frame ? undefined : read(registers.base)
  if (cut !== undefined && (cut.body.kind === "input" || cut.body.kind === "output" || cut.body.kind === "result")) {
    messages.push({ role: cut.body.kind === "input" ? "user" : cut.body.kind === "output" ? "assistant" : "tool", blocks: [{ type: "text", text: collapse(cut, spell(cut.id)) }] })
    sources.push(cut.id)
    pinned.add(cut.id)
  }
  for (const block of since) {
    const message = messageOf(block, store, limits, spell)
    if (message !== undefined) {
      messages.push(message)
      sources.push(block.id)
    }
  }
  // truncation (D5): collapse the oldest messages to their address lines until the window fits; the argument's messages
  // and the head's never collapse
  for (let at = framed === undefined ? 0 : 1; sizeOf(system, tools, messages) > limits.contextWindow && at < messages.length - 1; at += 1) {
    const id = sources[at] as Hash
    if (pinned.has(id)) continue
    messages[at] = { role: messages[at]!.role, blocks: [{ type: "text", text: collapse(read(id) as Block, spell(id)) }] }
  }
  const size = sizeOf(system, tools, messages)
  if (size > limits.contextWindow) throw new ProcessorException("context_overflow", `the irreducible window (system, tools, the input answered, the head's record) is ${size} characters against a window of ${limits.contextWindow}`)
  const shown = addressTokensOf(system + JSON.stringify(tools) + JSON.stringify(messages))
  for (const address of shown) {
    if (!addresses.has(address)) throw new Error(`window: ${address} has operand syntax without a name in the relocation table`)
  }
  return { system, tools, messages, addresses, size }
}
