import { canonicalJson, json } from './codec.ts'
import { invariant } from './fault.ts'
import { verifyBlock, type Block, type BlockId } from './block.ts'
import { MESSAGE, PROCESS } from './block.ts'
import { decodeMessage, messageReferences } from './message.ts'
import { decodeProcess, parseProcessId } from './process.ts'

export type BlockReader = (id: BlockId) => Promise<Block | undefined>

export function validateAppend(existing: ReadonlyMap<BlockId, Block>, additions: readonly Block[]): readonly Block[] {
  const visible = new Map(existing)
  const accepted: Block[] = []
  for (const candidate of additions) {
    const block = verifyBlock(candidate)
    invariant(!block.parents.includes(block.id), 'self_parent')
    for (const parent of block.parents) invariant(visible.has(parent), 'missing_parent', parent)
    validateKnownParents(visible, block)
    const prior = visible.get(block.id)
    if (prior !== undefined) {
      invariant(canonicalJson(json(prior)) === canonicalJson(json(block)), 'block_collision')
      continue
    }
    visible.set(block.id, block)
    accepted.push(block)
  }
  return Object.freeze(accepted)
}

export function firstParentReaches(blocks: ReadonlyMap<BlockId, Block>, tip: BlockId, ancestor: BlockId): boolean {
  const seen = new Set<BlockId>()
  let next: BlockId | undefined = tip
  while (next !== undefined && !seen.has(next)) {
    if (next === ancestor) return true
    seen.add(next)
    next = blocks.get(next)?.parents[0]
  }
  return false
}

export async function trajectory(read: BlockReader, tip: BlockId): Promise<readonly Block[]> {
  const reverse: Block[] = []
  const seen = new Set<BlockId>()
  let next: BlockId | undefined = tip
  while (next !== undefined) {
    invariant(!seen.has(next), 'first_parent_cycle')
    seen.add(next)
    const block = await read(next)
    invariant(block !== undefined, 'missing_block', next)
    reverse.push(block)
    next = block.parents[0]
  }
  reverse.reverse()
  return Object.freeze(reverse)
}

export function isMerge(previousTip: BlockId, attachedTip: BlockId, block: Block): boolean {
  return block.parents[0] === previousTip && block.parents.slice(1).includes(attachedTip)
}

function validateKnownParents(visible: ReadonlyMap<BlockId, Block>, block: Block): void {
  if (block.type === MESSAGE) {
    const message = decodeMessage(block.payload)
    for (const reference of messageReferences(message)) {
      invariant(block.parents.includes(reference), 'missing_reference_parent', reference)
    }
    if (message.role === 'tool_result') validateToolResult(visible, block, message.call)
    return
  }
  if (block.type === PROCESS) {
    const record = decodeProcess(block.payload)
    const source = parseProcessId(record.process)
    invariant(block.parents[0] === source.call, 'invalid_process_parent')
    const callBlock = visible.get(source.call)
    invariant(callBlock?.type === MESSAGE, 'invalid_process_call')
    const call = decodeMessage(callBlock.payload)
    invariant(call.role === 'tool_call' && call.targets !== null, 'invalid_process_call')
    if ((record.event === 'stdout' || record.event === 'stderr') && record.part.kind === 'block') {
      invariant(block.parents.includes(record.part.block), 'missing_reference_parent', record.part.block)
    }
  }
}

function validateToolResult(visible: ReadonlyMap<BlockId, Block>, block: Block, call: BlockId): void {
  const callBlock = visible.get(call)
  invariant(callBlock?.type === MESSAGE, 'invalid_result_call')
  invariant(decodeMessage(callBlock.payload).role === 'tool_call', 'invalid_result_call')
  const primary = block.parents[0]
  invariant(primary !== undefined && firstParentReaches(visible, primary, call), 'result_off_call_path')

  let next: BlockId | undefined = primary
  const seen = new Set<BlockId>()
  while (next !== undefined && !seen.has(next)) {
    seen.add(next)
    const prior = visible.get(next)
    invariant(prior !== undefined, 'missing_parent', next)
    if (prior.type === MESSAGE) {
      const message = decodeMessage(prior.payload)
      invariant(message.role !== 'tool_result' || message.call !== call, 'duplicate_tool_result', call)
    }
    if (next === call) break
    next = prior.parents[0]
  }
}
