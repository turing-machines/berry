import type { JsonValue } from "../core/json.ts"
import type { Fault } from "../core/fault.ts"
import { isFault } from "../core/fault.ts"
import type { BlockId } from "../core/codec.ts"
import type { Block } from "../core/block.ts"
import { Block as BlockClass, MESSAGE_TYPE } from "../core/block.ts"
import { fault } from "../core/fault.ts"
import type { HeadName, ToolName } from "../core/names.ts"
import { bindingKeyFrom, mintedHeadName } from "../core/names.ts"
import { decodeMessage } from "../core/message.ts"
import type { BindingView } from "../core/binding-view.ts"
import { classifyKey, inCanonicalKeyOrder } from "../core/binding-view.ts"
import type { HeadChange } from "../core/store-model.ts"
import type { RecordStore } from "../ports/record-store.ts"
import { Head } from "./head.ts"
import { machineBindPair } from "./systools.ts"
import type { StepOutcome } from "./step.ts"
import { BRANCH_OP, closeWithTerminals } from "./unfinished.ts"


export type CalleeDeps = Readonly<{
  records: RecordStore
  /** §16.2: parts re-enter only through a passed callback — the driver
   * steps the callee with the caller's own composer. */
  runStep: (head: HeadName) => Promise<StepOutcome>
  ownHead: HeadName
  call: Block
  tool: ToolName
  implementation: BlockId
  input: JsonValue
  callerBindings: BindingView
  /** §7.10: the Step signal propagates to user tools — an interrupted
   * caller stops stepping its callee instead of burning passes. */
  signal: AbortSignal
}>

export type UserToolOutcome =
  | Readonly<{ ok: true; parts: JsonValue; close: HeadChange }>
  | Readonly<{ ok: false; fault: Fault; close: HeadChange | undefined }>

/**
 * The Model callee (§14.11): a temporary Head branches at the call block; the
 * input lands as one user message with one JSON part. Internal pairs
 * bind the pinned implementation as `prefix/entry`, clear inherited
 * `prefix/*` and the invoked `tools/<name>`, and set `window/after` past
 * the setup — the implementation is the callee's complete standing
 * prompt, while non-Prefix state and other tools remain for intentional
 * nested calls. The first settled pass producing an `assistant` block
 * with no new calls completes the invocation; a quiescent pass without
 * one is a fault (§10.12). The callee closes atomically with the
 * caller's terminal result (§14.12).
 */
export const runUserTool = async (deps: CalleeDeps): Promise<UserToolOutcome> => {
  const name = mintedHeadName("call", deps.call.id) // §14.12/§6.6
  const setup = branchSetup(deps, name)
  await deps.records.commit({
    blocks: [...setup.blocks, setup.input],
    applyRefs: [],
    headChanges: [Head.create(name, setup.tip, [setup.input.id])],
  })

  for (;;) {
    // §7.10: an interrupted caller stops here — the caller's own commit
    // then loses its fence and recovery settles the batch (§7.9).
    if (deps.signal.aborted) {
      return { ok: false, fault: { code: "call_interrupted", detail: { tool: deps.tool } }, close: await closeChange(deps.records, name) }
    }
    let outcome: StepOutcome
    try {
      outcome = await deps.runStep(name)
    } catch (error) {
      // §6.7: a callee that closed itself mid-batch answers as its own
      // closure, never as a caller crash.
      if (isFault(error) && (error.fault.code === "head_closed" || error.fault.code === "head_unknown")) {
        return { ok: false, fault: { code: "callee_closed", detail: { tool: deps.tool } }, close: undefined }
      }
      throw error
    }
    if (outcome.kind === "fence-lost") continue
    if (outcome.kind === "fault") {
      // the callee's deterministic fault is the caller's answer — the
      // callee has no scheduler ladder of its own (§14.11)
      return { ok: false, fault: outcome.fault, close: await closeChange(deps.records, name) }
    }
    if (outcome.kind === "empty") {
      return { ok: false, fault: { code: "callee_quiescent", detail: { tool: deps.tool } }, close: await closeChange(deps.records, name) }
    }
    if (outcome.calls > 0) continue // its own results return; the callee keeps stepping
    const at = await deps.records.snapshot()
    const tip = at.block(outcome.tip)
    if (tip === undefined || tip.type !== MESSAGE_TYPE || decodeMessage(tip.payload).role !== "assistant") {
      return { ok: false, fault: { code: "callee_quiescent", detail: { tool: deps.tool } }, close: await closeChange(deps.records, name) }
    }
    return {
      ok: true,
      // §14.11: one pinned reference to the completing assistant block; the
      // exposure law (§4.7) makes the callee tip the result's second
      // parent — the only merge in the machine, with no second mechanism.
      parts: [{ kind: "block", block: outcome.tip }],
      close: await closeChange(deps.records, name),
    }
  }
}

