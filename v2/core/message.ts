import { blockAddress, type BlockAddress } from './address.ts'
import {
  bindingKey,
  blockId,
  createBlock,
  MESSAGE,
  refName,
  toolName,
  type BindingKey,
  type Block,
  type BlockId,
  type HeadName,
  type Provenance,
  type RefName,
  type ToolName,
} from './block.ts'
import { compareUtf8, isJson, isRecord, json, type JsonObject, type JsonValue } from './codec.ts'
import { invariant, type Fault } from './fault.ts'

export type MessagePart =
  | Readonly<{ kind: 'text'; text: string }>
  | Readonly<{ kind: 'json'; value: JsonValue }>
  | Readonly<{ kind: 'block'; block: BlockId }>

export type ContentMessage = Readonly<{
  role: 'system' | 'user' | 'assistant'
  parts: readonly MessagePart[]
}>

export type ToolTargets = Readonly<{ [field: string]: BlockId }>

export type ToolCall =
  | Readonly<{
      role: 'tool_call'
      tool: ToolName
      input: JsonValue
      targets: ToolTargets
    }>
  | Readonly<{
      role: 'tool_call'
      tool: ToolName
      input: JsonValue
      targets: null
      fault: Fault
    }>

export type ToolStatus = 'ok' | 'fault' | 'cancelled' | 'indeterminate'

export type OkResult = Readonly<{
  role: 'tool_result'
  call: BlockId
  status: 'ok'
}> & JsonObject

export type FailedResult = Readonly<{
  role: 'tool_result'
  call: BlockId
  status: Exclude<ToolStatus, 'ok'>
  fault: Readonly<{ code: string; detail?: JsonValue }>
  parts?: readonly MessagePart[]
}> & JsonObject

export type ToolResult = OkResult | FailedResult
export type Message = ContentMessage | ToolCall | ToolResult

export type RefRecord = Readonly<{
  name: RefName
  block: BlockId | null
}>

export type BindingValue = Exclude<JsonValue, null>

export type BindingRecord = Readonly<{
  key: BindingKey
  value?: BindingValue | null
  at?: BlockAddress
}>

export type Enqueued = Readonly<{
  head: HeadName
  block: BlockId
}>

export function messagePart(value: unknown): MessagePart {
  invariant(isRecord(value), 'invalid_message_part')
  const keys = Object.keys(value)
  if (value.kind === 'text') {
    invariant(keys.length === 2 && typeof value.text === 'string', 'invalid_text_part')
    return Object.freeze({ kind: 'text', text: value.text })
  }
  if (value.kind === 'json') {
    invariant(keys.length === 2 && isJson(value.value), 'invalid_json_part')
    return Object.freeze({ kind: 'json', value: json(value.value) })
  }
  if (value.kind === 'block') {
    invariant(keys.length === 2 && typeof value.block === 'string', 'invalid_block_part')
    return Object.freeze({ kind: 'block', block: blockId(value.block) })
  }
  invariant(false, 'invalid_message_part')
}

export function decodeMessage(value: unknown): Message {
  invariant(isRecord(value) && typeof value.role === 'string', 'invalid_message')
  if (value.role === 'system' || value.role === 'user' || value.role === 'assistant') {
    exactKeys(value, ['parts', 'role'])
    invariant(Array.isArray(value.parts), 'invalid_message_parts')
    return Object.freeze({ role: value.role, parts: Object.freeze(value.parts.map(messagePart)) })
  }
  if (value.role === 'tool_call') {
    invariant(typeof value.tool === 'string' && isJson(value.input), 'invalid_tool_call')
    if (value.targets === null) {
      exactKeys(value, ['fault', 'input', 'role', 'targets', 'tool'])
      const fault = parseFault(value.fault)
      return Object.freeze({
        role: 'tool_call',
        tool: toolName(value.tool),
        input: json(value.input),
        targets: null,
        fault,
      })
    }
    exactKeys(value, ['input', 'role', 'targets', 'tool'])
    return Object.freeze({
      role: 'tool_call',
      tool: toolName(value.tool),
      input: json(value.input),
      targets: toolTargets(value.targets),
    })
  }
  if (value.role === 'tool_result') return toolResult(value)
  invariant(false, 'invalid_message_role')
}

export function createMessageBlock(
  message: Message,
  source: Provenance,
  primary?: BlockId,
  attachments: readonly BlockId[] = [],
): Block {
  const payload = decodeMessage(message)
  return createBlock({
    type: MESSAGE,
    payload: payload as JsonValue,
    provenance: source,
    ...(primary === undefined ? {} : { primary }),
    attachments,
    references: messageReferences(payload),
  })
}

