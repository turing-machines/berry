import type { JsonValue } from "../core/json.ts"
import type { Fault } from "../core/fault.ts"
import { isFault } from "../core/fault.ts"
import type { BlockId } from "../core/codec.ts"
import type { Block } from "../core/block.ts"
import { Block as BlockClass, machineProvenance, MESSAGE_TYPE } from "../core/block.ts"
import { fault } from "../core/fault.ts"
import type { HeadName, ToolName } from "../core/names.ts"
import { HEAD_CLOSED, HEAD_UNKNOWN } from "../core/head.ts"
import { decodeMessage } from "../core/message.ts"
import type { StoreView } from "../core/store.ts"
import { classifyKey, inCanonicalKeyOrder, PREFIX_HEAD_KEY } from "../core/store.ts"
import type { HeadChange } from "../core/store-model.ts"
import type { RecordStore } from "../ports/record-store.ts"
import { Head } from "./head.ts"
import { branchTail, machineStorePair, mirrorToolKeys } from "./systools.ts"
import type { StepOutcome } from "./step.ts"
import { NO_CARRIER } from "../ports/model.ts"
import { sleepUnlessAborted } from "./sleep.ts"
import { BRANCH_OP, calleeNameFor, closeWithTerminals } from "./unfinished.ts"

/** §10.13's redo rung mirrored for the callee (§14.11): an unfinished
 * pass must not close a callee holding accumulated work — bounded,
 * because the caller's own pass is waiting on this one. Transport
 * lives below the port (THE CARRIER). */
const WIRE_RETRY_LIMIT = 3
const WIRE_RETRY_BASE_MS = 200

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
  /** §14.11/§8.4: the caller's standing state as it stands AT DISPATCH —
   * a thunk, because a barrier earlier in the same output may have bound
   * `prefix/*` since composition, and the clears must match the live
   * view. */
  callerStore: () => StoreView
  /** The Step's own view reader — the mirror clear (§13.3) decodes
   * inherited descriptors through it. */
  read: (id: BlockId) => Block | undefined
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
 * store the pinned implementation as `prefix/entry`, clear inherited
 * `prefix/*` and every mirror tool (§13.3), and set `window/after` past
 * the setup — the implementation is the callee's complete standing
 * prompt, while non-Prefix state and other tools remain for intentional
 * nested calls. The first settled pass producing an `assistant` block
 * with no new calls completes the invocation; a quiescent pass without
 * one is a fault (§10.12). The callee closes atomically with the
 * caller's terminal result (§14.12).
 */
export const runUserTool = async (deps: CalleeDeps): Promise<UserToolOutcome> => {
  const name = calleeNameFor(deps.call.id) // §14.12/§6.6
  const setup = branchSetup(deps)
  await deps.records.commit({
    blocks: [...setup.blocks, setup.input],
    headChanges: [Head.create(name, setup.tip, [setup.input.id])],
  })

  let wireStrikes = 0
  let wireDelayMs = WIRE_RETRY_BASE_MS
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
      if (isFault(error) && (error.fault.code === HEAD_CLOSED || error.fault.code === HEAD_UNKNOWN)) {
        return { ok: false, fault: { code: "callee_closed", detail: { tool: deps.tool } }, close: undefined }
      }
      // §10.13 mirrored: the REDO rung — the carrier owns transport,
      // so what arrives is its terminal no_carrier (a stream that
      // failed after its first event) or an unclassified crash; the
      // callee's pass re-runs bounded, because a caller's own pass is
      // waiting on it.
      const failure = isFault(error) ? error.fault : { code: "model_transport", detail: String(error) }
      if ((failure.code === NO_CARRIER || !isFault(error)) && wireStrikes < WIRE_RETRY_LIMIT) {
        wireStrikes += 1
        await sleepUnlessAborted(wireDelayMs, deps.signal)
        wireDelayMs *= 2
        continue
      }
      throw error
    }
    wireStrikes = 0
    wireDelayMs = WIRE_RETRY_BASE_MS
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
    // §10.12/§16.3: a settled call-free pass IS the completing assistant
    // block — Step refused the empty pass before anything landed, so the
    // outcome's tip needs no re-read; the record was written this frame.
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
  const state = at.head(calleeNameFor(callId))
  if (state === undefined || state.status !== "open") return { blocks: [], changes: [] }
  return closeWithTerminals((id) => at.block(id), (n) => at.head(n), state, cause)
}

