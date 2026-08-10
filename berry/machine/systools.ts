import type { JsonValue } from "../core/json.ts"
import type { Fault } from "../core/fault.ts"
import { fault } from "../core/fault.ts"
import type { BlockId } from "../core/codec.ts"
import type { Block } from "../core/block.ts"
import { Block as BlockClass, machineProvenance, MESSAGE_TYPE } from "../core/block.ts"
import type { HeadName } from "../core/names.ts"
import { headNameFrom, mintedHeadName, refNameFrom } from "../core/names.ts"
import { HEAD_CLOSED, HEAD_UNKNOWN } from "../core/head.ts"
import type { ToolCall, ToolTargets } from "../core/message.ts"
import { classifyKey, PREFIX_ENTRY_KEY, PREFIX_HEAD_KEY, WINDOW_AFTER_KEY } from "../core/binding-view.ts"
import { SYS_BIND, SYS_REF } from "../core/contracts.ts"
import type { HeadChange } from "../core/store-model.ts"
import type { RecordStore } from "../ports/record-store.ts"
import { Head } from "./head.ts"
import { SYS_CLOSE, SYS_READ, SYS_RUN, SYS_SEND } from "./systool-table.ts"
import { readAddressInput, readBindingInput } from "./admission.ts"
import { BRANCH_OP, closeWithTerminals } from "./unfinished.ts"

/**
 * Systool handlers (§15): each turns one admitted call into the exact
 * success field its contract names, plus the store changes that commit
 * atomically with the result (§14.15: internal store changes commit with
 * their exact result, so neither repeats alone). Handlers consume the
 * pins and never re-resolve (§15.2).
 */
export type HandlerContext = Readonly<{
  call: Block
  message: ToolCall & Readonly<{ targets: ToolTargets }>
  ownHead: HeadName
  records: RecordStore
  /** §11.4: a Step abort cancels only that Step's wait — a handler's pipe
   * wait listens here; drains and processes never do. */
  signal: AbortSignal
  /** §6.7: a Head owning an active persistent ProcessSession cannot
   * close — the ephemeral registry answers here (§20). */
  hasActiveProcess: (head: HeadName) => boolean
}>

export type HandlerOutcome =
  | Readonly<{
      field: string
      value: JsonValue
      extraBlocks?: readonly Block[]
      headChanges?: readonly HeadChange[]
      /** A sys_close of the executing Head commits its own success there (§6.7). */
      closeSelf?: boolean
    }>
  /** §15.6/§15.8: an effect that may have happened settles indeterminate —
   * a structured fault, no state postcondition (§14.9). */
  | Readonly<{ indeterminate: Fault }>

export type SystoolHandler = (ctx: HandlerContext) => Promise<HandlerOutcome>

/** The one rendering of a HandlerOutcome as a result payload (§14.9) —
 * dispatch and recovery share it, so a resumed call and a fresh one can
 * never settle in different shapes. */
export const settledPayload = (call: BlockId, outcome: HandlerOutcome): JsonValue =>
  "indeterminate" in outcome
    ? { role: "tool_result", call, status: "indeterminate", fault: outcome.indeterminate as unknown as JsonValue }
    : { role: "tool_result", call, status: "ok", [outcome.field]: outcome.value }

export const requirePin = (targets: ToolTargets, field: string): BlockId => {
  const pin = targets[field]
  if (pin === undefined) throw fault("pin_missing", { field })
  return pin
}

/** One machine-authored sys_bind call/result pair, admitted under the
 * same contracts as every later bind (§13.4, §19.2 — no second
 * mechanism). Chains first-parent from `tip`; returns the new tip. */
export const machineBindPair = (
  tip: BlockId,
  op: string,
  input: JsonValue,
  targets: ToolTargets,
  binding: JsonValue,
): Readonly<{ call: Block; result: Block; tip: BlockId }> => {
  const call = BlockClass.create({
    type: MESSAGE_TYPE,
    payload: { role: "tool_call", tool: SYS_BIND, input, targets },
    provenance: machineProvenance(op),
    parents: [tip, ...Object.values(targets)],
  })
  const result = BlockClass.create({
    type: MESSAGE_TYPE,
    payload: { role: "tool_result", call: call.id, status: "ok", binding },
    provenance: machineProvenance(op),
    parents: [call.id, ...Object.values(targets)],
  })
  return { call, result, tip: result.id }
}

/**
 * §13.3/§14.11: the one entry+boundary tail every branch setup ends
 * with — machine-authored pairs land the pinned entry as `prefix/entry`,
 * let the caller add its own note pairs, then set `window/after` past
 * everything so the setup never enters Window. Per-law differences (the
 * callee's prefix clears, the spawn note) stay at the call sites.
 */
export const branchTail = (
  tip: BlockId,
  entry: BlockId,
  note?: (bind: (input: JsonValue, targets: ToolTargets, binding: JsonValue) => void) => void,
): Readonly<{ blocks: readonly Block[]; tip: BlockId }> => {
  const blocks: Block[] = []
  let cursor = tip
  const bind = (input: JsonValue, targets: ToolTargets, binding: JsonValue): void => {
    const pair = machineBindPair(cursor, BRANCH_OP, input, targets, binding)
    blocks.push(pair.call, pair.result)
    cursor = pair.tip
  }
  const entryRecord: JsonValue = { key: PREFIX_ENTRY_KEY, address: { block: entry } }
  bind(entryRecord, { address: entry }, entryRecord)
  note?.(bind)
  const boundary = cursor
  const boundaryRecord: JsonValue = { key: WINDOW_AFTER_KEY, address: { block: boundary } }
  bind(boundaryRecord, { address: boundary }, boundaryRecord)
  return { blocks, tip: cursor }
}