/**
 * §14.12: no callee outlives its caller's terminal result. The whole
 * closure of the temporary Head derived from `callId` — terminals for
 * anything unfinished, the advance-close — or nothing when it never
 * committed or already closed. Dispatch uses it when the callee driver
 * throws, and to recompose the close after a foreign fence loss.
 */
export const closeStrandedCallee = async (
  records: RecordStore,
  callId: BlockId,
  cause: Fault,
): Promise<Readonly<{ blocks: readonly Block[]; changes: readonly HeadChange[] }>> => {
  const at = await records.snapshot()
  const state = at.head(mintedHeadName("call", callId))
  if (state === undefined || state.status !== "open") return { blocks: [], changes: [] }
  return closeWithTerminals((id) => at.block(id), (n) => at.head(n), state, cause)
}

const closeChange = async (records: RecordStore, name: HeadName): Promise<HeadChange> => {
  const state = await records.getHead(await records.snapshot(), name)
  if (state === undefined || state.status !== "open") {
    throw fault("head_unknown", { head: name })
  }
  // §14.11: a callee settles every call within its pass before the loop
  // returns, so nothing is unfinished here — the advance-close is whole.
  return new Head(state).advance(state.tip, 0, [], true)
}

const branchSetup = (deps: CalleeDeps, name: HeadName): Readonly<{ blocks: readonly Block[]; input: Block; tip: BlockId }> => {
  const blocks: Block[] = []
  let tip: BlockId = deps.call.id
  const bind = (input: JsonValue, targets: Readonly<{ [f: string]: BlockId }>, binding: JsonValue): void => {
    const pair = machineBindPair(tip, BRANCH_OP, input, targets, binding)
    blocks.push(pair.call, pair.result)
    tip = pair.tip
  }
  // §14.11: clear inherited prefix/* and the invoked tools/<name>.
  for (const inherited of inCanonicalKeyOrder(deps.callerBindings)) {
    if (classifyKey(inherited.key).kind !== "prefix") continue
    bind({ key: inherited.key, value: null }, {}, { key: inherited.key, value: null })
  }
  const invoked = bindingKeyFrom(`tools/${deps.tool}`)
  if (deps.callerBindings.has(invoked)) {
    bind({ key: invoked, value: null }, {}, { key: invoked, value: null })
  }
  bind(
    { key: "prefix/entry", address: { block: deps.implementation } },
    { address: deps.implementation },
    { key: "prefix/entry", address: { block: deps.implementation } },
  )
  const boundary = tip
  bind({ key: "window/after", address: { block: boundary } }, { address: boundary }, { key: "window/after", address: { block: boundary } })
  const input = BlockClass.create({
    type: MESSAGE_TYPE,
    payload: { role: "user", parts: [{ kind: "json", value: deps.input }] },
    provenance: { kind: "machine", data: { op: "call-input" } },
    parents: [],
  })
  return { blocks, input, tip }
}