export function messageReferences(message: Message): readonly BlockId[] {
  if (message.role === 'system' || message.role === 'user' || message.role === 'assistant') {
    return partReferences(message.parts)
  }
  if (message.role === 'tool_call') {
    if (message.targets === null) return []
    return Object.keys(message.targets)
      .sort(compareUtf8)
      .map((field) => message.targets![field]!)
  }
  invariant('call' in message, 'invalid_tool_result')
  const references: BlockId[] = [message.call]
  const record = message as JsonObject
  if (Array.isArray(record.parts)) references.push(...partReferences(record.parts.map(messagePart)))
  if (isRecord(record.ref) && typeof record.ref.block === 'string') references.push(blockId(record.ref.block))
  if (isRecord(record.binding) && isRecord(record.binding.at) && typeof record.binding.at.block === 'string') {
    references.push(blockId(record.binding.at.block))
  }
  if (isRecord(record.enqueued) && typeof record.enqueued.block === 'string') {
    references.push(blockId(record.enqueued.block))
  }
  return references
}

export function parseRefRecord(value: unknown): RefRecord {
  invariant(isRecord(value), 'invalid_ref_record')
  exactKeys(value, ['block', 'name'])
  invariant(typeof value.name === 'string', 'invalid_ref_record')
  invariant(value.block === null || typeof value.block === 'string', 'invalid_ref_record')
  return Object.freeze({
    name: refName(value.name),
    block: value.block === null ? null : blockId(value.block),
  })
}

export function parseBindingRecord(value: unknown): BindingRecord {
  invariant(isRecord(value), 'invalid_binding_record')
  const allowed = new Set(['key', 'value', 'at'])
  invariant(Object.keys(value).every((key) => allowed.has(key)), 'invalid_binding_record')
  invariant(typeof value.key === 'string', 'invalid_binding_record')
  const hasValue = Object.hasOwn(value, 'value')
  const hasAt = Object.hasOwn(value, 'at')
  invariant(hasValue || hasAt, 'empty_binding')
  invariant(!hasValue || isJson(value.value), 'invalid_binding_value')
  invariant(!(value.value === null && hasAt), 'clear_binding_with_address')
  const record: { key: BindingKey; value?: BindingValue | null; at?: BlockAddress } = {
    key: bindingKey(value.key),
  }
  if (hasValue) record.value = json(value.value) as BindingValue | null
  if (hasAt) record.at = blockAddress(value.at)
  return Object.freeze(record)
}

export function toolTargets(value: unknown): ToolTargets {
  invariant(isRecord(value), 'invalid_tool_targets')
  const result: Record<string, BlockId> = {}
  for (const key of Object.keys(value).sort(compareUtf8)) {
    invariant(key.length > 0 && typeof value[key] === 'string', 'invalid_tool_targets')
    result[key] = blockId(value[key])
  }
  return Object.freeze(result)
}

function toolResult(value: Record<string, unknown>): ToolResult {
  invariant(typeof value.call === 'string' && typeof value.status === 'string', 'invalid_tool_result')
  const call = blockId(value.call)
  if (value.status === 'ok') {
    invariant(!Object.hasOwn(value, 'fault'), 'successful_result_with_fault')
    invariant(isJson(value), 'invalid_tool_result')
    return Object.freeze({ ...json(value) as JsonObject, role: 'tool_result', call, status: 'ok' }) as OkResult
  }
  invariant(value.status === 'fault' || value.status === 'cancelled' || value.status === 'indeterminate', 'invalid_tool_status')
  const allowed = new Set(['role', 'call', 'status', 'fault', 'parts'])
  invariant(Object.keys(value).every((key) => allowed.has(key)), 'failed_result_with_postcondition')
  const fault = parseFault(value.fault)
  const parts = Object.hasOwn(value, 'parts')
    ? (invariant(Array.isArray(value.parts), 'invalid_message_parts'), Object.freeze(value.parts.map(messagePart)))
    : undefined
  return Object.freeze({
    role: 'tool_result',
    call,
    status: value.status,
    fault,
    ...(parts === undefined ? {} : { parts }),
  }) as FailedResult
}

function parseFault(value: unknown): Fault {
  invariant(isRecord(value) && typeof value.code === 'string', 'invalid_fault')
  invariant(Object.keys(value).every((key) => key === 'code' || key === 'detail'), 'invalid_fault')
  invariant(!Object.hasOwn(value, 'detail') || isJson(value.detail), 'invalid_fault')
  return Object.freeze({
    code: value.code,
    ...(Object.hasOwn(value, 'detail') ? { detail: json(value.detail) } : {}),
  })
}

function partReferences(parts: readonly MessagePart[]): BlockId[] {
  return parts.flatMap((part) => part.kind === 'block' ? [part.block] : [])
}

function exactKeys(record: Record<string, unknown>, expected: readonly string[]): void {
  const actual = Object.keys(record).sort(compareUtf8)
  const wanted = [...expected].sort(compareUtf8)
  invariant(actual.length === wanted.length && actual.every((key, index) => key === wanted[index]), 'unexpected_fields')
}
