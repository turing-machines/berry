import type { JsonValue } from "../core/json.ts"
import type { Fault } from "../core/fault.ts"
import { fault } from "../core/fault.ts"
import type { BlockId } from "../core/codec.ts"
import type { Block } from "../core/block.ts"
import { Block as BlockClass, machineProvenance, MESSAGE_TYPE } from "../core/block.ts"
import type { HeadName } from "../core/names.ts"
import { headNameFrom, mintedHeadName } from "../core/names.ts"
import { HEAD_CLOSED, HEAD_UNKNOWN } from "../core/head.ts"
import type { ToolCall, ToolTargets } from "../core/message.ts"
import type { StoreView } from "../core/store.ts"
import { classifyKey, PREFIX_ENTRY_KEY, PREFIX_HEAD_KEY, SYS_LOAD, SYS_STORE, WINDOW_AFTER_KEY } from "../core/store.ts"
import { natureOf } from "../mmi/result-render.ts"
import type { HeadChange } from "../core/store-model.ts"
import type { RecordStore } from "../ports/record-store.ts"
import { Head } from "./head.ts"
import { SYS_CLOSE, SYS_RUN, SYS_SEND } from "./systool-table.ts"
import { readStoreInput } from "./admission.ts"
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
  /** The Step's own view reader — pending blocks of this very batch
   * included, so an ack can state the nature of a target that has not
   * committed yet (§14.6). */
  block: (id: BlockId) => Block | undefined
  /** §11.4: a Step abort cancels only that Step's wait — a handler's pipe
   * wait listens here; drains and processes never do. */
  signal: AbortSignal
  /** §14.11: the store as it stands at dispatch — a value-only
   * `sys_load` answers the standing value; block pins never re-resolve
   * (§15.2). */
  store: () => StoreView
  /** §6.7: a Head owning an active persistent ProcessSession cannot
   * close — the ephemeral registry answers here (§20). */
  hasActiveProcess: (head: HeadName) => boolean
}>

