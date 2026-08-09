import type { BlockId } from "../core/codec.ts"
import { type HeadName, headNameFrom, isSystoolName } from "../core/names.ts"
import { type Block, BLOB_TYPE, MESSAGE_TYPE } from "../core/block.ts"
import { decodeMessage, type AdmittedToolCall, type RejectedToolCall } from "../core/message.ts"
import { deriveRoute } from "../aci/program.ts"

export type GetBlock = (id: BlockId) => Promise<Block | undefined>

export type UnfinishedCall = Readonly<{
  id: BlockId
  call: AdmittedToolCall | RejectedToolCall
}>

/**
 * Derive committed `tool_call` blocks lacking terminal results on the
 * first-parent trajectory (§9). This state is derived from history; HeadState
 * needs no pending-call field. The walk stops once every seen result has met
 * its call and a settled content boundary is reached — unfinished calls can
 * only live in the newest region, because a Step never starts another LLM
 * pass over unsettled calls.
 */
export const unfinishedCalls = async (get: GetBlock, tip: BlockId): Promise<readonly UnfinishedCall[]> => {
  /** Results seen on the walk still waiting for their call block. */
  const pending = new Set<string>()
  const unfinished: UnfinishedCall[] = []
  let cursor: BlockId | undefined = tip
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
        if (message.role === "tool_result") {
          pending.add(message.call)
        } else if (message.role === "tool_call") {
          if (pending.has(block.id)) {
            pending.delete(block.id)
          } else {
            unfinished.push({ id: block.id, call: message })
          }
        } else if (pending.size === 0) {
          // A settled content block with no dangling results above it bounds
          // the region where unfinished calls can occur.
          break
        }
      }
    }
    cursor = block.parents[0]
  }
  // Oldest first, matching original call order.
  return unfinished.reverse()
}

/** Whether an unfinished call may have crossed the Computer boundary (§4):
 * such calls terminalize as `indeterminate`, the rest as `cancelled`. */
export const mayTouchComputer = async (get: GetBlock, unfinished: UnfinishedCall): Promise<boolean> => {
  const { call } = unfinished
  if (call.targets === null) return false
  if (call.tool === "sys_exec" || call.tool === "sys_stdin" || call.tool === "sys_stop") return true
  if (isSystoolName(call.tool)) return false
  const implementation = call.targets["implementation"]
  if (implementation === undefined) return false
  const block = await get(implementation)
  if (block === undefined) return true
  if (block.type === BLOB_TYPE) return true
  if (block.type !== MESSAGE_TYPE) return false
  try {
    const message = decodeMessage(block.payload)
    if (message.role === "system" || message.role === "user" || message.role === "assistant") {
      return deriveRoute(block.type, message).kind === "computer"
    }
  } catch {
    return true
  }
  return true
}

/** Deterministic derived Head names (§9, §10): recovery needs no stored
 * call-to-Head map. */
export const derivedRunHead = (call: BlockId): HeadName => headNameFrom(`run/${call.slice("sha256:".length)}`)

export const derivedToolHead = (call: BlockId): HeadName => headNameFrom(`tool/${call.slice("sha256:".length)}`)
