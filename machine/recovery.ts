import type { JsonValue } from "../core/json.ts"
import type { Fault } from "../core/fault.ts"
import { asFault, isFault, jsonOf } from "../core/fault.ts"
import { isJsonObject } from "../core/json.ts"
import type { BlockId } from "../core/codec.ts"
import { Block, machineProvenance, MESSAGE_TYPE, MODEL_KIND, PROCESS_TYPE } from "../core/block.ts"
import { PROCESS_FIELD, decodeMessage } from "../core/message.ts"
import type { ToolCall, ToolTargets } from "../core/message.ts"
import { decodeProcessRecord, decodeSpawnViewAsk } from "../core/process.ts"
import type { SpawnViewAsk } from "../core/process.ts"
import type { HeadName, ProcessId } from "../core/names.ts"
import { decodeProcessId, processIdFor, processIdFrom } from "../core/names.ts"
import type { HeadState } from "../core/head.ts"
import { HEAD_CLOSED } from "../core/head.ts"
import type { RecordSnapshot } from "../core/store-model.ts"
import { foldMap } from "../core/store.ts"
import { foldWindow, windowBoundaryOf } from "../core/window.ts"
import { unansweredSendersOf } from "./compile.ts"
import { HEAD_FENCE_LOST } from "../core/store-model.ts"
import type { RecordStore } from "../ports/record-store.ts"
import type { BlobStore } from "../ports/blob-store.ts"
import type { Log } from "../ports/log.ts"
import { SILENT } from "../ports/log.ts"
import { Head } from "./head.ts"
import { projectSpawnProgram } from "./projection.ts"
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
 * resume is restart's law (§14.15), never interrupt's. A lost own
 * fence stops silently — a competing instance owns the truth (§16.2); a
 * lost foreign fence re-reads and recomposes, because the target moving
 * is not this Head's conflict.
 */
export type RecoveryParts = Readonly<{
  records: RecordStore
  handlers: Readonly<{ [tool: string]: SystoolHandler }>
  manager?: ProcessManager
  /** §11.13: revival projects the program's bytes from the graph. */
  blobs?: BlobStore
  /** §18.3: a failed revival is diagnosable without changing the record. */
  log?: Log
}>

export type RecoveryMode = Readonly<{
  /** Flavors the terminal faults (§7.9): restart, interrupt or a severed
   * step — the caller states which event ended the call. */
  cause?: Fault
  /** §7.9: terminalize everything — internal systools resume only at
   * restart (§14.15), an interrupted call settles cancelled. */
  terminalize?: boolean
  /** §11.13: the lost-session scan walks the whole trajectory — boot
   * runs it once; the runtime loop never rescans. */
  scanLost?: boolean
}>

const provenance = machineProvenance("recovery")

const restartCause: Fault = {
  code: "machine_restarted",
  detail: { hint: "the machine restarted before this call settled; verify any external effect before repeating" },
}

/** §7.9: what severed a committed call flavors its terminal fault — the
 * status still comes from the one terminal table (§14.6). The interrupt
 * cause lives HERE because its code is also the record's own cancel
 * mark: the §16.5 continuation walk below reads it and owes nothing. */
