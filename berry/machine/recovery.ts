import type { JsonValue } from "../core/json.ts"
import type { Fault } from "../core/fault.ts"
import { asFault, isFault } from "../core/fault.ts"
import { isJsonObject } from "../core/json.ts"
import type { BlockId } from "../core/codec.ts"
import type { Block } from "../core/block.ts"
import { machineProvenance, MESSAGE_TYPE, MODEL_KIND, PROCESS_TYPE } from "../core/block.ts"
import { decodeMessage } from "../core/message.ts"
import type { ToolCall, ToolTargets } from "../core/message.ts"
import { decodeProcessRecord } from "../core/process.ts"
import type { HeadName, ProcessId } from "../core/names.ts"
import { decodeProcessId, processIdFrom } from "../core/names.ts"
import type { HeadState } from "../core/head.ts"
import { HEAD_CLOSED } from "../core/head.ts"
import type { RecordSnapshot } from "../core/store-model.ts"
import { foldStoreView } from "../core/store.ts"
import { HEAD_FENCE_LOST } from "../core/store-model.ts"
import type { RecordStore } from "../ports/record-store.ts"
import { Head } from "./head.ts"
import { FOREIGN_FENCE_RETRY_LIMIT } from "./fence.ts"
import type { SystoolHandler } from "./systools.ts"
import { settledPayload } from "./systools.ts"
import type { SettledCall } from "./settlement.ts"
import { composeCallSettlement } from "./settlement.ts"
import type { ProcessManager } from "./process-manager.ts"
import { resumesAtRestart, terminalChain, unfinishedCalls } from "./unfinished.ts"

/**
 * Unfinished-call recovery (§14.15/§16.5/§11.13): before any pass, an
 * open Head settles its unfinished committed calls — derived from
 * history, no pending-call field — and answers whether the tip owes a
 * continuation. Boot runs it once per Head with the lost-session scan;
 * the runtime scheduler runs it on every loop entry (§7.9), so no
 * committed call ever strands behind newer blocks until a restart. An
 * internal systool resumes through the very handler and result shape
 * dispatch uses, so a resumed call and a fresh one cannot differ; an
 * interrupted Head terminalizes everything by the §7.9 table instead —
 * resume is restart's law (§14.15c), never interrupt's. A lost own
 * fence stops silently — a competing instance owns the truth (§16.2); a
 * lost foreign fence re-reads and recomposes, because the target moving
 * is not this Head's conflict.
 */
export type RecoveryParts = Readonly<{
  records: RecordStore
  handlers: Readonly<{ [tool: string]: SystoolHandler }>
  manager?: ProcessManager
  /** §7.5: a resumed delivery makes its foreign targets runnable. */
  wake?: (head: HeadName) => void
}>

export type RecoveryMode = Readonly<{
  /** Flavors the terminal faults (§7.9): restart, interrupt or a severed
   * step — the caller states which event ended the call. */
  cause?: Fault
  /** §7.9: terminalize everything — internal systools resume only at
   * restart (§14.15c), an interrupted call settles cancelled. */
  terminalize?: boolean
  /** §11.13: the lost-session scan walks the whole trajectory — boot
   * runs it once; the runtime loop never rescans. */
  scanLost?: boolean
}>

const provenance = machineProvenance("recovery")

const restartCause: Fault = {
  code: "machine_restarted",
  detail: { mend: "the machine restarted before this call settled; verify any external effect before repeating" },
}

export const recoverHead = async (
  parts: RecoveryParts,
  name: HeadName,
  mode: RecoveryMode = {},
): Promise<Readonly<{ continuation: boolean }>> => {
  const signal = new AbortController().signal
  const cause = mode.cause ?? restartCause
  let foreignRetries = 0
  for (;;) {
    const at = await parts.records.snapshot()
    const state = at.head(name)
    if (state === undefined || state.status !== "open") return { continuation: false }
    const read = (id: BlockId) => at.block(id)
    const heads = (n: HeadName) => at.head(n)
    const unfinished = unfinishedCalls(read, state.tip)
    const first = unfinished[0]
    if (first === undefined) {
      if (mode.scanLost === true) await markLostSessions(parts, at, state)
      return { continuation: answersModelCall(read, state.tip) }
    }
    const message = decodeMessage(first.payload)
    if (message.role !== "tool_call") return { continuation: false }
    try {
      if (mode.terminalize !== true && resumesAtRestart(message)) {
        const closed = await resume(parts, state, first, message as ToolCall & { targets: ToolTargets }, signal, unfinished.slice(1), at)
        if (closed) return { continuation: false }
      } else {
        const chain = terminalChain(read, heads, mode.terminalize === true ? unfinished : [first], state.tip, cause)
        await parts.records.commit({
          blocks: chain.blocks,
          headChanges: [new Head(state).advance(chain.tip, 0), ...chain.changes],
        })
      }
    } catch (error) {
      if (isFault(error) && error.fault.code === HEAD_FENCE_LOST) {
        const lost = isJsonObject(error.fault.detail) ? error.fault.detail["head"] : undefined
        if (lost === undefined || lost === (name as string) || foreignRetries >= FOREIGN_FENCE_RETRY_LIMIT) return { continuation: false }
        foreignRetries += 1
        continue // §7.5: the foreign target moved; re-read and recompose
      }
      throw error
    }
  }
}

