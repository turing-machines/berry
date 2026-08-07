import { blockAddress, type BlockAddress } from './address.ts'
import { MESSAGE, refName, type Block, type BlockId, type RefName } from './block.ts'
import { isRecord, type JsonObject, type JsonValue } from './codec.ts'
import { invariant } from './fault.ts'
import { decodeMessage, parseRefRecord, type RefRecord, type ToolCall } from './message.ts'

export type RefState = Readonly<{
  name: RefName
  block: BlockId
  result: BlockId
}>

export type RefLookup = (id: BlockId) => Block | undefined

export function validateRefResult(result: Block, read: RefLookup): RefRecord {
  invariant(result.type === MESSAGE, 'invalid_ref_result')
  invariant(isRecord(result.payload), 'invalid_ref_result')
  exact(result.payload, ['call', 'ref', 'role', 'status'])
  const decoded = decodeMessage(result.payload)
  invariant(decoded.role === 'tool_result' && decoded.status === 'ok', 'invalid_ref_result')
  const ref = parseRefRecord(result.payload.ref)
  const callBlock = read(decoded.call)
  invariant(callBlock !== undefined && callBlock.type === MESSAGE, 'missing_ref_call')
  const call = decodeMessage(callBlock.payload)
  invariant(call.role === 'tool_call' && call.tool === 'sys_ref', 'invalid_ref_call')
  const request = refRequest(call.input)
  invariant(ref.name === request.name, 'ref_name_mismatch')

  if (request.at === null) {
    invariant(ref.block === null, 'ref_clear_mismatch')
    exactTargets(call, [])
  } else {
    exactTargets(call, ['at'])
    invariant(ref.block === call.targets!.at, 'ref_target_mismatch')
    if (request.at !== undefined && 'block' in request.at) {
      invariant(request.at.block === ref.block, 'ref_pin_mismatch')
    }
  }
  return ref
}

export function applyRef(states: ReadonlyMap<RefName, RefState>, ref: RefRecord, result: BlockId): ReadonlyMap<RefName, RefState> {
  const next = new Map(states)
  if (ref.block === null) next.delete(ref.name)
  else next.set(ref.name, Object.freeze({ name: ref.name, block: ref.block, result }))
  return next
}

export function resolveRef(states: ReadonlyMap<RefName, RefState>, address: BlockAddress): BlockId {
  if ('block' in address) return address.block
  const state = states.get(address.ref)
  invariant(state !== undefined, 'missing_ref', address.ref)
  return state.block
}

type RefRequest = Readonly<{
  name: RefName
  at?: BlockAddress | null
}>

function refRequest(value: JsonValue): RefRequest {
  invariant(isRecord(value), 'invalid_ref_input')
  const allowed = new Set(['name', 'at'])
  invariant(Object.keys(value).every((key) => allowed.has(key)) && typeof value.name === 'string', 'invalid_ref_input')
  const result: { name: RefName; at?: BlockAddress | null } = { name: refName(value.name) }
  if (Object.hasOwn(value, 'at')) result.at = value.at === null ? null : blockAddress(value.at)
  return Object.freeze(result)
}

function exactTargets(call: ToolCall, fields: readonly string[]): void {
  invariant(call.targets !== null, 'unadmitted_ref_call')
  const actual = Object.keys(call.targets).sort()
  const expected = [...fields].sort()
  invariant(actual.length === expected.length && actual.every((field, index) => field === expected[index]), 'invalid_ref_targets')
}

function exact(record: JsonObject, fields: readonly string[]): void {
  const actual = Object.keys(record).sort()
  const expected = [...fields].sort()
  invariant(actual.length === expected.length && actual.every((field, index) => field === expected[index]), 'unexpected_ref_fields')
}