const closeChange = async (records: RecordStore, name: HeadName): Promise<HeadChange> => {
  const state = (await records.snapshot()).head(name)
  if (state === undefined) throw fault(HEAD_UNKNOWN, { head: name })
  // §6.6: a CLOSED callee is not an unknown one — every door
  // distinguishes the two facts; a live door once reported closed as
  // unknown and the reader hunted a name that stood in plain sight.
  if (state.status !== "open") throw fault(HEAD_CLOSED, { head: name })
  // §14.11: a callee settles every call within its pass before the loop
  // returns, so nothing is unfinished here — the advance-close is whole.
  return new Head(state).advance(state.tip, 0, [], true)
}

const branchSetup = (deps: CalleeDeps): Readonly<{ blocks: readonly Block[]; input: Block; tip: BlockId }> => {
  const blocks: Block[] = []
  let tip: BlockId = deps.call.id
  const store = (input: JsonValue, targets: Readonly<{ [f: string]: BlockId }>, record: JsonValue): void => {
    const pair = machineStorePair(tip, BRANCH_OP, input, targets, record)
    blocks.push(pair.call, pair.result)
    tip = pair.tip
  }
  // §14.11: clear inherited prefix/* — from the live view at dispatch,
  // so a prefix stored by an earlier barrier of the same output clears
  // too — and every mirror tool (§13.3: a branch never inherits a tool
  // whose implementation is its own entry; the invoked name is the
  // special case, an alias twin clears with it).
  const callerStore = deps.callerStore()
  for (const inherited of inCanonicalKeyOrder(callerStore)) {
    if (classifyKey(inherited.key).kind !== "prefix") continue
    store({ key: inherited.key, value: null }, {}, { key: inherited.key, block: null })
  }
  for (const key of mirrorToolKeys(callerStore, deps.read, deps.implementation)) {
    store({ key, value: null }, {}, { key, block: null })
  }
  // §14.11 stated at the point of use — the callee's own completion law,
  // through the same note mechanism as the §13.3 spawn note: a live
  // callee holding every inherited tool answered its research assignment
  // with a prose plan, and the machine lawfully returned the plan as the
  // whole answer — the law that governed its termination was invisible
  // to the very head it governed. The note names NO spawner, so the
  // closure delivers nothing (§6.7): a callee returns by the merge,
  // never twice.
  const tail = branchTail(tip, deps.implementation, ({ store: storeNote, mint }) => {
    const note = BlockClass.create({
      type: MESSAGE_TYPE,
      payload: {
        role: "system",
        parts: [
          {
            kind: "json",
            value: {
              head: calleeNameFor(deps.call.id) as string,
              answering: "one tool call from the head that invoked this one",
              ending:
                "a pass WITH tool calls continues this head's work; the first message with NO calls is the COMPLETE answer — it settles the caller's call and closes this head. Do the assigned work through tool calls first: a plan alone returns as the whole answer",
            },
          },
        ],
      },
      provenance: machineProvenance(BRANCH_OP),
      parents: [],
    })
    mint(note)
    storeNote({ key: PREFIX_HEAD_KEY, value: note.id }, { block: note.id }, { key: PREFIX_HEAD_KEY, block: note.id })
  })
  blocks.push(...tail.blocks)
  const input = BlockClass.create({
    type: MESSAGE_TYPE,
    payload: { role: "user", parts: [{ kind: "json", value: deps.input }] },
    provenance: machineProvenance("call-input"),
    parents: [],
  })
  return { blocks, input, tip: tail.tip }
}
