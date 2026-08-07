import { toolName, type Block, type BlockId, type Provenance } from '../core/block.ts'
import type { JsonObject } from '../core/codec.ts'
import { invariant } from '../core/fault.ts'
import { createMessageBlock, decodeMessage, parseBindingRecord, type BindingRecord } from '../core/message.ts'

export type BindingPair = Readonly<{
  binding: BindingRecord
  call: Block
  result: Block
  blocks: readonly [Block, Block]
}>

export function bindingPair(input: JsonObject, source: Provenance, parent: BlockId): BindingPair {
  const binding = parseBindingRecord(input)
  const target = binding.at === undefined
    ? undefined
    : 'block' in binding.at
      ? binding.at.block
      : undefined
  invariant(binding.at === undefined || target !== undefined, 'internal_binding_must_pin')
  const call = createMessageBlock({
    role: 'tool_call',
    tool: toolName('sys_bind'),
    input: binding,
    targets: target === undefined ? {} : { at: target },
  }, source, parent)
  const result = createMessageBlock(decodeMessage({
    role: 'tool_result',
    call: call.id,
    status: 'ok',
    binding,
  }), source, call.id)
  return Object.freeze({
    binding,
    call,
    result,
    blocks: Object.freeze([call, result] as const),
  })
}
