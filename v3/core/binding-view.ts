import type { BlockId } from "./codec.ts"
import type { BindingKey } from "./names.ts"
import type { BlockAddress } from "./address.ts"
import { type Block, MESSAGE_TYPE } from "./block.ts"
import { type AdmittedToolCall, type OkResult, decodeMessage } from "./message.ts"
import { type BindingRecord, type BindingValue, SYS_BIND, validateBindingResult } from "./binding.ts"

/**
 * BindingView (§6): the derived effective binding map at one trajectory tip —
 * a pure fold of successful `tool_result.binding` records along `parents[0]`
 * whose referenced calls satisfy the exact `sys_bind` contract. Later results
 * shadow earlier ones, null removes a key, merge parents never import
 * bindings, and a field named `binding` on any other result is inert.
 */
export type Binding = Readonly<{
  key: BindingKey
  value?: BindingValue
  at?: BlockAddress
  result: BlockId
}>

export type BindingView = ReadonlyMap<BindingKey, Binding>

export type GetBlock = (id: BlockId) => Promise<Block | undefined>

type Candidate = Readonly<{
  result: OkResult
  resultId: BlockId
}>

const toBinding = (record: BindingRecord, resultId: BlockId): Binding | null => {
  if (record.value === null) return null
  return {
    key: record.key,
    ...(record.value !== undefined ? { value: record.value } : {}),
    ...(record.at !== undefined ? { at: record.at } : {}),
    result: resultId,
  }
}

/**
 * Walking tip-ward-first makes shadowing a first-write-wins rule: results
 * land in original call order (§9), so the first valid record seen for a key
 * on the backward walk is the latest on the trajectory. A result whose call
 * is never encountered on the same first-parent path stays inert.
 */
export const foldBindingView = async (get: GetBlock, tip: BlockId | undefined): Promise<BindingView> => {
  const settled = new Map<BindingKey, Binding | null>()
  const pendingByCall = new Map<BlockId, Candidate[]>()

  let cursor = tip
  while (cursor !== undefined) {
    const block = await get(cursor)
    if (block === undefined) break
    if (block.type === MESSAGE_TYPE) {
      let message
      try {
        message = decodeMessage(block.payload)
      } catch {
        message = undefined
      }
      if (message !== undefined) {
        if (message.role === "tool_result" && message.status === "ok" && "binding" in message.extension) {
          const candidates = pendingByCall.get(message.call) ?? []
          candidates.push({ result: message, resultId: block.id })
          pendingByCall.set(message.call, candidates)
        }
        if (message.role === "tool_call" && message.targets !== null && message.tool === SYS_BIND) {
          const candidates = pendingByCall.get(block.id)
          if (candidates !== undefined) {
            pendingByCall.delete(block.id)
            for (const candidate of candidates) {
              const record = validateBindingResult(message as AdmittedToolCall, candidate.result)
              if (record === undefined) continue
              if (!settled.has(record.key)) {
                settled.set(record.key, toBinding(record, candidate.resultId))
              }
            }
          }
        }
      }
    }
    cursor = block.parents[0]
  }

  const view = new Map<BindingKey, Binding>()
  for (const [key, binding] of settled) {
    if (binding !== null) view.set(key, binding)
  }
  return view
}