export type HandlerOutcome =
  | Readonly<{
      field: string
      value: JsonValue
      /** §14.6: the ack states what the system will see — evidence
       * fields riding beside the success field, never inside the
       * canonical record: a target's nature is what let a live model
       * catch its own wrong wiring in one pass instead of six. */
      evidence?: Readonly<{ [key: string]: JsonValue }>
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
 * never settle in different shapes. Evidence rides beside the success
 * field; the field itself stays the contract's canonical record. */
export const settledPayload = (call: BlockId, outcome: HandlerOutcome): JsonValue =>
  "indeterminate" in outcome
    ? { role: "tool_result", call, status: "indeterminate", fault: outcome.indeterminate as unknown as JsonValue }
    : { role: "tool_result", call, status: "ok", [outcome.field]: outcome.value, ...(outcome.evidence ?? {}) }

export const requirePin = (targets: ToolTargets, field: string): BlockId => {
  const pin = targets[field]
  if (pin === undefined) throw fault("pin_missing", { field })
  return pin
}

/** One machine-authored sys_store call/result pair, admitted under the
 * same contracts as every later store (§13.4, §19.2 — no second
 * mechanism). Chains first-parent from `tip`; returns the new tip. */
export const machineStorePair = (
  tip: BlockId,
  op: string,
  input: JsonValue,
  targets: ToolTargets,
  store: JsonValue,
): Readonly<{ call: Block; result: Block; tip: BlockId }> => {
  const call = BlockClass.create({
    type: MESSAGE_TYPE,
    payload: { role: "tool_call", tool: SYS_STORE, input, targets },
    provenance: machineProvenance(op),
    parents: [tip, ...Object.values(targets)],
  })
  const result = BlockClass.create({
    type: MESSAGE_TYPE,
    payload: { role: "tool_result", call: call.id, status: "ok", store },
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
  note?: (store: (input: JsonValue, targets: ToolTargets, record: JsonValue) => void) => void,
): Readonly<{ blocks: readonly Block[]; tip: BlockId }> => {
  const blocks: Block[] = []
  let cursor = tip
  const store = (input: JsonValue, targets: ToolTargets, record: JsonValue): void => {
    const pair = machineStorePair(cursor, BRANCH_OP, input, targets, record)
    blocks.push(pair.call, pair.result)
    cursor = pair.tip
  }
  const entryRecord: JsonValue = { key: PREFIX_ENTRY_KEY, block: entry }
  store(entryRecord, { block: entry }, entryRecord)
  note?.(store)
  const boundary = cursor
  const boundaryRecord: JsonValue = { key: WINDOW_AFTER_KEY, block: boundary }
  store(boundaryRecord, { block: boundary }, boundaryRecord)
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
  branchTail(callId, entry, (store) => {
    const note: JsonValue = { key: PREFIX_HEAD_KEY, value: { head: name, spawner, reply: { tool: SYS_SEND, to: spawner } } }
    store(note, {}, note)
  })


export const SYSTOOL_HANDLERS: Readonly<{ [tool: string]: SystoolHandler }> = {
  /** §15.3: the exact content under the key — a pinned block as one
   * block part, the ID preserved and the payload never copied; a
   * value-only entry answers its standing value at dispatch (§14.11).
   * What is loaded becomes the focus (§15.2). */
  [SYS_LOAD]: async ({ message, store, block: read }) => {
    const pin = message.targets["block"]
    if (pin !== undefined) {
      const nature = natureOf(read, pin)
      return {
        field: "parts",
        value: [{ kind: "block", block: pin }],
        ...(nature === undefined ? {} : { evidence: { target: nature } }),
      }
    }
    const input = message.input as Readonly<{ [k: string]: JsonValue }>
    const key = typeof input["key"] === "string" ? input["key"] : ""
    const entry = [...store().values()].find((e) => (e.key as string) === key)
    if (entry === undefined || entry.value === undefined) {
      throw fault("key_unknown", { key, mend: "the key was cleared between admission and dispatch — store it again" })
    }
    return { field: "parts", value: [{ kind: "json", value: entry.value }] }
  },

  /** §8.3: the successful result stores the one canonical record — key,
   * canonical value, resolved block — and the fold reads exactly this.
   * §14.6: the ack states the stored target's nature — a live model
   * named the user's own message as its program and a bare ok let the
   * wrong wiring stand for six passes. */
  [SYS_STORE]: async ({ call, message, records, block }) => {
    if (typeof message.input !== "object" || message.input === null || Array.isArray(message.input)) {
      throw fault("tool_input_invalid", { expected: "a JSON object" })
    }
    const read = readStoreInput(message.input as { [k: string]: JsonValue })
    const record: { [k: string]: JsonValue } = { key: read.key }
    if (read.value !== undefined) record["value"] = read.value
    // §15.2/§8.3: the pin admission resolved — explicit, focus or key —
    // is the canonical stored block; there is no requested spelling to
    // keep, so projection can never read the entry as content-less.
    const pin = message.targets["block"]
    if (pin !== undefined) {
      // §9.4 at the write: an off-path boundary faults every later
      // projection BEFORE generation — a wedge no gesture can mend, so
      // the write refuses instead of the pass.
      if (classifyKey(read.key).kind === "window-after") {
        const at = await records.snapshot()
        let cursor = call.parents[0]
        while (cursor !== undefined && cursor !== pin) {
          cursor = at.block(cursor)?.parents[0]
        }
        if (cursor === undefined) {
          throw fault("window_after_off_path", {
            boundary: pin,
            expected: "a block on this head's own first-parent path (§9.4)",
            mend: "the boundary must stand on your own trajectory — write or load a block of your own, then store window/after; value: null clears the boundary",
          })
        }
      }
      record["block"] = pin
    }
    const nature = pin === undefined ? undefined : natureOf(block, pin)
    return { field: "store", value: record, ...(nature === undefined ? {} : { evidence: { target: nature } }) }
  },

  /** §13.3/§15.5: branch setup and result commit atomically; creation
   * alone schedules nothing — a Head steps only for a debt (§10.13).
   * §14.6: the ack states the entry's nature — what the new head will
   * actually stand on. */
  [SYS_RUN]: async ({ call, message, ownHead, block }) => {
    const entry = requirePin(message.targets, "block")
    const input = message.input as Readonly<{ [k: string]: JsonValue }>
    const name =
      typeof input["name"] === "string" ? headNameFrom(input["name"]) : mintedHeadName("run", call.id) // §6.6
    const setup = runSetup(call.id, entry, name, ownHead)
    // §15.5: a pinned block delivers as the first input; task TEXT mints
    // its own user message — the model states the assignment inline and
    // the machine lands it, no pre-materialized block required.
    const extra: Block[] = [...setup.blocks]
    let firstInput = message.targets["input"]
    const text = input["input"]
    if (firstInput === undefined && typeof text === "string" && text.length > 0) {
      const task = BlockClass.create({
        type: MESSAGE_TYPE,
        payload: { role: "user", parts: [{ kind: "text", text }] },
        provenance: machineProvenance(BRANCH_OP),
        parents: [],
      })
      extra.push(task)
      firstInput = task.id
    }
    const create = Head.create(name, setup.tip, firstInput === undefined ? [] : [firstInput])
    const nature = natureOf(block, entry)
    return {
      field: "head",
      value: name,
      ...(nature === undefined ? {} : { evidence: { entry: nature } }),
      extraBlocks: extra,
      headChanges: [create],
    }
  },

  /** §7.5: a successful send commits its source result and the target
   * enqueue atomically; an idle target becomes runnable. §14.6: the ack
   * states the nature of what was sent. */
  [SYS_SEND]: async ({ message, records, block: read }) => {
    const input = message.input as Readonly<{ [k: string]: JsonValue }>
    const to = headNameFrom(typeof input["to"] === "string" ? input["to"] : "")
    const block = requirePin(message.targets, "block")
    const target = await freshHead(records, to)
    const enqueue = new Head(target).enqueue([block])
    const nature = natureOf(read, block)
    return {
      field: "enqueued",
      value: { head: to, block },
      ...(nature === undefined ? {} : { evidence: { sent: nature } }),
      headChanges: [enqueue],
    }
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
