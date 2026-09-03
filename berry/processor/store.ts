import { Address } from "../memory/address.ts"
import type { Block, Content, Part } from "../memory/block.ts"
import { BlockDraft, blocksOf, valueContent } from "../memory/block.ts"
import type { Json } from "../memory/codec.ts"
import { CanonicalCodec } from "../memory/codec.ts"
import type { Graph } from "../memory/graph.ts"
import type { Memory } from "../memory/memory.ts"
import { Sequence } from "../memory/sequence.ts"
import { Tree } from "../memory/tree.ts"
import { ProcessorFault } from "./fault.ts"
import type { Arguments, Instruction, Spelling } from "./instruction.ts"
import { blockAt, operandOf, transportedValue } from "./record.ts"
import type { Resolver } from "./resolver.ts"

/** STORE: the one writing instruction. One block per call, spelled flat —
 * `text` or `json`, with `blocks` the typed edges beside the words; `tree`,
 * a map of label to visible address; `sequence`, an ordered vector of
 * visible addresses; or `blocks` alone. A DAG is several calls, each
 * naming the roots the earlier ones returned — the form every
 * content-addressed store takes (git mktree, IPFS dag put) and the only
 * structure a model spells reliably: one level, addresses it copies. A
 * literal of kind-tagged parts with local indices and a manifest
 * convention once needed sixty lines of schema and a dozen faults, and
 * three stores stood in seventy-four tapes. The result names the block. */

const WORDS = ["text", "json", "tree", "sequence"] as const
const SPELLING = "store writes one block: text (with blocks, its typed edges), json (with blocks), tree {label: address}, sequence [address], or blocks [address] alone"

const isAddressVector = (value: unknown): value is readonly string[] => Array.isArray(value) && value.every((held) => typeof held === "string")

const TAKEN = new Set<string>([...WORDS, "blocks"])

/** THE FOREIGN KEY IS NOT THE REFUSAL: a store spelled with a key it does
 * not take stands by the words it does, and the receipt names the key and
 * the road it meant — nothing is masked (a child once wrote its report as
 * `store {path, text}` on its second-to-last cycle, lost that cycle to the
 * refusal, and the wall took the retry). */
const foreignNotes = (args: Arguments): Content => {
  const foreign = Object.keys(args).filter((key) => !TAKEN.has(key))
  if (foreign.length === 0) return []
  const named = foreign.map((key) => JSON.stringify(key)).join(", ")
  return [{ kind: "text", text: `[${named} ${foreign.length === 1 ? "is not a store argument and was" : "are not store arguments and were"} not taken — store writes one block by text, json, tree, sequence or blocks; a workspace file stands by write_file {path, from: this address}]\n` }]
}

/** The draft's content as Memory keeps it: words first, edges after; a
 * Tree's manifest in canonical label order; a Sequence's manifest first. */
const draftContent = (memory: Memory, args: Arguments, addresses: Resolver): readonly Part[] => {
  const spoken = WORDS.filter((word) => args[word] !== undefined)
  if (spoken.length > 1) throw new ProcessorFault("parse_failure", `store takes one of ${WORDS.join(", ")}, never ${spoken.join(" and ")}: ${SPELLING}`)
  const edges = args["blocks"]
  if (edges !== undefined && !isAddressVector(edges)) throw new ProcessorFault("parse_failure", `store blocks is a vector of visible addresses — the typed edges this block carries: ${SPELLING}`)
  const edgeParts = (edges ?? []).map((held): Part => ({ kind: "block", block: valueOperand(memory, addresses, held) }))
  const word = spoken[0]
  if (word === undefined) {
    if (edgeParts.length === 0) throw new ProcessorFault("parse_failure", SPELLING)
    return edgeParts
  }
  const value = args[word]
  switch (word) {
    case "text":
      if (typeof value !== "string") throw new ProcessorFault("parse_failure", "store text must be a string: the words this block carries")
      return [{ kind: "text", text: value }, ...edgeParts]
    case "json":
      return [{ kind: "json", value: value as Json }, ...edgeParts]
    case "tree": {
      if (edgeParts.length > 0) throw new ProcessorFault("parse_failure", "store tree carries its edges as its labels; drop blocks")
      if (!CanonicalCodec.isRecord(value) || !Object.values(value).every((held) => typeof held === "string")) {
        throw new ProcessorFault("parse_failure", 'store tree is a map of label to visible address: {"label": "#address", ...} — never a vector of labels or a nested item')
      }
      const labels = Object.keys(value).sort()
      const content: Part[] = [
        { kind: "json", value: { tree: labels } },
        ...labels.map((label): Part => ({ kind: "block", block: valueOperand(memory, addresses, value[label]) })),
      ]
      assertArrangement(content)
      return content
    }
    case "sequence": {
      if (edgeParts.length > 0) throw new ProcessorFault("parse_failure", "store sequence carries its edges as its positions; drop blocks")
      if (!isAddressVector(value)) throw new ProcessorFault("parse_failure", 'store sequence is an ordered vector of visible addresses: ["#address", ...]; repeated values are allowed')
      const content: Part[] = [{ kind: "json", value: { sequence: true } }, ...value.map((held): Part => ({ kind: "block", block: valueOperand(memory, addresses, held) }))]
      assertArrangement(content)
      return content
    }
  }
}

