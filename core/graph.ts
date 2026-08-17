import type { JsonValue } from "./json.ts"
import { fault } from "./fault.ts"
import type { BlockId } from "./codec.ts"
import type { BlockType } from "./names.ts"
import type { MessagePart } from "./message.ts"
import { decodeMessage, decodeMessagePart } from "./message.ts"
import { decodeProcessRecord } from "./process.ts"
import { decodeSignatureValue } from "./sign.ts"
import { decodeStoreRecord } from "./store.ts"
import type { Block } from "./block.ts"
import { MESSAGE_TYPE, PROCESS_TYPE } from "./block.ts"

/**
 * The exposure law (§4.7): every typed BlockId a known payload codec
 * exposes — `MessagePart.block`, `ToolResult.call`, non-null
 * `ToolCall.targets` values, `StoreRecord.block`, a signature's `over` —
 * is a direct parent unless that ID is already present. Unknown types
 * are inert (§3.1) and expose nothing.
 */
export const exposedBlockIds = (type: BlockType, payload: JsonValue): readonly BlockId[] => {
  const out: BlockId[] = []
  const push = (id: BlockId): void => {
    if (!out.includes(id)) out.push(id)
  }
  const pushParts = (parts: readonly MessagePart[]): void => {
    for (const part of parts) if (part.kind === "block") push(part.block)
  }
  if (type === MESSAGE_TYPE) {
    const message = decodeMessage(payload)
    switch (message.role) {
      case "system":
      case "user":
      case "assistant":
        pushParts(message.parts)
        break
      case "tool_call":
        if (message.targets !== null) for (const id of Object.values(message.targets)) push(id)
        break
      case "tool_result": {
        push(message.call)
        if (message.status === "ok") {
          const { store, parts, signature } = message.extension
          if (store !== undefined) {
            const record = decodeStoreRecord(store)
            if (record.block !== null) push(record.block)
          }
          // §15.S3: what was signed is pinned forever — the
          // signed block attaches as a parent of the result by graph law.
          if (signature !== undefined) push(decodeSignatureValue(signature).over)
          if (Array.isArray(parts)) {
            pushParts(parts.map((p, i) => decodeMessagePart(p as JsonValue, `$.parts[${i}]`)))
          }
        } else if (message.parts !== undefined) {
          pushParts(message.parts)
        }
        break
      }
    }
    return out
  }
  if (type === PROCESS_TYPE) {
    const record = decodeProcessRecord(payload)
    if (record.event === "stdout" || record.event === "stderr") {
      if (record.part.kind === "block") push(record.part.block)
    }
    // §4.7/§11.13: the revival's program pin — exposed, so the closure
    // of a revival carries its program LOCALLY; before this, the claim
    // "a chain of revivals stays self-sufficient" held only transitively
    // through the anchor chain, and every other pin has a local guarantee.
    if (record.event === "revived") push(record.program)
    return out
  }
  return out // a blob descriptor exposes nothing — its bytes are BlobStore's
}

/**
 * The copy gesture (§5.6): the unit of copy is a closure — the roots and
 * their transitive parents, parents first, deterministic in root and
 * parent order. §4.7 makes parents the complete reference index, so no
 * payload introspection is needed, and the resulting order satisfies
 * §4.4 in any destination store. A missing block faults: a closure with
 * a hole is not a smaller closure, it is no closure at all.
 */
export const closureOf = (
  read: (id: BlockId) => Block | undefined,
  roots: readonly BlockId[],
): readonly Block[] => {
  const out: Block[] = []
  const done = new Set<string>()
  const stack: Array<{ block: Block; next: number }> = []
  const enter = (id: BlockId): void => {
    if (done.has(id)) return
    done.add(id)
    const block = read(id)
    if (block === undefined) throw fault("block_unknown", { block: id })
    stack.push({ block, next: 0 })
  }
  for (const root of roots) {
    enter(root)
    while (stack.length > 0) {
      const frame = stack[stack.length - 1]!
      const parent = frame.block.parents[frame.next]
      if (parent !== undefined) {
        frame.next += 1
        enter(parent)
      } else {
        stack.pop()
        out.push(frame.block)
      }
    }
  }
  return out
}

/**
 * Admission side of §4.7: every exposed ID must stand among the ordered
 * parents. Validation only — the list is never rewritten (§4.3).
 */
export const checkExposedParents = (
  type: BlockType,
  payload: JsonValue,
  parents: readonly BlockId[],
): void => {
  const present = new Set<string>(parents)
  for (const id of exposedBlockIds(type, payload)) {
    if (!present.has(id)) {
      throw fault("graph_parent_missing", { exposed: id, parents: [...parents] })
    }
  }
}
