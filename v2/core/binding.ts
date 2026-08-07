import type { BlockAddress } from './address.ts'
import { MESSAGE, type BindingKey, type Block, type BlockId } from './block.ts'
import { equalJson, isRecord, json, type JsonObject, type JsonValue } from './codec.ts'
import { invariant } from './fault.ts'
import { decodeMessage, parseBindingRecord, type BindingRecord, type BindingValue, type ToolCall } from './message.ts'

export type Binding = Readonly<{
  key: BindingKey
  value?: BindingValue
  at?: BlockAddress
  result: BlockId
}>

export type BindingView = ReadonlyMap<BindingKey, Binding>
export type BindingLookup = (id: BlockId) => Block | undefined

export function validateBindingResult(result: Block, read: BindingLookup): BindingRecord {
  invariant(result.type === MESSAGE && isRecord(result.payload), 'invalid_binding_result')
  exact(result.payload, ['binding', 'call', 'role', 'status'])
  const decoded = decodeMessage(result.payload)
  invariant(decoded.role === 'tool_result' && decoded.status === 'ok', 'invalid_binding_result')
  const binding = parseBindingRecord(result.payload.binding)
  const callBlock = read(decoded.call)
  invariant(callBlock !== undefined && callBlock.type === MESSAGE, 'missing_binding_call')
  const call = decodeMessage(callBlock.payload)
  invariant(call.role === 'tool_call' && call.tool === 'sys_bind', 'invalid_binding_call')
  const request = bindingRequest(call.input)
  invariant(equalJson(json(request), json(binding)), 'binding_result_mismatch')
  exactTargets(call, request.at === undefined ? [] : ['at'])
  if (request.at !== undefined && 'block' in request.at) {
    invariant(call.targets!.at === request.at.block, 'binding_pin_mismatch')
  }
  return binding
}

export function foldBindings(path: readonly Block[], read: BindingLookup): BindingView {
  const view = new Map<BindingKey, Binding>()
  for (const block of path) {
    let record: BindingRecord
    try {
      record = validateBindingResult(block, read)
    } catch {
      continue
    }
    if (record.value === null) {
      view.delete(record.key)
      continue
    }
    view.set(record.key, Object.freeze({
      key: record.key,
      ...(record.value === undefined ? {} : { value: record.value }),
      ...(record.at === undefined ? {} : { at: record.at }),
      result: block.id,
    }))
  }
  return view
}

function bindingRequest(value: JsonValue): BindingRecord {
  invariant(isRecord(value), 'invalid_binding_input')
  const allowed = new Set(['key', 'value', 'at'])
  invariant(Object.keys(value).every((key) => allowed.has(key)), 'invalid_binding_input')
  return parseBindingRecord(value)
}

function exactTargets(call: ToolCall, fields: readonly string[]): void {
  invariant(call.targets !== null, 'unadmitted_binding_call')
  const actual = Object.keys(call.targets).sort()
  const expected = [...fields].sort()
  invariant(actual.length === expected.length && actual.every((field, index) => field === expected[index]), 'invalid_binding_targets')
}

function exact(record: JsonObject, fields: readonly string[]): void {
  const actual = Object.keys(record).sort()
  const expected = [...fields].sort()
  invariant(actual.length === expected.length && actual.every((field, index) => field === expected[index]), 'unexpected_binding_fields')
}
