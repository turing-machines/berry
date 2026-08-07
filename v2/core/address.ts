import { blockId, refName, type BlockId, type RefName } from './block.ts'
import { invariant } from './fault.ts'

export type BlockAddress = Readonly<{ block: BlockId }> | Readonly<{ ref: RefName }>

export function blockAddress(value: unknown): BlockAddress {
  invariant(value !== null && typeof value === 'object' && !Array.isArray(value), 'invalid_block_address', {
    path: '$',
    expected: 'object with exactly one string field: block or ref',
    actual: valueKind(value),
  })
  const record = value as Record<string, unknown>
  const keys = Object.keys(record)
  if (keys.length === 1 && typeof record.block === 'string') return Object.freeze({ block: blockId(record.block) })
  if (keys.length === 1 && typeof record.ref === 'string') return Object.freeze({ ref: refName(record.ref) })
  invariant(false, 'invalid_block_address', {
    path: '$',
    expected: 'exactly {"block":"<BlockId>"} or {"ref":"<RefName>"}',
    fields: keys,
  })
}

export function pinned(address: BlockAddress): BlockId | undefined {
  return 'block' in address ? address.block : undefined
}

function valueKind(value: unknown): string {
  if (value === undefined) return 'missing'
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  return typeof value
}
