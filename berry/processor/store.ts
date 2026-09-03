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
import type { Instruction } from "./instruction.ts"
import { blockAt, operandOf, transportedValue } from "./record.ts"
import type { Resolver } from "./resolver.ts"

/** STORE: the one writing instruction. A literal of drafts, each exactly
 * `{ content: Part | Part[] }`, becomes one ordered finite DAG of data
 * Blocks; a block part names an earlier draft by its local index or a
 * visible value by its address (a singleton result shell is transparent,
 * a plural one refused); a declared Tree or Sequence must be canonical
 * before any draft appends, and the result names only the roots. */

type StoredPart =
  | Readonly<{ kind: "text"; text: string }>
  | Readonly<{ kind: "json"; value: Json }>
  | Readonly<{ kind: "block"; block: Address | number }>
type StoredBlock = Readonly<{ content: readonly StoredPart[] }>

const storedBlocks = (memory: Memory, value: unknown, addresses: Resolver): readonly StoredBlock[] => {
  if (!Array.isArray(value) || value.length === 0) throw new ProcessorFault("parse_failure", "store blocks must be a non-empty array")
  const drafts = value.map((held, at): StoredBlock => {
    if (!CanonicalCodec.isRecord(held) || Object.keys(held).length !== 1 || !Array.isArray(held["content"])) {
      const message = at === 0 && CanonicalCodec.isRecord(held) && Object.hasOwn(held, "kind")
        ? "store blocks[0] is a content part without a preceding draft; put it inside one draft's content"
        : `store blocks[${at}] must be exactly { content: Part | Part[] }`
      throw new ProcessorFault("parse_failure", message)
    }
    const content = held["content"].map((part): StoredPart => {
      if (!CanonicalCodec.isRecord(part) || typeof part["kind"] !== "string") {
        throw new ProcessorFault("parse_failure", "each store content part must be text, json, or block directly inside the draft's content array; content/item wrappers are not parts")
      }
      const keys = Object.keys(part)
      const exact = (expected: readonly string[]): boolean => keys.length === expected.length && keys.every((key) => expected.includes(key))
      switch (part["kind"]) {
        case "text":
          if (!exact(["kind", "text"]) || typeof part["text"] !== "string") throw new ProcessorFault("parse_failure", "store text part is invalid")
          return { kind: "text", text: part["text"] }
        case "json":
          if (!exact(["kind", "value"]) || part["value"] === undefined) throw new ProcessorFault("parse_failure", "store json part is invalid")
          return { kind: "json", value: part["value"] }
        case "block":
          if (!exact(["kind", "block"])) throw new ProcessorFault("parse_failure", "store block part is invalid")
          if (Number.isSafeInteger(part["block"]) && (part["block"] as number) >= 0 && (part["block"] as number) < at) {
            return { kind: "block", block: part["block"] as number }
          }
          if (typeof part["block"] !== "string") {
            throw new ProcessorFault("parse_failure", `store block index ${String(part["block"])} is local to this call and must name an earlier draft; use a visible address string for a Block from an earlier call`)
          }
          return { kind: "block", block: valueOperand(memory, addresses, part["block"]) }
        default:
          throw new ProcessorFault("parse_failure", `store content kind ${part["kind"]} is invalid`)
      }
    })
    return { content }
  })
  // Arrangements assert only after EVERY draft's shape holds: a malformed
  // later part must teach its own repair — a manifest arity fault once
  // masked a mangled trailing part and the model learned "trees are
  // broken" instead of the part's lawful spelling.
  for (const draft of drafts) {
    try {
      Tree.assertDeclaration(draft.content)
      Sequence.assertDeclaration(draft.content)
    } catch (error) {
      throw new ProcessorFault("parse_failure", error instanceof Error ? error.message : "arrangement declaration is invalid", { cause: error })
    }
  }
  return drafts
}

/** A block part denotes one graph value, not the receipt that transported
 * it. Ordinary Blocks are fixed points; a result with one carried value is
 * followed recursively. Plural results cannot inhabit one block slot. */
const valueOperand = (memory: Memory, addresses: Resolver, value: unknown): Address => {
  const projected = transportedValue(memory, operandOf(addresses, value))
  const block = blockAt(memory, projected)
  if (block.body.kind !== "result") return projected
  const count = blocksOf(block.body.content).length
  throw new ProcessorFault("parse_failure", `store block operand names ${count} values; one block part requires exactly one`)
}

/** A declared Tree records in its canonical label order, however the
 * model spelled it: the manifest reordered with its parts. */
const canonicalTree = (content: readonly Json[]): readonly Json[] => {
  let declaration: ReturnType<typeof Tree.declaration>
  try {
    declaration = Tree.declaration(content)
  } catch {
    return content
  }
  if (declaration === undefined || declaration.order.every((position, at) => position === at)) return content
  const manifest = content[0]
  if (!CanonicalCodec.isRecord(manifest)) return content
  return [
    { ...manifest, value: { tree: declaration.order.map((position) => declaration.labels[position] as string) } },
    ...declaration.order.map((position) => content[position + 1] as Json),
  ]
}

