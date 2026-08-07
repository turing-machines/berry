import { headName, type BlockId, type HeadName, type ProcessId } from '../../core/block.ts'
import { isRecord, type JsonObject, type JsonValue } from '../../core/codec.ts'
import { BerryError, invariant } from '../../core/fault.ts'
import { blockAddress } from '../../core/address.ts'
import type { AdmissionContext } from '../systool-table.ts'
import { processIdValue } from '../../core/process.ts'

export const ADDRESS_SCHEMA: JsonObject = Object.freeze({
  description: 'BlockAddress object with exactly one field: block pins an exact BlockId, while ref follows the current value of a RefName. Example: {"ref":"tool/<name>"}.',
  type: 'object',
  properties: {
    block: { type: 'string', description: 'Exact BlockId. Do not set ref beside it.' },
    ref: { type: 'string', description: 'Current value of this RefName. Do not set block beside it.' },
  },
  anyOf: [
    { required: ['block'] },
    { required: ['ref'] },
  ],
  minProperties: 1,
  maxProperties: 1,
  additionalProperties: false,
})

export function inputSchema(
  properties: Readonly<Record<string, JsonValue>>,
  required: readonly string[] = [],
): JsonObject {
  return Object.freeze({
    type: 'object',
    properties,
    required,
    additionalProperties: false,
  })
}

export function inputObject(value: JsonValue, allowed: readonly string[]): Record<string, JsonValue> {
  invariant(isRecord(value), 'invalid_systool_input', {
    path: '$', expected: 'object', actual: valueKind(value),
  })
  const unexpected = Object.keys(value).filter((key) => !allowed.includes(key))
  invariant(unexpected.length === 0, 'unexpected_systool_input', {
    path: '$', expectedFields: allowed, unexpectedFields: unexpected,
  })
  return value
}

export async function pin(
  context: AdmissionContext,
  value: JsonValue | undefined,
  fallback: boolean,
): Promise<BlockId> {
  if (value !== undefined) {
    try {
      return await context.resolve(blockAddress(value))
    } catch (error) {
      if (!(error instanceof BerryError) || error.fault.code !== 'invalid_block_address') throw error
      throw new BerryError('invalid_block_address', {
        cause: error.fault.detail ?? null,
        repair: 'Pass exactly {"block":"<BlockId>"} using the block value shown in the producing tool result, or {"ref":"<RefName>"}. An empty object is never an address.',
      })
    }
  }
  invariant(fallback && context.assistant !== undefined, 'missing_default_assistant', {
    path: '$.at',
    expected: 'BlockAddress, or assistant content emitted before this call in the same model output',
    actual: 'missing',
    repair: 'emit the complete content as assistant text, then call sys_ref with omitted at in that same output',
    note: 'write_file and bash results are Computer records, not assistant content and not implicit BlockAddresses',
  })
  return context.assistant
}

export function parseHead(value: JsonValue | undefined): HeadName {
  invariant(typeof value === 'string', 'invalid_head_name', {
    expected: 'HeadName string', actual: valueKind(value),
  })
  return headName(value)
}

export function parseProcess(value: JsonValue | undefined): ProcessId {
  invariant(typeof value === 'string' && value.startsWith('process:v1:'), 'invalid_process_id', {
    expected: 'ProcessId returned by sys_exec', actual: valueKind(value),
  })
  return processIdValue(value)
}

export function strings(value: JsonValue | undefined): readonly string[] {
  if (value === undefined) return []
  invariant(Array.isArray(value) && value.every((item) => typeof item === 'string'), 'invalid_args', {
    path: '$.args', expected: 'array of strings', actual: valueKind(value),
  })
  return Object.freeze([...value]) as readonly string[]
}

function valueKind(value: unknown): string {
  if (value === undefined) return 'missing'
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  return typeof value
}
