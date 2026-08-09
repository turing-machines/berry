import type { JsonValue } from "../core/json.ts"
import type { BlockId } from "../core/codec.ts"
import { type Block, type Provenance, MESSAGE_TYPE, createBlock } from "../core/block.ts"
import { buildParents } from "../core/graph.ts"
import {
  type Fault,
} from "../core/fault.ts"
import {
  type MessagePart,
  type ToolStatus,
  decodeMessage,
  messageReferencedBlocks,
} from "../core/message.ts"
import { type BindingRecord, SYS_BIND, encodeBindingRecord } from "../core/binding.ts"
import { machineProvenance } from "./types.ts"

/** Build one canonical message block: primary parent first, then
 * operation-required attachments, then payload-codec references (law 6). */
export const messageBlock = (
  payload: JsonValue,
  provenance: Provenance,
  primary: BlockId | undefined,
  required: readonly BlockId[] = [],
): Block => {
  const references = messageReferencedBlocks(decodeMessage(payload))
  return createBlock({
    type: MESSAGE_TYPE,
    payload,
    provenance,
    parents: buildParents(primary, required, references),
  })
}

/**
 * Landing blocks (§4 Head IPC): each queued input becomes one `user` message
 * with a `block` part naming the transferred block, keeping the target tip
 * as `parents[0]` and attaching the transferred block as an additional
 * parent. Chaining in queue order makes messages visible without copying
 * content or importing the source BindingView.
 */
export const landingBlocks = (tip: BlockId, queued: readonly BlockId[]): readonly Block[] => {
  const blocks: Block[] = []
  let cursor = tip
  for (const input of queued) {
    const block = messageBlock(
      { role: "user", parts: [{ kind: "block", block: input }] },
      machineProvenance("land"),
      cursor,
    )
    blocks.push(block)
    cursor = block.id
  }
  return blocks
}

export const assistantBlock = (tip: BlockId, parts: readonly MessagePart[], provenance: Provenance): Block =>
  messageBlock({ role: "assistant", parts: parts as unknown as JsonValue }, provenance, tip)

export const okResultBlock = (
  tip: BlockId,
  call: BlockId,
  extension: Readonly<{ [field: string]: JsonValue }>,
  required: readonly BlockId[] = [],
): Block => {
  const payload: { [k: string]: JsonValue } = { role: "tool_result", call, status: "ok" }
  for (const field of Object.keys(extension)) {
    const value = extension[field]
    if (value !== undefined) payload[field] = value
  }
  return messageBlock(payload, machineProvenance("settle"), tip, required)
}

export const failedResultBlock = (
  tip: BlockId,
  call: BlockId,
  status: Exclude<ToolStatus, "ok">,
  failure: Fault,
  parts?: readonly MessagePart[],
  required: readonly BlockId[] = [],
): Block => {
  const payload: { [k: string]: JsonValue } = {
    role: "tool_result",
    call,
    status,
    fault: failure as unknown as JsonValue,
  }
  if (parts !== undefined) payload["parts"] = parts as unknown as JsonValue
  return messageBlock(payload, machineProvenance("settle"), tip, required)
}

/**
 * One internal machine sys_bind call/result pair (§8, §10 Boot): the same
 * `tool_call`/`tool_result.binding` convention as every later sys_bind; the
 * result is the sole source of the applied binding. Returns the new tip.
 */
export const bindPairBlocks = (
  tip: BlockId | undefined,
  record: BindingRecord,
  pin: BlockId | undefined,
  op: string,
): Readonly<{ call: Block; result: Block; tip: BlockId }> => {
  const encoded = encodeBindingRecord(record)
  const call = messageBlock(
    {
      role: "tool_call",
      tool: SYS_BIND,
      input: encoded,
      targets: pin === undefined ? {} : { at: pin },
    },
    machineProvenance(op),
    tip,
  )
  const result = messageBlock(
    { role: "tool_result", call: call.id, status: "ok", binding: encoded },
    machineProvenance(op),
    call.id,
  )
  return { call, result, tip: result.id }
}
