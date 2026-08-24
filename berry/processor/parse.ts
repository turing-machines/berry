import type { Hash, Json } from "../tape/hash.ts"
import { isJsonRecord } from "../tape/hash.ts"
import type { Call, Completion, Content } from "../tape/block.ts"
import { callsOf, recordOfContent } from "../tape/block.ts"
import type { Address, Addresses } from "./address.ts"
import { addressTokensOf, isAddress } from "./address.ts"
import type { ToolDefinition } from "./tools.ts"
import { ProcessorException } from "./exceptions.ts"

/**
 * PARSE — the decode phase (P§4.8): the output is the executor's only
 * channel (E1), so every decision the executor makes — stop, call, which
 * block — is a deterministic reading of its completion against the step's
 * tool definitions (its permissions, D17) and the address table (the
 * visible set). The adapter already put the wire's answer into the tape's
 * grammar (model/model.ts: a Completion); what it could not complete it
 * hands over as stop "trap" with the fault in the content. Outside the
 * grammar: output_overflow (the output was cut), a call to a tool not in
 * the list (unknown_tool — never executed), malformed arguments
 * (parse_failure), an address outside the table (address_not_found). The
 * halt/continue split is forced by the calculation; the rest of the
 * grammar is chosen (D9).
 *
 * THE REFS are every name the output DESIGNATES — an operand of a call,
 * or an address WRITTEN anywhere in the turn: in the words themselves
 * ("the report: #…") and inside a longer operand alike (a note handed to
 * `store`, a child's `system`, a query): all ride the record as typed
 * block parts, so the named record is a parent (how-provenance) and stays
 * designatable after the window moves past the message that introduced
 * it. THE VISIBLE-SET LAW (forced, G3): an operand that IS an address is
 * a dereference — it names a record of the table or the call is refused
 * (address_not_found), the tape never consulted; an edge is only ever a
 * visible name. THE COPY LAW (chosen, D9, G3 read literally) — over what
 * the executor HANDS TO THE MACHINE: an operand, a note for `store`, a
 * child's `input`, a query — the window is its one source
 * of tokens: a token the window shows nowhere is a preimage guess (an
 * invented pointer, a name recalled from a window that is gone) and the
 * call is refused before anything is written, so no note, no
 * argument with an invented name ever stands; a token the window shows
 * but does not name (a routine's example, a refusal's quote, a dead name
 * in a loaded note) is a COPY — prose that names nothing, admitted. THE
 * WORDS ARE SPEECH: in the executor's own words a visible name is a
 * designation (the edge) and any other token is prose — the theory's
 * position (garbage in prose is prose; refusal at the dereference): a live
 * model narrating a method with illustrative addresses was refused whole,
 * to no one's gain.
 */
export type Parsed = Readonly<{ content: Content; calls: readonly Call[]; refs: readonly Hash[] }>

/** A dereference of a name outside the table: address not found — the address said literally (the tape is never consulted
 * for a guess, G3) and where names come from. */
const unwritten = (value: string): ProcessorException =>
  new ProcessorException("address_not_found", `${value} names nothing in your window — an address is copied from a message's column, a result or a loaded note; a name your window no longer shows stands in the note or result that named it — load that first`)

/** A token the window shows nowhere: a guess — refused before it stands anywhere. */
const guessed = (token: string): ProcessorException =>
  new ProcessorException("address_not_found", `${token} stands nowhere in your window — a guess, not a copy: write only addresses your window shows; a store's address arrives in its result (name stored records in a later turn), and a name your window no longer shows stands in the note or result that named it — load that first`)

/** THE ADDRESSES WRITTEN IN A TEXT — the one scanner of the executor's
 * writing: each that the table names is a designation, in order of first
 * writing; one the window merely shows is a copy (prose). With `shown`
 * the text is handed to the machine (an operand, a note) — the copy law
 * holds and a token the window shows nowhere refuses the turn; without it
 * the text is speech, and any unnamed token is prose, never refused. */
export const designatedIn = (text: string, addresses: Addresses, shown?: ReadonlySet<Address>): readonly Hash[] => {
  const out: Hash[] = []
  for (const token of addressTokensOf(text)) {
    const hash = addresses.get(token)
    if (hash === undefined) {
      if (shown !== undefined && !shown.has(token)) throw guessed(token)
      continue
    }
    if (!out.includes(hash)) out.push(hash)
  }
  return out
}

/** The refs inside an operand, at any depth of the json: an operand that IS an address dereferences (the table names it
 * or the call is refused); a text carries the addresses written inside it by the words' law. */