/** §14.15c: the resume is dispatch's own systool settlement — the one
 * settlement composer renders the same payload shape, the same applyRefs
 * law, the same §6.7 self-close terminalization of the batch's later
 * calls and the same self-arrival fold, so a resumed call and a fresh
 * one can never differ. */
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
  let settled: SettledCall
  const inert = (payload: JsonValue): SettledCall => ({ payload, extraBlocks: [], otherHeads: [], closeSelf: false })
  if (handler === undefined) {
    // §14.4: dispatch rechecks authority — so does its recovery replay.
    settled = inert({ role: "tool_result", call: call.id, status: "fault", fault: { code: "tool_ungranted", detail: { tool: message.tool } } })
  } else {
    try {
      const outcome = await handler({
        call,
        message,
        ownHead: state.name,
        records: parts.records,
        block: (id) => at.block(id), // a resumed call's batch is committed — the snapshot holds it
        store: () => foldStoreView((id) => at.block(id), state.tip),
        signal,
        hasActiveProcess: (h) => parts.manager?.hasActiveFor(h) ?? false,
      })
      const payload = settledPayload(call.id, outcome)
      settled =
        "indeterminate" in outcome
          ? inert(payload)
          : {
              payload,
              extraBlocks: outcome.extraBlocks ?? [],
              otherHeads: outcome.headChanges ?? [],
              closeSelf: outcome.closeSelf === true,
            }
    } catch (error) {
      settled = inert({ role: "tool_result", call: call.id, status: "fault", fault: asFault(error, "tool_failed") as unknown as JsonValue })
    }
  }
  const settlement = composeCallSettlement({
    read: (id) => at.block(id),
    heads: (n) => at.head(n),
    state,
    fromTip: state.tip,
    provenance,
    settled,
    remaining,
    closeCause: { code: HEAD_CLOSED, detail: { head: state.name } },
  })
  try {
    await parts.records.commit(settlement.commit)
  } catch (error) {
    // §14.15: a settlement the store refuses whole recomposes as the
    // call's own terminal fault — every side change drops, so the
    // operation cannot half-apply and a name race's loser settles
    // `head_name_reused` instead of rethrowing forever and bricking
    // boot. A fence loss stays the outer loop's; a store refusing even
    // the inert settlement is truly broken.
    if (!isFault(error) || error.fault.code === HEAD_FENCE_LOST) throw error
    const fallback = composeCallSettlement({
      read: (id) => at.block(id),
      heads: (n) => at.head(n),
      state,
      fromTip: state.tip,
      provenance,
      settled: inert({ role: "tool_result", call: call.id, status: "fault", fault: error.fault as unknown as JsonValue }),
      remaining,
      closeCause: { code: HEAD_CLOSED, detail: { head: state.name } },
    })
    await parts.records.commit(fallback.commit)
    return false
  }
  for (const change of settlement.commit.headChanges) {
    if (change.name !== state.name && change.status === "open") parts.wake?.(change.name) // §7.5
  }
  return settled.closeSelf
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

/** §16.5: the Head owes a continuation when its tip answers a
 * Model-emitted call — machine-authored pairs schedule nothing (§13.3).
 * The walk passes machine-minted answers of the same settled batch (the
 * §17 Priors 5 overflow record lands last, above the real calls), so a
 * model call's answer beneath them still schedules; it stops at the
 * first block that is not a result, so a bare machine pair at the tip
 * stays scheduling nothing. */
const answersModelCall = (read: (id: BlockId) => Block | undefined, tip: BlockId): boolean => {
  let cursor: BlockId | undefined = tip
  while (cursor !== undefined) {
    const block = read(cursor)
    if (block === undefined || block.type !== MESSAGE_TYPE) return false
    const message = decodeMessage(block.payload)
    if (message.role !== "tool_result") return false
    const call = read(message.call)
    if (call === undefined) return false
    if (call.provenance.kind === MODEL_KIND) return true
    cursor = block.parents[0]
  }
  return false
}
