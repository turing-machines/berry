import type { Hash } from "../tape/hash.ts"
import { isJsonRecord } from "../tape/hash.ts"
import { idOf } from "../tape/block.ts"
import { isPlainSegment, treeOf } from "../tape/tree.ts"
import type { Handler, ToolDefinition } from "../processor/tools.ts"
import { argsOf, faultOf } from "../processor/tools.ts"
import { isHandle } from "../processor/handles.ts"

/**
 * THE TREE WORD — the world's hand that composes a tree for the model:
 * its library. The form is the tape's (tape/tree.ts); this file is the
 * tool definition and its handler, resident together.
 */
/** The tool's wire, resident with its handler: the model's own library —
 * a tree of records it can see, named by handle. */
export const TREE_TOOL: ToolDefinition = {
  name: "tree",
  description:
    "Compose a tree: a record that names other records by name — your stored values, loaded files, results, other trees — and answers the tree's handle. `load` it to see its names beside their handles; `load { handle, path }` walks into it. Re-compose and cite the new root to revise: unchanged children keep their addresses, old roots stay as history.",
  parameters: {
    type: "object",
    properties: {
      tree: { type: "object", description: "name → the handle of the record it names (#<12 hex>); a name is one segment, no slashes", additionalProperties: { type: "string" } },
    },
    required: ["tree"],
  },
}

/** THE HANDLER: every value resolves through the visible set — the one
 * place an operand naming a record is resolved (parse admitted the call,
 * so a handle-shaped value is visible; anything else is no handle). The
 * tree stands before the pair that names it (M3); the pair carries it
 * as a block part. */
export const treeStore: Handler = ({ args, handles }) => {
  const asked = argsOf(args)["tree"]
  if (!isJsonRecord(asked)) return faultOf("tree_invalid", { expected: 'tree { tree: { "name": "#handle", … } }' })
  const entries: { [name: string]: Hash } = {}
  for (const [name, value] of Object.entries(asked)) {
    if (!isPlainSegment(name)) return faultOf("tree_invalid", { observed: name, expected: "a name is one segment: no slashes, not . or .." })
    const hash = isHandle(value) ? handles.get(value) : undefined
    if (hash === undefined) return faultOf("tree_invalid", { observed: String(value), expected: "the handle of a record in your window (#<12 hex>)" })
    entries[name] = hash
  }
  const draft = treeOf(entries)
  return { content: [{ kind: "block", block: idOf(draft) }], appends: [draft] }
}