export const INTERRUPT_CAUSE: Fault = {
  code: "call_interrupted",
  detail: { hint: "an interrupt severed this call before it settled; verify any external effect before repeating" },
}
export const SEVERED_CAUSE: Fault = {
  code: "call_unsettled",
  detail: { hint: "the settling step ended before this call settled; verify any external effect before repeating" },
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
      if (mode.scanLost === true) await reviveSessions(parts, at, state)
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

/** §14.15: the resume is dispatch's own systool settlement — the one
 * settlement composer renders the same payload shape, the same §6.7
 * self-close terminalization of the batch's later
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
        snapshot: () => parts.records.snapshot(),
        block: (id) => at.block(id), // a resumed call's batch is committed — the snapshot holds it
        map: () => foldMap((id) => at.block(id), state.tip),
        signal,
        hasActiveProcess: (h) => parts.manager?.hasActiveFor(h) ?? false,
        // §14.15/§7.5: a resumed sys_send decides its reply-role from
        // the same one derivation dispatch would have used — the
        // window as it stands at the resumed tip.
        owed: unansweredSendersOf(
          (id) => at.block(id),
          foldWindow((id) => at.block(id), state.tip, windowBoundaryOf(foldMap((id) => at.block(id), state.tip)), undefined).blocks,
          state.name as string,
        ),
      })
      const payload = settledPayload(call.id, message.tool, outcome)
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
      settled = inert({ role: "tool_result", call: call.id, status: "fault", fault: jsonOf(asFault(error, "tool_failed")) })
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
      settled: inert({ role: "tool_result", call: call.id, status: "fault", fault: jsonOf(error.fault) }),
      remaining,
      closeCause: { code: HEAD_CLOSED, detail: { head: state.name } },
    })
    await parts.records.commit(fallback.commit)
    return false
  }
  // §7.11 THE RECORD WAKES: the settlement commit above already woke
  // every foreign target it changed — nothing here remembers to.
  return settled.closeSelf
}

/**
 * §11.13: restart performs no reattachment — it performs REVIVAL. The
 * scan reads the sessions this Head's record shows launched — an ok
 * result carrying its ProcessId, a revival record deriving one, or a
 * delivered frame on the path or queue — and sorts their endings:
 * `exit` and `lost` are real endings; `suspended` is the machine's own
 * shutdown catching a live session; `revived` marks a session whose
 * successor already exists. A session with no terminal at all was cut
 * by a crash — it is marked `lost` first (uncertainty stated, §11.13)
 * and then revived like a suspended one: the record holds the program
 * pin and args, so the machine restores the user's serving state at
 * the point it stopped. Bounded runs stay out: their blocks are
 * harmless unattached evidence and their call's terminal result
 * already settled the call, so only `user`-wrapped deliveries and queue
 * entries count as delivery.
 */
const reviveSessions = async (parts: RecoveryParts, at: RecordSnapshot, state: HeadState): Promise<void> => {
  const manager = parts.manager
  if (manager === undefined) return
  // The FAMILY: sessions this head launched — the trajectory's own
  // acks carrying a ProcessId, closed over the graph's revival chain.
  // A plain bounded run never joins (its result carries no ProcessId),
  // but a DETACHED run's ok result does and joins like a spawn's: that
  // membership is what makes a crash state its `lost` below. Only the
  // sys_spawn lineage ever REVIVES — revive() requires the launching
  // call's program pin, which a detached tool call does not carry.
  const family = new Set<ProcessId>()
  let cursor: BlockId | undefined = state.tip
  while (cursor !== undefined) {
    const block = at.block(cursor)
    if (block === undefined) break
    if (block.type === MESSAGE_TYPE) {
      const message = decodeMessage(block.payload)
      if (message.role === "tool_result" && message.status === "ok") {
        const launched = message.extension[PROCESS_FIELD]
        if (typeof launched === "string") {
          try {
            const id = processIdFrom(launched)
            if (decodeProcessId(id).head === state.name) family.add(id)
          } catch {
            // not a ProcessId — foreign content, never guessed
          }
        }
      }
    }
    cursor = block.parents[0]
  }
  // §11.13: lifecycle is GRAPH evidence, not deliveries — the endings
  // and the revival chain are read from the store's process records.
  const terminated = new Set<ProcessId>()
  const suspended = new Set<ProcessId>()
  const succeeded = new Set<ProcessId>()
  const revivals: Array<Readonly<{ block: BlockId; process: ProcessId }>> = []
  for (const held of at.blockIds()) {
    const block = at.block(held)
    if (block === undefined || block.type !== PROCESS_TYPE) continue
    let record
    try {
      record = decodeProcessRecord(block.payload)
    } catch {
      continue
    }
    if (decodeProcessId(record.process).head !== state.name) continue
    if (record.event === "exit" || record.event === "lost") terminated.add(record.process)
    else if (record.event === "suspended") suspended.add(record.process)
    else if (record.event === "revived") {
      succeeded.add(record.process)
      revivals.push({ block: block.id, process: record.process })
    }
  }
  for (let grew = true; grew; ) {
    grew = false
    for (const revival of revivals) {
      if (!family.has(revival.process)) continue
      const successor = processIdFor(state.name, revival.block)
      if (!family.has(successor)) {
        family.add(successor)
        grew = true
      }
    }
  }
  for (const id of family) {
    if (terminated.has(id) || suspended.has(id) || succeeded.has(id)) continue
    if (manager.active(id) !== undefined) continue // alive under THIS machine — the §20 registry is the truth
    manager.mute(id) // §11.13: boot housekeeping — graph evidence, never a wake
    await manager.markLost(id) // a crash cut it — uncertainty stated first
    suspended.add(id) // then revived like a suspended one
  }
  for (const id of suspended) {
    if (!family.has(id) || succeeded.has(id)) continue
    manager.mute(id) // legacy queues may still hold this id's old frames — they read quiet
    await revive(parts, at, state, id)
  }
}

/**
 * §11.13: one revival — the program pin and args come from the launching
 * call (or the prior revival record: a chain stays self-sufficient), the
 * successor ProcessId derives from the revival block's own id (§11.1:
 * ids are minted, never reused), and the revival record lands ON THE
 * HEAD as input, so the owner wakes knowing its process continued under
 * a new name. A revival whose launch fails records the successor `lost`
 * — the user learns the service did NOT come back, never silence.
 */
const revive = async (parts: RecoveryParts, at: RecordSnapshot, state: HeadState, id: ProcessId): Promise<void> => {
  const manager = parts.manager
  if (manager === undefined || parts.blobs === undefined) return
  const anchor = at.block(decodeProcessId(id).call)
  if (anchor === undefined) return
  let program: BlockId | undefined
  let args: readonly string[] = []
  let view: SpawnViewAsk | undefined
  if (anchor.type === MESSAGE_TYPE) {
    const message = decodeMessage(anchor.payload)
    if (message.role !== "tool_call" || message.targets === null) return
    const pin = message.targets["block"]
    if (pin === undefined) {
      // A detached tool run's daemon revives never — reviving would
      // re-run a tool body outside its call (§14.15's line). Its `lost`
      // mark already stands (the family scan stated it); this line says
      // WHY nothing follows, so the non-comeback is never a mystery.
      ;(parts.log ?? SILENT).info("no revival for a detached tool run", { head: state.name, process: id })
      return
    }
    program = pin
    const input = message.input as Readonly<{ [key: string]: JsonValue }>
    if (Array.isArray(input["args"]) && (input["args"] as JsonValue[]).every((a) => typeof a === "string")) {
      args = input["args"] as readonly string[]
    }
    // §12.8: the view ask revives with the program — the machine
    // re-provisions the relay BEFORE relaunching, so the driver wakes
    // with fresh capabilities (the two-process era once raced a
    // revived gateway against a stale endpoint file).
    view = decodeSpawnViewAsk(input["view"])
  } else if (anchor.type === PROCESS_TYPE) {
    const record = decodeProcessRecord(anchor.payload)
    if (record.event !== "revived") return
    program = record.program
    args = record.args
    view = record.view
  } else return
  const revival = Block.create({
    type: PROCESS_TYPE,
    // §4.7: the program pin rides as a parent — the codec exposes it,
    // so a revival's closure carries its program locally (§11.13
    // self-sufficiency is a graph fact, never an ancestry accident).
    payload: { process: id, event: "revived", program, args: [...args], ...(view === undefined ? {} : { view }) },
    provenance: machineProvenance("revival"),
    parents: [anchor.id, program],
  })
  // §11.13: BOOT IS BOOT — the revival lands as GRAPH evidence before
  // the launch (the successor's ProcessId derives from this block),
  // never as the head's input: the feed stays the conversation's, the
  // graph holds the machine's housekeeping, and the next boot's scan
  // reads the chain from the store.
  await parts.records.commit({ blocks: [revival], headChanges: [] })
  const successor = processIdFor(state.name, revival.id)
  try {
    // Fresh sys_spawn accepts the canonical one-line shorthand; recovery
    // must project the same bytes or a healthy service becomes `lost`
    // solely because the machine restarted.
    const projected = await projectSpawnProgram(
      { block: (b) => at.block(b), blobBytes: (blob) => parts.blobs?.get(blob) ?? Promise.resolve(undefined) },
      program,
    )
    await manager.launch(state.name, revival.id, projected, args, { revived: true, ...(view === undefined ? {} : { view }) })
  } catch (error) {
    (parts.log ?? SILENT).warn("process revival failed", {
      head: state.name,
      process: successor,
      fault: asFault(error, "process_revival_failed"),
    })
    await manager.markLost(successor) // the service did NOT come back — stated, never silent
  }
}

/** §16.5: the Head owes a continuation when its tip answers a
 * Model-emitted call — machine-authored pairs schedule nothing (§13.3).
 * The walk passes machine-minted answers of the same settled batch (the
 * §17 Priors 5 overflow record lands last, above the real calls), so a
 * model call's answer beneath them still schedules; it stops at the
 * first block that is not a result, so a bare machine pair at the tip
 * stays scheduling nothing. An INTERRUPT terminal owes nothing (§7.7):
 * the cancel is the user's own answer, carried by the record itself —
 * so neither the next wake nor a restart can resurrect a cancelled
 * strand. */
const answersModelCall = (read: (id: BlockId) => Block | undefined, tip: BlockId): boolean => {
  let cursor: BlockId | undefined = tip
  while (cursor !== undefined) {
    const block = read(cursor)
    if (block === undefined || block.type !== MESSAGE_TYPE) return false
    const message = decodeMessage(block.payload)
    if (message.role !== "tool_result") return false
    if (message.status !== "ok" && message.fault.code === INTERRUPT_CAUSE.code) return false
    const call = read(message.call)
    if (call === undefined) return false
    if (call.provenance.kind === MODEL_KIND) return true
    cursor = block.parents[0]
  }
  return false
}
