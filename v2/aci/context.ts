import { BLOB, blockId, decodeBlobRecord, MESSAGE, type Block, type BlockId } from '../core/block.ts'
import { isRecord, type JsonValue } from '../core/codec.ts'
import { invariant } from '../core/fault.ts'
import { decodeMessage, type MessagePart } from '../core/message.ts'
import { renderResult as renderToolResult } from './result-render.ts'
import type { LlmContent, LlmContext, LlmContextMessage, LlmMedia } from './types.ts'

export type ContextInput = Readonly<{
  prefix: readonly Block[]
  notices?: readonly JsonValue[]
  window: readonly Block[]
  tools: readonly JsonValue[]
  read: (id: BlockId) => Block | undefined
  media: ReadonlyMap<BlockId, LlmMedia>
  expand: ReadonlySet<BlockId>
}>

export function composeContext(input: ContextInput): LlmContext {
  const messages: LlmContextMessage[] = []
  for (const block of input.prefix) {
    invariant(block.type === MESSAGE, 'invalid_prefix_block')
    const message = decodeMessage(block.payload)
    invariant(message.role === 'system' || message.role === 'user' || message.role === 'assistant', 'invalid_prefix_role')
    messages.push(Object.freeze({ role: 'system', content: renderParts(message.parts, input, true) }))
  }
  for (const notice of input.notices ?? []) messages.push(Object.freeze({ role: 'system', content: notice }))
  for (const block of input.window) {
    if (block.type !== MESSAGE) continue
    const message = decodeMessage(block.payload)
    if (message.role === 'system' || message.role === 'user' || message.role === 'assistant') {
      messages.push(Object.freeze({ role: message.role, content: renderParts(message.parts, input, false) }))
    } else if (message.role === 'tool_call') {
      messages.push(Object.freeze({
        role: 'tool_call',
        content: { call: block.id, tool: message.tool, input: message.input },
      }))
    } else {
      invariant(message.role === 'tool_result', 'invalid_tool_result')
      messages.push(Object.freeze({
        role: 'tool_result',
        content: renderResult(renderToolResult(message, { read: input.read }), input),
      }))
    }
  }
  return Object.freeze({ messages: Object.freeze(messages), tools: Object.freeze([...input.tools]) })
}

export function boundedWindow(path: readonly Block[], maximum: number, after?: BlockId): readonly Block[] {
  invariant(Number.isSafeInteger(maximum) && maximum > 0, 'invalid_window_bound')
  let start = 0
  if (after !== undefined) {
    const boundary = path.findIndex((block) => block.id === after)
    invariant(boundary >= 0, 'window_after_off_path')
    start = boundary + 1
    invariant(!splitsExchange(path, start), 'window_after_splits_exchange')
  }
  start = Math.max(start, path.length - maximum)
  while (start > 0 && isResult(path[start]!)) {
    const call = resultCall(path[start]!)
    const callIndex = path.findIndex((block) => block.id === call)
    invariant(callIndex >= 0, 'orphan_tool_result')
    start = callIndex
  }
  invariant(path.length - start <= maximum || !containsCompleteExchange(path.slice(start)), 'tool_exchange_exceeds_window')
  return Object.freeze(path.slice(start))
}

function renderParts(parts: readonly MessagePart[], input: ContextInput, expand: boolean): readonly LlmContent[] {
  return parts.map((part) => {
    if (part.kind !== 'block') return part as JsonValue
    const hydrated = input.media.get(part.block)
    if (hydrated !== undefined) return hydrated
    const target = input.read(part.block)
    invariant(target !== undefined, 'missing_part_block')
    if (target.type === BLOB) {
      const descriptor = decodeBlobRecord(target.payload)
      return {
        kind: 'block',
        block: part.block,
        type: 'blob',
        mediaType: descriptor.mediaType,
        size: descriptor.size,
      }
    }
    if ((expand || input.expand.has(part.block)) && target.type === MESSAGE) {
      const nested = decodeMessage(target.payload)
      if (nested.role === 'system' || nested.role === 'user' || nested.role === 'assistant') {
        return { kind: 'block', block: part.block, parts: renderParts(nested.parts, input, false) }
      }
    }
    return { kind: 'block', block: part.block, type: target.type, payload: target.payload }
  })
}

function renderResult(payload: JsonValue, input: ContextInput): LlmContent {
  invariant(isRecord(payload), 'invalid_tool_result')
  if (!Array.isArray(payload.parts)) return payload
  return {
    ...payload,
    parts: renderParts(payload.parts.map((part) => part as MessagePart), input, false),
  }
}

function isResult(block: Block): boolean {
  return block.type === MESSAGE && isRecord(block.payload) && block.payload.role === 'tool_result'
}

function resultCall(block: Block): BlockId {
  invariant(isRecord(block.payload) && typeof block.payload.call === 'string', 'invalid_tool_result')
  return blockId(block.payload.call)
}

function splitsExchange(path: readonly Block[], start: number): boolean {
  if (start >= path.length || !isResult(path[start]!)) return false
  return path.slice(0, start).some((block) => block.id === resultCall(path[start]!))
}

function containsCompleteExchange(path: readonly Block[]): boolean {
  const ids = new Set(path.map((block) => block.id))
  return path.some((block) => isResult(block) && ids.has(resultCall(block)))
}
