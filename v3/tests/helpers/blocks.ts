import type { JsonValue } from "../../core/json.ts"
import type { BlockId } from "../../core/codec.ts"
import { type Block, type Provenance, MESSAGE_TYPE, createBlock } from "../../core/block.ts"
import { buildParents } from "../../core/graph.ts"
import { messageReferencedBlocks, decodeMessage } from "../../core/message.ts"

export const testProvenance: Provenance = { kind: "machine", data: { op: "test" } }

export class TestStore {
  readonly blocks = new Map<BlockId, Block>()

  add(block: Block): Block {
    this.blocks.set(block.id, block)
    return block
  }

  get = async (id: BlockId): Promise<Block | undefined> => this.blocks.get(id)

  message(payload: JsonValue, primary?: BlockId, required: readonly BlockId[] = []): Block {
    const references = messageReferencedBlocks(decodeMessage(payload))
    return this.add(
      createBlock({
        type: MESSAGE_TYPE,
        payload,
        provenance: testProvenance,
        parents: buildParents(primary, required, references),
      }),
    )
  }
}

export const userText = (text: string): JsonValue => ({
  role: "user",
  parts: [{ kind: "text", text }],
})

export const assistantText = (text: string): JsonValue => ({
  role: "assistant",
  parts: [{ kind: "text", text }],
})

/** Append a canonical sys_bind call/result pair; returns the new tip. */
export const bindingPair = (
  store: TestStore,
  tip: BlockId,
  key: string,
  body: Readonly<{ value?: JsonValue; at?: JsonValue; pin?: BlockId }>,
): Readonly<{ call: Block; result: Block; tip: BlockId }> => {
  const input: { [k: string]: JsonValue } = { key }
  if ("value" in body && body.value !== undefined) input["value"] = body.value
  if (body.at !== undefined) input["at"] = body.at
  const targets: { [k: string]: JsonValue } = body.pin !== undefined ? { at: body.pin } : {}
  const call = store.message({ role: "tool_call", tool: "sys_bind", input, targets }, tip)
  const binding: { [k: string]: JsonValue } = { key }
  if ("value" in body && body.value !== undefined) binding["value"] = body.value
  if (body.at !== undefined) binding["at"] = body.at
  const result = store.message({ role: "tool_result", call: call.id, status: "ok", binding }, call.id)
  return { call, result, tip: result.id }
}