const freshHead = async (records: RecordStore, name: HeadName) => {
  const state = (await records.snapshot()).head(name)
  if (state === undefined) throw fault(HEAD_UNKNOWN, { head: name })
  return state
}

/** §13.3: sys_run branch setup — the shared tail plus the spawn note
 * stating both names at the point of use. */
const runSetup = (
  callId: BlockId,
  entry: BlockId,
  name: HeadName,
  spawner: HeadName,
): Readonly<{ blocks: readonly Block[]; tip: BlockId }> =>
  branchTail(callId, entry, (bind) => {
    const note: JsonValue = { key: PREFIX_HEAD_KEY, value: { head: name, spawner, reply: { tool: SYS_SEND, to: spawner } } }
    bind(note, {}, note)
  })


export const SYSTOOL_HANDLERS: Readonly<{ [tool: string]: SystoolHandler }> = {
  /** §15.3: exactly one pinned block part — the ID preserved, the payload
   * never copied. */
  [SYS_READ]: async ({ message }) => ({
    field: "parts",
    value: [{ kind: "block", block: requirePin(message.targets, "address") }],
  }),

  /** §8.4: the exact ref field, applied through applyRefs in the same
   * commit — the Step adds this result's own id there. */
  [SYS_REF]: async ({ message }) => {
    const name = refNameFrom(typeof message.input === "object" && message.input !== null && !Array.isArray(message.input) && typeof (message.input as { [k: string]: JsonValue })["name"] === "string" ? ((message.input as { [k: string]: JsonValue })["name"] as string) : "")
    const pin = message.targets["address"]
    return { field: "ref", value: { name, block: pin ?? null } }
  },

  /** §9.3-4: the successful result stores the one canonical binding; the
   * record keeps the requested address, the pin stays in targets. */
  [SYS_BIND]: async ({ call, message, records }) => {
    if (typeof message.input !== "object" || message.input === null || Array.isArray(message.input)) {
      throw fault("tool_input_invalid", { expected: "a JSON object" })
    }
    const read = readBindingInput(message.input as { [k: string]: JsonValue })
    const binding: { [k: string]: JsonValue } = { key: read.key }
    if (read.value !== undefined) binding["value"] = read.value
    if (read.address !== undefined) {
      const requested = readAddressInput(read.address, "$.address")
      // §9.8 at the write: an off-path boundary faults every later
      // projection BEFORE generation — a wedge no gesture can mend, so
      // the write refuses instead of the pass. The pin carries
      // admission's resolution; a later re-ref moving a named boundary
      // stays projection's fault.
      if (classifyKey(read.key).kind === "window-after") {
        const boundary = requirePin(message.targets, "address")
        const at = await records.snapshot()
        let cursor = call.parents[0]
        while (cursor !== undefined && cursor !== boundary) {
          cursor = at.block(cursor)?.parents[0]
        }
        if (cursor === undefined) {
          throw fault("window_after_off_path", {
            boundary,
            expected: "a block on this head's own first-parent path (§9.8)",
            mend: "address a block from your own trajectory — an imported or foreign block can never bound your window; value: null clears the boundary",
          })
        }
      }
      binding["address"] = requested as unknown as JsonValue
    }
    return { field: "binding", value: binding }
  },

  /** §13.3/§15.5: branch setup and result commit atomically; creation
   * alone schedules nothing — a Head steps only for a debt (§10.13). */
  [SYS_RUN]: async ({ call, message, ownHead }) => {
    const entry = requirePin(message.targets, "address")
    const input = message.input as Readonly<{ [k: string]: JsonValue }>
    const name =
      typeof input["name"] === "string" ? headNameFrom(input["name"]) : mintedHeadName("run", call.id) // §6.6
    const setup = runSetup(call.id, entry, name, ownHead)
    const firstInput = message.targets["input"]
    const create = Head.create(name, setup.tip, firstInput === undefined ? [] : [firstInput])
    return { field: "head", value: name, extraBlocks: setup.blocks, headChanges: [create] }
  },

  /** §7.5: a successful send commits its source result and the target
   * enqueue atomically; an idle target becomes runnable. */
  [SYS_SEND]: async ({ message, records }) => {
    const input = message.input as Readonly<{ [k: string]: JsonValue }>
    const to = headNameFrom(typeof input["to"] === "string" ? input["to"] : "")
    const block = requirePin(message.targets, "address")
    const target = await freshHead(records, to)
    const enqueue = new Head(target).enqueue([block])
    return { field: "enqueued", value: { head: to, block }, headChanges: [enqueue] }
  },

  /** §6.7: close is one commit — the target's unfinished committed calls
   * terminalize there; a Head owning an active persistent ProcessSession
   * cannot close; a self-close commits its own success there while the
   * Step terminalizes only the others. */
  [SYS_CLOSE]: async ({ message, ownHead, records, hasActiveProcess }) => {
    const input = message.input as Readonly<{ [k: string]: JsonValue }>
    const head = headNameFrom(typeof input["head"] === "string" ? input["head"] : "")
    if (hasActiveProcess(head)) {
      throw fault("head_has_active_process", { head, mend: "stop the process first (sys_stop), then close" })
    }
    if (head === ownHead) {
      return { field: "closed", value: head, closeSelf: true }
    }
    const target = await freshHead(records, head)
    const at = await records.snapshot()
    const closure = closeWithTerminals(
      (id) => at.block(id),
      (name) => at.head(name),
      target,
      { code: HEAD_CLOSED, detail: { head } },
    )
    return { field: "closed", value: head, extraBlocks: closure.blocks, headChanges: closure.changes }
  },
}
