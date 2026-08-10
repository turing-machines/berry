import type { JsonValue } from "../core/json.ts"
import type { Fault } from "../core/fault.ts"
import { asFault, isFault } from "../core/fault.ts"
import type { BlockId } from "../core/codec.ts"
import type { Block } from "../core/block.ts"
import { Block as BlockClass, MESSAGE_TYPE, PROCESS_TYPE } from "../core/block.ts"
import { decodeMessage } from "../core/message.ts"
import type { ToolCall, ToolTargets } from "../core/message.ts"
import { decodeProcessRecord } from "../core/process.ts"
import { exposedBlockIds } from "../core/graph.ts"
import type { HeadName, ProcessId } from "../core/names.ts"
import { decodeProcessId, processIdFrom } from "../core/names.ts"
import type { HeadState } from "../core/head.ts"
import type { HeadChange } from "../core/store-model.ts"
import type { RecordSnapshot, RecordStore } from "../ports/record-store.ts"
import { Head } from "./head.ts"
import type { SystoolHandler } from "./systools.ts"
import { settledPayload } from "./systools.ts"
import type { ProcessManager } from "./process-manager.ts"
import { resumesAtRestart, terminalChain, unfinishedCalls } from "./unfinished.ts"

/**
 * Boot recovery (§14.15/§16.5/§11.13): before any pass, every open Head
 * settles its unfinished committed calls — derived from history, no
 * pending-call field — marks its reattachment-impossible sessions `lost`
 * and answers whether the tip owes a continuation. An internal systool
 * resumes through the very handler and result shape dispatch uses, so a
 * resumed call and a fresh one cannot differ; everything that may have
 * crossed a boundary terminalizes through the one terminal table. A lost
 * fence stops silently — a competing instance owns the truth (§16.2).
 */
export type RecoveryParts = Readonly<{
  records: RecordStore
  handlers: Readonly<{ [tool: string]: SystoolHandler }>
  manager?: ProcessManager
}>

const provenance = { kind: "machine", data: { op: "recovery" } }

const restartCause: Fault = {
  code: "machine_restarted",
  detail: { mend: "the machine restarted before this call settled; verify any external effect before repeating" },
}

export const recoverHead = async (parts: RecoveryParts, name: HeadName): Promise<Readonly<{ continuation: boolean }>> => {
  const signal = new AbortController().signal
  for (;;) {
    const at = await parts.records.snapshot()
    const state = await parts.records.getHead(at, name)
    if (state === undefined || state.status !== "open") return { continuation: false }
    const read = (id: BlockId) => at.block(id)
    const heads = (n: HeadName) => at.head(n)
    const unfinished = unfinishedCalls(read, state.tip)
    const first = unfinished[0]
    if (first === undefined) {
      await markLostSessions(parts, at, state)
      return { continuation: answersModelCall(read, state.tip) }
    }
    const message = decodeMessage(first.payload)
    if (message.role !== "tool_call") return { continuation: false }
    try {
      if (resumesAtRestart(message)) {
        const closed = await resume(parts, state, first, message as ToolCall & { targets: ToolTargets }, signal, unfinished.slice(1), at)
        if (closed) return { continuation: false }
      } else {
        const chain = terminalChain(read, heads, [first], state.tip, restartCause)
        await parts.records.commit({
          blocks: chain.blocks,
          applyRefs: [],
          headChanges: [new Head(state).advance(chain.tip, 0), ...chain.changes],
        })
      }
    } catch (error) {
      if (isFault(error) && error.fault.code === "head_fence_lost") return { continuation: false }
      throw error
    }
  }
}

/** §14.15c: the resume is dispatch's own systool settlement — same
 * handler, same payload shape, same applyRefs law, same §6.7 self-close
 * terminalization of the batch's later calls. */
