import type { DecodedCall } from '../aci/decode.ts'
import { MESSAGE, type Block, type BlockId, type BindingKey, type Provenance, type ToolName } from '../core/block.ts'
import { validateBindingResult } from '../core/binding.ts'
import { equalJson } from '../core/codec.ts'
import { invariant } from '../core/fault.ts'
import { createMessageBlock, decodeMessage, type BindingRecord } from '../core/message.ts'

export type BindingFact = Readonly<{
  binding: BindingRecord
  call: Block
}>

export function bindingFacts(path: readonly Block[]): ReadonlyMap<BindingKey, BindingFact> {
  const byId = new Map(path.map((block) => [block.id, block]))
  const facts = new Map<BindingKey, BindingFact>()
  for (const block of path) {
    try {
      const binding = validateBindingResult(block, (id) => byId.get(id))
      const result = decodeMessage(block.payload)
      invariant(result.role === 'tool_result', 'invalid_binding_result')
      const call = byId.get(result.call)
      invariant(call !== undefined, 'missing_binding_call')
      facts.set(binding.key, Object.freeze({ binding, call }))
    } catch {
      // Non-binding blocks and malformed imported candidates are inert.
    }
  }
  return facts
}

export function needsContinuation(path: readonly Block[]): boolean {
  const tip = path.at(-1)
  if (tip?.type !== MESSAGE) return false
  const result = decodeMessage(tip.payload)
  if (result.role !== 'tool_result') return false
  const call = path.find((block) => block.id === result.call)
  return call?.provenance.kind === 'llm'
}

export function failureStreak(path: readonly Block[], candidate: DecodedCall): number {
  const byId = new Map(path.map((block) => [block.id, block]))
  let count = 0
  for (let index = path.length - 1; index >= 0; index -= 1) {
    const block = path[index]!
    if (block.type !== MESSAGE) continue
    const message = decodeMessage(block.payload)
    if (message.role === 'user') return count
    if (message.role !== 'tool_result') continue
    if (message.status === 'ok') return count
    const callBlock = byId.get(message.call)
    if (callBlock?.type !== MESSAGE) return count
    const call = decodeMessage(callBlock.payload)
    if (call.role !== 'tool_call' || call.tool !== candidate.name || !equalJson(call.input, candidate.input)) return count
    count += 1
  }
  return count
}

export function unfinishedCalls(path: readonly Block[]): readonly Block[] {
  const finished = new Set<BlockId>()
  for (const block of path) {
    if (block.type !== MESSAGE) continue
    const message = decodeMessage(block.payload)
    if (message.role === 'tool_result') finished.add(message.call)
  }
  return Object.freeze(path.filter((block) => {
    if (block.type !== MESSAGE) return false
    const message = decodeMessage(block.payload)
    return message.role === 'tool_call' && !finished.has(block.id)
  }))
}

export function terminalResults(
  calls: readonly Block[],
  parent: BlockId,
  source: Provenance,
  code: string,
  uncertain: (tool: ToolName) => boolean,
): readonly Block[] {
  const results: Block[] = []
  let tip = parent
  for (const callBlock of calls) {
    const call = decodeMessage(callBlock.payload)
    invariant(call.role === 'tool_call', 'invalid_tool_call')
    const result = createMessageBlock(decodeMessage(call.targets === null
      ? {
          role: 'tool_result',
          call: callBlock.id,
          status: 'fault',
          fault: call.fault,
        }
      : {
          role: 'tool_result',
          call: callBlock.id,
          status: uncertain(call.tool) ? 'indeterminate' : 'cancelled',
          fault: { code },
        }), source, tip)
    results.push(result)
    tip = result.id
  }
  return Object.freeze(results)
}
