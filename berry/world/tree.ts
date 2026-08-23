import type { Hash, Json } from "../tape/hash.ts"
import { isJsonRecord } from "../tape/hash.ts"
import { idOf } from "../tape/block.ts"
import { isPlainSegment, treeOf } from "../tape/tree.ts"
import type { Handler, ToolDefinition } from "../processor/tools.ts"
import { argsOf, faultOf } from "../processor/tools.ts"
import { isAddress } from "../processor/address.ts"

/**
 * THE TREE WORD — the world's hand that composes a tree for the model:
 * its library. The form is the tape's (tape/tree.ts); this file is the
 * tool definition and its handler, resident together.
 */
/** The tool's wire, resident with its handler: the model's own library —
 * a tree of records it can see, named by address. */
/** THE SHAPE, written once and shown wherever the form is taught or
 * refused: an object whose every property is one entry — the property's
 * name is the entry's name, its value the named record's address. (A
 * description that read "name → the address" taught a live model to write
 * `"name>#address"` strings inside an `item` array — twice; the machine's
 * own words are the first prior, so they show the form itself.) */
const SHAPE = '{ "tree": { "plan.md": "#1a2b3c4d5e6f", "notes": "#2b3c4d5e6f7a" } }'
/** THE VALUE LAW, and the mending act where it is broken: a thing that is
 * no record yet becomes one through store. */
const VALUE_LAW = `every value is the address of one record in your window, as your window writes it — ${SHAPE}; a thing that is no record yet (a URL, a title, a plan) becomes one through store { text }, and its address stands here`

/** THE ARGUMENT, READ WHOLE: the schema declares one object, and with the
 * shape shown a live model still spelled the same set of named records as
 * a LIST one call in four — name/address pairs alternating, `"name>#address"`
 * strings, singleton objects, addresses alone. A reader total over the
 * model's spellings (every unambiguous one reads; an address alone is named
 * by its position, zero-padded so the names sort in list order), strict
 * only where an item names no record — that one refusal shows the item. */
type Entry = readonly [name: string, value: Json]
const PAIR_IN_WORDS = /^\s*(.*?)\s*(?:>|→|->|:|=)\s*(#[0-9a-f]{12,})\s*$/
const entriesOfArg = (asked: Json): Readonly<{ entries: readonly Entry[] } | { unread: Json }> => {
  const wrapped = isJsonRecord(asked) && Object.keys(asked).length === 1 ? Object.values(asked)[0] : undefined // `{ item: [...] }`
  const list = Array.isArray(asked) ? asked : Array.isArray(wrapped) ? wrapped : undefined
  if (list === undefined) return isJsonRecord(asked) ? { entries: Object.entries(asked) } : { unread: asked }
  const entries: Entry[] = []
  const width = String(list.length).length
  for (let at = 0; at < list.length; at += 1) {
    const item = list[at]
    const pair = typeof item === "string" ? PAIR_IN_WORDS.exec(item) : null
    if (isAddress(item)) entries.push([String(at + 1).padStart(width, "0"), item])
    else if (pair !== null) entries.push([pair[1] as string, pair[2] as string])
    else if (isJsonRecord(item) && Object.keys(item).length === 1) entries.push(Object.entries(item)[0] as Entry)
    else if (typeof item === "string" && isAddress(list[at + 1])) entries.push([item, list[(at += 1)] as string]) // a name, then its address
    else return { unread: item }
  }
  return { entries }
}
export const TREE_TOOL: ToolDefinition = {
  name: "tree",
  description: `Compose a tree: a record that names other records by name — your stored values, loaded files, results, other trees — and answers the tree's address. The argument is ONE OBJECT, one property per record: the property's name is the entry's name (one segment, no slashes), its value the record's address exactly as written in your window — ${SHAPE}. \`load\` the tree to see its names beside their addresses, and load a child's address to read it. Re-compose and cite the new root to revise: unchanged children keep their addresses, old roots stay as history.`,
  parameters: {
    type: "object",
    properties: {
      tree: { type: "object", description: `one property per record — { "<name>": "#<12 hex>", … }; the name is one segment, no slashes; the value is the record's address as your window writes it`, additionalProperties: { type: "string" } },
    },
    required: ["tree"],
  },
}

/** THE HANDLER: every value resolves through the visible set — the one
 * place an operand naming a record is resolved (parse admitted the call,
 * so an address-shaped value is visible; anything else is no address). The
 * tree stands before the pair that names it (M3); the pair carries it
 * as a block part. */
export const treeStore: Handler = ({ args, addresses }) => {
  const read = entriesOfArg(argsOf(args)["tree"] ?? null)
  if (!("entries" in read)) return faultOf("tree_invalid", { observed: JSON.stringify(read.unread).slice(0, 200), expected: VALUE_LAW })
  const entries: { [name: string]: Hash } = {}
  for (const [name, value] of read.entries) {
    if (!isPlainSegment(name)) return faultOf("tree_invalid", { observed: name, expected: `a name is one segment: no slashes, not . or .. — ${SHAPE}` })
    const hash = isAddress(value) ? addresses.get(value) : undefined
    if (hash === undefined) return faultOf("tree_invalid", { observed: `${JSON.stringify(name)}: ${JSON.stringify(value).slice(0, 200)}`, expected: VALUE_LAW })
    entries[name] = hash
  }
  const draft = treeOf(entries, "model") // the model composed it: its hand, not the world's
  return { content: [{ kind: "block", block: idOf(draft) }], appends: [draft] }
}