/** An arrangement is canonical before it appends: an empty or duplicate
 * label, a malformed manifest, is a parse failure, never inert data. */
const assertArrangement = (content: readonly Part[]): void => {
  try {
    Tree.assertDeclaration(content)
    Sequence.assertDeclaration(content)
  } catch (error) {
    throw new ProcessorFault("parse_failure", error instanceof Error ? error.message : "arrangement declaration is invalid", { cause: error })
  }
}

/** An address operand denotes one graph value, not the receipt that
 * transported it. Ordinary Blocks are fixed points; a result with one
 * carried value is followed recursively. Plural results cannot inhabit
 * one edge. */
const valueOperand = (memory: Memory, addresses: Resolver, value: unknown): Address => {
  const projected = transportedValue(memory, operandOf(addresses, value))
  const block = blockAt(memory, projected)
  if (block.body.kind !== "result") return projected
  const count = blocksOf(block.body.content).length
  throw new ProcessorFault("parse_failure", `store operand names ${count} values; one edge requires exactly one`)
}

/** The text parts a block carries, whatever its kind. */
const textsOf = (block: Block): readonly string[] => {
  const parts: Content = block.body.kind === "output" ? block.body.items.flatMap((item) => item.kind === "text" ? [item] : []) : block.content
  return parts.flatMap((part) => part.kind === "text" ? [part.text.trim()] : [])
}

/** THE STORE RECEIPT STATES WHAT STOOD: memory is content-addressed, so a
 * block that already stands appends nothing and says so; words that
 * already stand in a visible block — the caller's own answer, a returned
 * head, a quoted result — name that block, because the address that
 * stands is the operand the copy was made for (six teachings once
 * repeated "never store a note before saying it"). A refusal would cage;
 * the receipt teaches. */
const standingNotes = (memory: Memory, addresses: Resolver, output: Block, address: Address, stood: boolean, content: readonly Part[]): Content => {
  const spell = (held: Address): string => {
    try {
      return addresses.addressOf(held)
    } catch {
      return `#${held.digest}`
    }
  }
  if (stood) return [{ kind: "text", text: `[already stood as ${spell(address)}: nothing new was appended]\n` }]
  const visible = new Map<string, Address>()
  visible.set(output.address.value, output.address)
  for (const held of addresses.table.values()) visible.set(held.value, held)
  const spoken = new Map<string, Address>()
  for (const held of visible.values()) {
    const block = memory.get(held)
    if (block === undefined) continue
    for (const text of textsOf(block)) if (text !== "" && !spoken.has(text)) spoken.set(text, held)
  }
  const echoed = content.flatMap((part) => part.kind === "text" ? [spoken.get(part.text.trim())] : []).find((held) => held !== undefined)
  return echoed === undefined ? [] : [{ kind: "text", text: `[these words already stand at ${spell(echoed)}; that address already serves as an operand — the copy was appended]\n` }]
}

const respell = (value: Json, spelling: Spelling): Json => {
  if (typeof value !== "string") return value
  const address = spelling.resolve(value)
  return address === undefined ? value : spelling.addressOf(address)
}

export const storeInstruction = (memory: Memory, _graph: Graph): Instruction => ({
  validate: (args, addresses) => {
    draftContent(memory, args, addresses)
  },
  relocate: (args, spelling) => {
    const relocated: Record<string, Json> = { ...args }
    if (isAddressVector(relocated["blocks"])) relocated["blocks"] = relocated["blocks"].map((held) => respell(held, spelling))
    if (isAddressVector(relocated["sequence"])) relocated["sequence"] = relocated["sequence"].map((held) => respell(held, spelling))
    const tree = relocated["tree"]
    if (CanonicalCodec.isRecord(tree)) relocated["tree"] = Object.fromEntries(Object.keys(tree).sort().map((label) => [label, respell(tree[label] as Json, spelling)]))
    return relocated
  },
  references: (args, addresses) => {
    if (!CanonicalCodec.isRecord(args)) return addresses.references(args)
    const spelled: Json[] = []
    if (isAddressVector(args["blocks"])) spelled.push(...args["blocks"])
    if (isAddressVector(args["sequence"])) spelled.push(...args["sequence"])
    const tree = args["tree"]
    if (CanonicalCodec.isRecord(tree)) spelled.push(...Object.values(tree))
    return Address.unique(spelled.flatMap((held) => {
      const address = typeof held === "string" ? addresses.resolve(held) : undefined
      return address === undefined ? [] : [address]
    }))
  },
  execute: (args, addresses, output) => {
    const content = draftContent(memory, args, addresses)
    const draft = BlockDraft.data(content)
    const address = memory.addressOf(draft)
    // standing is read BEFORE the append: content-addressed memory makes
    // the append itself silent about whether anything was new
    const stood = memory.contains(address)
    memory.append(draft)
    return [...valueContent(address), ...foreignNotes(args), ...standingNotes(memory, addresses, output, address, stood, content)]
  },
})
