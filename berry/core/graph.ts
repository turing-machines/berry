import type { JsonValue } from "./json.ts"
import { fault } from "./fault.ts"
import type { BlockId } from "./codec.ts"
import type { BlockType } from "./names.ts"
import type { MessagePart } from "./message.ts"
import { decodeMessage, decodeMessagePart } from "./message.ts"
import { decodeProcessRecord } from "./process.ts"
import { decodeRefRecord } from "./ref.ts"
import { decodeBindingRecord } from "./binding.ts"
import { BLOB_TYPE, MESSAGE_TYPE, PROCESS_TYPE } from "./block.ts"

/**
 * The exposure law (§4.7): every typed BlockId a known payload codec
 * exposes — `MessagePart.block`, `ToolResult.call`, non-null
 * `ToolCall.targets` values, `RefRecord.block`, `BindingRecord.at.block` —
 * is a direct parent unless that ID is already present. Unknown types are
 * inert (§3.1) and expose nothing.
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
          const { ref, binding, parts } = message.extension
          if (ref !== undefined) {
            const record = decodeRefRecord(ref)
            if (record.block !== null) push(record.block)
          }
          if (binding !== undefined) {
            const record = decodeBindingRecord(binding)
            if (record.at !== undefined && "block" in record.at) push(record.at.block)
          }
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
    return out
  }
  if (type === BLOB_TYPE) return out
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
