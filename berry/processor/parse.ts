import type { Hash, Json } from "../tape/hash.ts"
import { isJsonRecord } from "../tape/hash.ts"
import type { Call, Completion, Content } from "../tape/block.ts"
import { callsOf, recordOfContent } from "../tape/block.ts"
import type { Addresses } from "./address.ts"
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
 * it. AN ADDRESS THE EXECUTOR WRITES NAMES A VISIBLE RECORD, wherever it
 * writes it — the window is its one source of addresses (G3: never a
 * guess, never a recollection), so an address-shaped token the table lacks
 * is a forged pointer, and the turn is refused (address_not_found) before
 * it stands: a note that named it would carry a dead name forever, and the
 * executor's next turn would follow it. One scanner, one gate, for an
 * operand that IS an address and for the address inside any text alike.
 */
export type Parsed = Readonly<{ content: Content; calls: readonly Call[]; refs: readonly Hash[] }>

/** An address outside the table: address not found — the address said
 * literally (the tape is never consulted for a guess, G3) and where
 * addresses come from: the window, and the notes and results it shows. */
const unwritten = (value: string): ProcessorException =>
  new ProcessorException(
    "address_not_found",
    `${value} names nothing in your window — an address is copied from the window, never guessed or recalled: a store's address arrives in its result (name stored records in a later turn), and a name your window no longer shows stands in the note or result that named it — load that first`,
  )

/** THE ADDRESSES WRITTEN IN A TEXT — the one scanner of the executor's
 * writing: each names a record of the table, in order of first writing;
 * one the table lacks refuses the turn (address_not_found). */
const ADDRESS_IN_WORDS = /#[0-9a-f]{12}(?:[0-9a-f]{52})?\b/g
export const designatedIn = (text: string, addresses: Addresses): readonly Hash[] => {
  const out: Hash[] = []
  for (const match of text.matchAll(ADDRESS_IN_WORDS)) {
    const hash = addresses.get(match[0])
    if (hash === undefined) throw unwritten(match[0])
    if (!out.includes(hash)) out.push(hash)
  }
  return out
}

/** The refs inside an operand — an address whole, or written inside a text, at any depth of the json. */
const refsOf = (value: Json, addresses: Addresses, out: Hash[]): void => {
  if (typeof value === "string") for (const hash of designatedIn(value, addresses)) (out.includes(hash) ? undefined : out.push(hash))
  else if (Array.isArray(value)) for (const held of value) refsOf(held, addresses, out)
  else if (isJsonRecord(value)) for (const held of Object.values(value)) refsOf(held, addresses, out)
}

const writtenRefsOf = (content: Content, addresses: Addresses, out: Hash[]): void => {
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
 * any other reading). The bracketed token written INSIDE prose stays the
 * echo law's business below. */
const COLUMN = /^\s*\[(#[0-9a-f]{12}(?:[0-9a-f]{52})?)\]\s*$/
const withoutColumn = (value: Json): Json => {
  if (typeof value === "string") return COLUMN.exec(value)?.[1] ?? value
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

export const parse = (completion: Completion, tools: readonly ToolDefinition[], addresses: Addresses): Parsed => {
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
    refsOf(args, addresses, refs)
    calls.push({ tool: use.tool, args })
  }
  return { content, calls, refs }
}