/** The text parts a block carries, whatever its kind. */
const textsOf = (block: Block): readonly string[] => {
  const parts: Content = block.body.kind === "output" ? block.body.items.flatMap((item) => item.kind === "text" ? [item] : []) : block.content
  return parts.flatMap((part) => part.kind === "text" ? [part.text.trim()] : [])
}

/** THE STORE RECEIPT STATES WHAT STOOD: memory is content-addressed, so a
 * draft that already stands appends nothing and says so; a draft whose
 * words already stand in a visible block — the caller's own answer, a
 * returned head, a quoted result — names that block, because the address
 * that stands is the operand the copy was made for (six teachings once
 * repeated "never store a note before saying it"). A refusal would cage;
 * the receipt teaches. */
const standingNotes = (memory: Memory, addresses: Resolver, output: Block, drafts: readonly Readonly<{ address: Address; stood: boolean; content: readonly Part[]; at: number }>[]): Content => {
  const spell = (address: Address): string => {
    try {
      return addresses.addressOf(address)
    } catch {
      return `#${address.digest}`
    }
  }
  const visible = new Map<string, Address>()
  visible.set(output.address.value, output.address)
  for (const address of addresses.table.values()) visible.set(address.value, address)
  const spoken = new Map<string, Address>()
  for (const address of visible.values()) {
    const block = memory.get(address)
    if (block === undefined) continue
    for (const text of textsOf(block)) if (text !== "" && !spoken.has(text)) spoken.set(text, address)
  }
  const notes: Content[number][] = []
  for (const { address, stood, content, at } of drafts) {
    if (stood) {
      notes.push({ kind: "text", text: `[blocks[${at}] already stood as ${spell(address)}: nothing new was appended]\n` })
      continue
    }
    const echoed = content.flatMap((part) => part.kind === "text" ? [spoken.get(part.text.trim())] : []).find((held) => held !== undefined)
    if (echoed !== undefined) notes.push({ kind: "text", text: `[blocks[${at}] repeats words already standing at ${spell(echoed)}; that address already serves as an operand — the copy was appended]\n` })
  }
  return notes
}

export const storeInstruction = (memory: Memory, graph: Graph): Instruction => ({
  validate: (args, addresses) => {
    storedBlocks(memory, args["blocks"], addresses)
  },
  relocate: (args, spelling) => {
    const relocated: Record<string, Json> = { ...args }
    const source = relocated["blocks"]
    if (!Array.isArray(source)) return relocated
    relocated["blocks"] = source.map((block): Json => {
      if (!CanonicalCodec.isRecord(block)) return block
      const sourceContent = block["content"]
      if (!Object.hasOwn(block, "content")) return block
      const parts: readonly Json[] = Array.isArray(sourceContent) ? sourceContent : [sourceContent as Json]
      const recorded = parts.map((part): Json => {
        if (!CanonicalCodec.isRecord(part) || part["kind"] !== "block") return part
        const operand = part["block"]
        if (typeof operand === "number") return part
        if (typeof operand !== "string") return part
        const address = spelling.resolve(operand)
        return address === undefined ? part : { ...part, block: spelling.addressOf(address) }
      })
      return { ...block, content: canonicalTree(recorded) }
    })
    return relocated
  },
  references: (args, addresses) => {
    if (!CanonicalCodec.isRecord(args) || !Array.isArray(args["blocks"])) return addresses.references(args)
    return Address.unique(args["blocks"].flatMap((block) => {
      if (!CanonicalCodec.isRecord(block) || !Array.isArray(block["content"])) return []
      return block["content"].flatMap((part) => {
        if (!CanonicalCodec.isRecord(part) || part["kind"] !== "block" || typeof part["block"] !== "string") return []
        const address = addresses.resolve(part["block"])
        return address === undefined ? [] : [address]
      })
    }))
  },
  execute: (args, addresses, output) => {
    const blocks = storedBlocks(memory, args["blocks"], addresses)
    const values: Address[] = []
    const drafts: Array<Readonly<{ address: Address; stood: boolean; content: readonly Part[]; at: number }>> = []
    for (const [at, block] of blocks.entries()) {
      const content: Part[] = block.content.map((part): Part => {
        if (part.kind !== "block") return part
        if (typeof part.block !== "number") return { kind: "block", block: part.block }
        const address = values[part.block]
        if (address === undefined) throw new ProcessorFault("parse_failure", `store block index ${part.block} is not earlier`)
        return { kind: "block", block: address }
      })
      const draft = BlockDraft.data(content)
      const address = memory.addressOf(draft)
      // standing is read BEFORE the append: content-addressed memory makes
      // the append itself silent about whether anything was new
      drafts.push({ address, stood: memory.contains(address), content, at })
      values.push(memory.append(draft))
    }
    const roots = graph.tips(values)
    return [...valueContent(...roots), ...standingNotes(memory, addresses, output, drafts)]
  },
})