const refsOf = (value: Json, addresses: Addresses, shown: ReadonlySet<Address>, out: Hash[]): void => {
  if (typeof value === "string") {
    if (isAddress(value)) {
      const hash = addresses.get(value)
      if (hash === undefined) throw shown.has(value) ? unwritten(value) : guessed(value) // a dereference of a non-name: a name the window shows elsewhere, or a guess — each told as it is
      if (!out.includes(hash)) out.push(hash)
      return
    }
    for (const hash of designatedIn(value, addresses, shown)) if (!out.includes(hash)) out.push(hash)
    return
  }
  if (Array.isArray(value)) for (const held of value) refsOf(held, addresses, shown, out)
  else if (isJsonRecord(value)) for (const held of Object.values(value)) refsOf(held, addresses, shown, out)
}

/** The designations in the words: every visible name written there, in order — the one scanner, in speech mode. */
export const writtenRefsOf = (content: Content, addresses: Addresses, out: Hash[]): void => {
  for (const part of content) {
    if (part.kind !== "text") continue
    for (const hash of designatedIn(part.text, addresses)) if (!out.includes(hash)) out.push(hash)
  }
}

/** THE COLUMN IN AN OPERAND IS THE ADDRESS IT SHOWS: the window writes
 * every message's address in brackets — the column, `[#…]` — and an
 * executor that hands the column back whole has copied what the machine
 * wrote, exactly; so an operand that is one bracketed address reads as
 * that address (the one reader of the operand's notation, here, before
 * any other reading). A QUOTED address reads the same way: a model
 * confusing json-in-json hands `"\"#…\""` — the quotes carry nothing and
 * the address inside is an honest copy (read off a live tape: refused to
 * no one's gain, two turns lost to the quotes). The bracketed token
 * written INSIDE prose stays the echo law's business below. */
const COLUMN = /^\s*(?:\[(#[0-9a-f]{12}(?:[0-9a-f]{52})?)\]|"(#[0-9a-f]{12}(?:[0-9a-f]{52})?)")\s*$/
const withoutColumn = (value: Json): Json => {
  if (typeof value === "string") {
    const undressed = COLUMN.exec(value)
    return undressed?.[1] ?? undressed?.[2] ?? value
  }
  if (Array.isArray(value)) return value.map(withoutColumn)
  if (isJsonRecord(value)) return Object.fromEntries(Object.entries(value).map(([key, held]) => [key, withoutColumn(held)]))
  return value
}

/** THE ECHO OF THE COLUMN IN THE WORDS: a bracketed `[#…]` token — the
 * machine's own column notation — that names nothing visible is the
 * executor mimicking its window (a model writes `…loading:[#ad4eb29bfb07]`
 * at the end of a sentence); it carries no information (a preimage guess,
 * G3) and would teach itself further, so it leaves the words. A bracketed
 * address that IS visible is a citation and stays. */
const BRACKETED_IN_WORDS = /\[(#[0-9a-f]{12}(?:[0-9a-f]{52})?)\][ \t]*/g
const withoutEcho = (content: Content, addresses: Addresses): Content =>
  content.map((part) => (part.kind === "text" ? { kind: "text", text: part.text.replace(BRACKETED_IN_WORDS, (whole, address: string) => (addresses.has(address) ? whole : "")) } : part))

export const parse = (completion: Completion, tools: readonly ToolDefinition[], addresses: Addresses, shown: ReadonlySet<Address>): Parsed => {
  if (completion.stop !== "halt") {
    const fault = recordOfContent(completion.content)?.["fault"]
    if (fault === "max_tokens") throw new ProcessorException("output_overflow", "the output was cut at the output bound — write in parts: `store` each part and cite its address, then go on from there; never repeat what already stands")
    throw new ProcessorException("parse_failure", `the model's turn did not complete (${typeof fault === "string" ? fault : completion.stop})`)
  }
  // THE EMPTY TURN: no words and no call is not a halt the grammar knows — a reasoning model that spent its turn thinking,
  // a provider that returned nothing — and a silent stop is the one outcome the operator cannot read (D9: unrecognized → trap)
  if (callsOf(completion).length === 0 && completion.content.every((part) => part.kind === "text" && part.text.trim() === ""))
    throw new ProcessorException("parse_failure", "an empty turn: write words or call a tool — a turn with neither ends nothing; if the work stands done, say so")
  const content = withoutEcho(completion.content, addresses)
  const refs: Hash[] = []
  const calls: Call[] = []
  writtenRefsOf(content, addresses, refs)
  for (const use of callsOf(completion)) {
    if (!tools.some((tool) => tool.name === use.tool)) throw new ProcessorException("unknown_tool", `${use.tool} is not among this step's tools`)
    if (!isJsonRecord(use.args)) throw new ProcessorException("parse_failure", `${use.tool}: the arguments are not an object`)
    const args = withoutColumn(use.args) as { readonly [key: string]: Json }
    refsOf(args, addresses, shown, refs)
    calls.push({ tool: use.tool, args })
  }
  return { content, calls, refs }
}
