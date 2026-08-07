import {
  blockId,
  createBlock,
  headName,
  PROCESS,
  type Block,
  type BlockId,
  type HeadName,
  type ProcessId,
  type Provenance,
} from './block.ts'
import { canonicalJson, isRecord, json, parseJson, type JsonValue } from './codec.ts'
import { invariant } from './fault.ts'
import { messagePart, type MessagePart } from './message.ts'

export type ProcessRecord =
  | Readonly<{ process: ProcessId; event: 'stdout' | 'stderr'; part: MessagePart }>
  | Readonly<{ process: ProcessId; event: 'exit'; code: number | null; signal: string | null }>
  | Readonly<{ process: ProcessId; event: 'lost' }>

export type ProcessSource = Readonly<{
  head: HeadName
  call: BlockId
}>

export function processId(head: HeadName, call: BlockId): ProcessId {
  const encoded = Buffer.from(canonicalJson([head, call]), 'utf8').toString('base64url')
  return `process:v1:${encoded}` as ProcessId
}

export function parseProcessId(value: string): ProcessSource {
  invariant(value.startsWith('process:v1:'), 'invalid_process_id')
  let decoded: JsonValue
  try {
    decoded = parseJson(Buffer.from(value.slice('process:v1:'.length), 'base64url').toString('utf8'))
  } catch {
    invariant(false, 'invalid_process_id')
  }
  invariant(Array.isArray(decoded) && decoded.length === 2, 'invalid_process_id')
  invariant(typeof decoded[0] === 'string' && typeof decoded[1] === 'string', 'invalid_process_id')
  const source = Object.freeze({ head: headName(decoded[0]), call: blockId(decoded[1]) })
  invariant(processId(source.head, source.call) === value, 'noncanonical_process_id')
  return source
}

export function processIdValue(value: string): ProcessId {
  parseProcessId(value)
  return value as ProcessId
}

export function decodeProcess(value: unknown): ProcessRecord {
  invariant(isRecord(value) && typeof value.process === 'string' && typeof value.event === 'string', 'invalid_process_record')
  const id = processIdValue(value.process)
  if (value.event === 'stdout' || value.event === 'stderr') {
    exact(value, ['event', 'part', 'process'])
    return Object.freeze({ process: id, event: value.event, part: messagePart(value.part) })
  }
  if (value.event === 'exit') {
    exact(value, ['code', 'event', 'process', 'signal'])
    invariant(value.code === null || Number.isSafeInteger(value.code), 'invalid_exit_code')
    invariant(value.signal === null || typeof value.signal === 'string', 'invalid_exit_signal')
    return Object.freeze({ process: id, event: 'exit', code: value.code as number | null, signal: value.signal as string | null })
  }
  if (value.event === 'lost') {
    exact(value, ['event', 'process'])
    return Object.freeze({ process: id, event: 'lost' })
  }
  invariant(false, 'invalid_process_event')
}

export function createProcessBlock(record: ProcessRecord, source: Provenance): Block {
  const checked = decodeProcess(record)
  const launch = parseProcessId(checked.process)
  const references = checked.event === 'stdout' || checked.event === 'stderr'
    ? checked.part.kind === 'block' ? [checked.part.block] : []
    : []
  return createBlock({
    type: PROCESS,
    payload: json(checked),
    provenance: source,
    primary: launch.call,
    references,
  })
}

function exact(record: Record<string, unknown>, keys: readonly string[]): void {
  const actual = Object.keys(record).sort()
  const expected = [...keys].sort()
  invariant(actual.length === expected.length && actual.every((key, index) => key === expected[index]), 'unexpected_fields')
}