const resume = async (
  parts: RecoveryParts,
  state: HeadState,
  call: Block,
  message: ToolCall & Readonly<{ targets: ToolTargets }>,
  signal: AbortSignal,
  remaining: readonly Block[],
  at: RecordSnapshot,
): Promise<boolean> => {
  const handler = parts.handlers[message.tool as string]
  let payload: JsonValue
  let extraBlocks: readonly Block[] = []
  let otherHeads: readonly HeadChange[] = []
  let closeSelf = false
  if (handler === undefined) {
    // §14.4: dispatch rechecks authority — so does its recovery replay.
    payload = { role: "tool_result", call: call.id, status: "fault", fault: { code: "tool_ungranted", detail: { tool: message.tool } } }
  } else {
    try {
      const outcome = await handler({
        call,
        message,
        ownHead: state.name,
        records: parts.records,
        signal,
        hasActiveProcess: (h) => parts.manager?.hasActiveFor(h) ?? false,
      })
      payload = settledPayload(call.id, outcome)
      if (!("indeterminate" in outcome)) {
        extraBlocks = outcome.extraBlocks ?? []
        otherHeads = outcome.headChanges ?? []
        closeSelf = outcome.closeSelf === true
      }
    } catch (error) {
      payload = { role: "tool_result", call: call.id, status: "fault", fault: asFault(error, "tool_failed") as unknown as JsonValue }
    }
  }
  const result = BlockClass.create({
    type: MESSAGE_TYPE,
    payload,
    provenance,
    parents: [state.tip, ...exposedBlockIds(MESSAGE_TYPE, payload)],
  })
  const settled = decodeMessage(result.payload)
  const applyRefs =
    settled.role === "tool_result" && settled.status === "ok" && settled.extension["ref"] !== undefined ? [result.id] : []
  let advanceTip: BlockId = result.id
  let terminalBlocks: readonly Block[] = []
  if (closeSelf) {
    const chain = terminalChain(
      (id) => at.block(id),
      (n) => at.head(n),
      remaining,
      result.id,
      { code: "head_closed", detail: { head: state.name } },
    )
    terminalBlocks = chain.blocks
    otherHeads = [...otherHeads, ...chain.changes]
    advanceTip = chain.tip
  }
  await parts.records.commit({
    blocks: [...extraBlocks, result, ...terminalBlocks],
    applyRefs,
    headChanges: [new Head(state).advance(advanceTip, 0, [], closeSelf), ...otherHeads],
  })
  return closeSelf
}

/**
 * §11.13: the sessions this Head's record shows launched — an ok result
 * carrying its ProcessId, or a delivered frame on the path or queue —
 * without a terminal `exit` or `lost` record. Bounded runs stay out:
 * their blocks are harmless unattached evidence and their call's
 * terminal result already settled the call, so only `user`-wrapped
 * landings and queue entries count as delivery.
 */
const markLostSessions = async (parts: RecoveryParts, at: RecordSnapshot, state: HeadState): Promise<void> => {
  if (parts.manager === undefined) return
  const seen = new Set<ProcessId>()
  const terminated = new Set<ProcessId>()
  const note = (block: Block | undefined): void => {
    if (block === undefined || block.type !== PROCESS_TYPE) return
    const record = decodeProcessRecord(block.payload)
    if (decodeProcessId(record.process).head !== state.name) return
    if (record.event === "exit" || record.event === "lost") terminated.add(record.process)
    else seen.add(record.process)
  }
  for (const queued of state.inputQueue) note(at.block(queued))
  let cursor: BlockId | undefined = state.tip
  while (cursor !== undefined) {
    const block = at.block(cursor)
    if (block === undefined) break
    if (block.type === MESSAGE_TYPE) {
      const message = decodeMessage(block.payload)
      if (message.role === "user") {
        for (const part of message.parts) if (part.kind === "block") note(at.block(part.block))
      } else if (message.role === "tool_result" && message.status === "ok") {
        const launched = message.extension["process"]
        if (typeof launched === "string") {
          try {
            const id = processIdFrom(launched)
            if (decodeProcessId(id).head === state.name) seen.add(id)
          } catch {
            // not a ProcessId — foreign content, never guessed
          }
        }
      }
    }
    cursor = block.parents[0]
  }
  for (const id of seen) {
    if (!terminated.has(id)) await parts.manager.markLost(id)
  }
}

/** §16.5: the Head owes a continuation when its tip answers an
 * Model-emitted call — machine-authored pairs schedule nothing (§13.3). */
const answersModelCall = (read: (id: BlockId) => Block | undefined, tip: BlockId): boolean => {
  const block = read(tip)
  if (block === undefined || block.type !== MESSAGE_TYPE) return false
  const message = decodeMessage(block.payload)
  if (message.role !== "tool_result") return false
  const call = read(message.call)
  return call !== undefined && call.provenance.kind === "model"
}
