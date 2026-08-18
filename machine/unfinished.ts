import type { JsonValue } from "../core/json.ts"
import { isJsonObject } from "../core/json.ts"
import type { Fault } from "../core/fault.ts"
import { asFault, fault, jsonOf } from "../core/fault.ts"
import type { BlockId } from "../core/codec.ts"
import type { Block } from "../core/block.ts"
import { BLOB_TYPE, Block as BlockClass, MACHINE_KIND, machineProvenance, MESSAGE_TYPE, sendProvenance } from "../core/block.ts"
import { ENQUEUED_FIELD, decodeMessage } from "../core/message.ts"
import type { HeadName } from "../core/names.ts"
import type { HeadState } from "../core/head.ts"
import type { HeadChange } from "../core/store-model.ts"
import { headNameFrom, mintedHeadName } from "../core/names.ts"
import type { MapView } from "../core/store.ts"
import { BRANCH_OP, foldMapEntry, foldMap, HEAD_NOTE_KEY, readStoredJson } from "../core/store.ts"
import { Head } from "./head.ts"
import { routeOfMessage } from "./projection.ts"
import { BOUNDARY_TOOLS, SYS_SEND } from "./systool-table.ts"
import type { BlockReader } from "../core/store.ts"

/**
 * Unfinished-call settlement — the one reader of "which committed calls
 * lack their terminal result" and the one composer that terminates a
 * Head's trajectory (§6.7 close, §14.15 recovery). Derived from history
 * alone: no pending-call field exists anywhere.
 *
 * The rival died here: resuming a Model callee at boot was rejected —
 * boot must not run Model passes, so an unfinished Model-callee call
 * terminalizes `cancelled` and its callee closes with it (§14.12); the
 * caller's continuation pass reads the cancellation and re-decides.
 */

type HeadReader = (name: HeadName) => HeadState | undefined

const provenance = machineProvenance("terminalize")

// The branch op's one home is core/store.ts (BRANCH_OP) — the fold's
// birth base and this reader consume the same stamp.

/** §7.3: the op every delivery wrap wears — the Step's compose mints it,
 * the §6.7 last-word walk reads it; one home, so the writer and the
 * reader cannot drift. */
export const DELIVERY_OP = "delivery"

/** §14.12/§6.6: the one constructor of a callee's temporary HeadName —
 * every pairing of a call to its callee line derives here, never from a
 * re-typed op literal. */
export const calleeNameFor = (call: BlockId): HeadName => mintedHeadName("call", call)

/** §13.3: what a standing `head` note says about this head's
 * birth and lifecycle — the ONE decoder the §6.7 closure delivery, the
 * one-shot ending and the §10.9 RUNS region consult. A note without
 * a caller (a callee's law note, a mangled import) answers nothing:
 * the callee completes through its driver, and a peer holds no note at
 * all. */
export type HeadNote = Readonly<{ caller: HeadName; wait: boolean }>

/** The same decoder from a bare entry block — admission resolves the
 * standing `head` key through its own view door and hands the
 * block here, so the note has ONE reader whatever the seat. */
export const headNoteFrom = (read: BlockReader, entryBlock: BlockId | undefined): HeadNote | undefined => {
  if (entryBlock === undefined) return undefined
  const block = read(entryBlock)
  const note = block === undefined ? undefined : readStoredJson(block)
  if (!isJsonObject(note) || typeof note["caller"] !== "string") return undefined
  try {
    return { caller: headNameFrom(note["caller"]), wait: note["wait"] === true }
  } catch {
    return undefined // a mangled note is inert, never a crash out of an ending
  }
}

export const headNoteOf = (read: BlockReader, store: MapView): HeadNote | undefined =>
  headNoteFrom(read, store.get(HEAD_NOTE_KEY)?.block)

/** §7.5 THE ROLE IS AN ADDRESS: "caller" names a run head's own
 * caller wherever a head name is expected — the standing `head`
 * note resolves it; a head without a note keeps the literal. The word
 * is the machine's own vocabulary (the note says `caller`, the
 * projection says RUNS), and a live line addressed its delegation
 * exactly so — `to: "caller"` — and was refused `head_unknown` with
 * nothing taught: the caller heard an apology for a "failure" that was
 * this reader rejecting the system's own projection as an address. */
const CALLER_ADDRESS = "caller"

export const callerAddressed = (to: string, note: HeadNote | undefined): string =>
  to === CALLER_ADDRESS && note !== undefined ? (note.caller as string) : to

/** The same note read from a tip by the bounded single-key fold: the
 * §10.9 RUNS region asks it of every open head on every
 * composition, so the walk must stop at the deciding record instead of
 * folding whole foreign stores. */
export const headNoteAt = (read: BlockReader, tip: BlockId): HeadNote | undefined =>
  headNoteFrom(read, foldMapEntry(read, tip, HEAD_NOTE_KEY)?.block)

const atBranchBase = (block: Block): boolean =>
  block.provenance.kind === MACHINE_KIND && isJsonObject(block.provenance.data) && block.provenance.data["op"] === BRANCH_OP

/** §14.15: an internal systool resumes at restart — its store changes
 * commit only with its result, so re-execution repeats nothing.
 * Everything else ends through the terminal table below. */
export const resumesAtRestart = (message: Extract<ReturnType<typeof decodeMessage>, { role: "tool_call" }>): boolean =>
  message.targets !== null && message.targets["implementation"] === undefined && !BOUNDARY_TOOLS.has(message.tool)

/**
 * The unfinished committed calls of one Head, emission order (§14.15):
 * a settlement batch stands contiguous on the first-parent path — results,
 * then calls, then the pass output (§16.1) — so the walk from the tip
 * collects calls not named by a later result and ends at the first block
 * that is neither. At most one terminal result can ever exist per call
 * (§5.7), so "unfinished" is exact, not heuristic.
 */
export const unfinishedCalls = (read: BlockReader, tip: BlockId): readonly Block[] => {
  const settled = new Set<string>()
  const calls: Block[] = []
  let cursor: BlockId | undefined = tip
  while (cursor !== undefined) {
    const block = read(cursor)
    if (block === undefined || block.type !== MESSAGE_TYPE) break
    if (atBranchBase(block)) break // the branch-point call below belongs to the spawning Head
    const message = decodeMessage(block.payload)
    if (message.role === "tool_result") settled.add(message.call)
    else if (message.role === "tool_call") {
      if (!settled.has(block.id)) calls.unshift(block)
    } else break
    cursor = block.parents[0]
  }
  return calls
}

export type Terminal = Readonly<{
  payload: JsonValue
  /** Nested blocks and changes of callee closures (§14.12/§6.7). */
  blocks: readonly Block[]
  changes: readonly HeadChange[]
}>

/**
 * The one terminal table (§14.6/§11.13/§14.12): an inert call settles
 * with its exact recorded admission fault; a boundary-crossing systool
 * and a Computer-routed user call settle `indeterminate` — an uncertain
 * effect is never replayed; everything else settles `cancelled`, and an
 * Model-callee's temporary Head closes in the same commit, recursively
 * terminating its own trajectory. `cause` flavors the fault — the caller
 * states whether settlement came by closure or by restart.
 */
export const terminalFor = (read: BlockReader, heads: HeadReader, call: Block, cause: Fault): Terminal => {
  const message = decodeMessage(call.payload)
  // Total reader: every producer walks role before handing a block here
  // (§5.7), so a non-call is a machine defect — refused in the machine's
  // one fault spelling, never a bare Error no ladder can read.
  if (message.role !== "tool_call") throw fault("terminal_not_a_call", { block: call.id })
  const settle = (status: "fault" | "cancelled" | "indeterminate", failure: Fault): JsonValue => ({
    role: "tool_result",
    call: call.id,
    status,
    fault: jsonOf(failure),
  })
  if (message.targets === null) {
    return { payload: settle("fault", message.fault), blocks: [], changes: [] } // §14.6: the recorded fault, forever
  }
  const implementation = message.targets["implementation"]
  if (implementation !== undefined) {
    // §14.12: a branched callee is the one sync-visible fact — its
    // existence IS the Model road, whatever the implementation's bytes;
    // it closes with the terminal, recursively.
    const callee = heads(calleeNameFor(call.id))
    if (callee !== undefined) {
      const nested = callee.status === "open" ? closeWithTerminals(read, heads, callee, cause) : { blocks: [], changes: [] }
      return { payload: settle("cancelled", cause), blocks: nested.blocks, changes: nested.changes }
    }
    const block = read(implementation)
    if (block === undefined || (block.type !== MESSAGE_TYPE && block.type !== BLOB_TYPE)) {
      return { payload: settle("fault", { code: "tool_implementation_invalid", detail: { block: implementation } }), blocks: [], changes: [] }
    }
    if (block.type === MESSAGE_TYPE) {
      let route: "model" | "computer"
      try {
        route = routeOfMessage(decodeMessage(block.payload), implementation)
      } catch (error) {
        // §13.2: a broken implementation terminalizes as the call's own
        // fault — never a crash out of close or recovery.
        return { payload: settle("fault", asFault(error, "tool_implementation_invalid")), blocks: [], changes: [] }
      }
      if (route === "model") {
        return { payload: settle("cancelled", cause), blocks: [], changes: [] } // the callee never branched — nothing ran
      }
      return { payload: settle("indeterminate", cause), blocks: [], changes: [] } // §11.13
    }
    // §13.1: a blob's bytes decide its route, and bytes live beyond
    // this sync boundary — the effect may have crossed (§11.13).
    return { payload: settle("indeterminate", cause), blocks: [], changes: [] }
  }
  if (BOUNDARY_TOOLS.has(message.tool)) {
    return { payload: settle("indeterminate", cause), blocks: [], changes: [] }
  }
  return { payload: settle("cancelled", cause), blocks: [], changes: [] }
}

/**
 * One terminal result per call chains from `fromTip` in the given order —
 * the invoking call stays exposed as a parent (§4.7), nested callee
 * closures ride along. The chain is the single rendering shared by close,
 * self-close and recovery, so their records can never differ in shape.
 */
export const terminalChain = (
  read: BlockReader,
  heads: HeadReader,
  calls: readonly Block[],
  fromTip: BlockId,
  cause: Fault,
): Readonly<{ blocks: readonly Block[]; changes: readonly HeadChange[]; tip: BlockId }> => {
  const blocks: Block[] = []
  const changes: HeadChange[] = []
  let tip = fromTip
  for (const call of calls) {
    const terminal = terminalFor(read, heads, call, cause)
    const result = BlockClass.create({ type: MESSAGE_TYPE, payload: terminal.payload, provenance, parents: [tip, call.id] })
    blocks.push(result, ...terminal.blocks)
    changes.push(...terminal.changes)
    tip = result.id
  }
  return { blocks, changes, tip }
}

/**
 * §6.7: THE CLOSURE DELIVERS ALONG THE LINK — the exit-signal law. A
 * closing Head whose standing `head` note names a caller with
 * an open Head enqueues one evidence block on that caller: the closed
 * name plus the Head's LAST WORD (its tip before the closing
 * machinery), pinned and loadable — a spawned computation's death is
 * never silent to its launcher, mirroring the delivered process
 * terminal (§11.13). The note IS the link: clearing it is unlink, and
 * a note naming no caller delivers nothing — a peer holds none, and a
 * callee's §14.11 law note deliberately omits the field (a callee
 * returns by the §14.11 merge, never twice). No parent field, no exit
 * value: the link is standing data, the return value is the
 * trajectory's own last block.
 */
/** §7.5 THE ASKED ANSWER RETURNS: a head resting (a settled call-free
 * pass) while a reply-awaiting ask stands unanswered has its resting
 * words DELIVERED for it — the machine appends an honest
 * machine-provenance sys_send pair to the chain (the ONE FOOTPRINT
 * shape: the act is visible, the debt derivation sees the call and
 * clears) and enqueues the envelope, zero copies (the envelope links
 * the words the head already wrote). The relay itself never awaits a
 * reply, so answer loops are unrepresentable. Like the closure's last
 * word (§6.7), the return value travels on its own: a live model in a
 * refusal monologue ignored four projected hints and a caller heard
 * nothing — obedience is no longer load-bearing. */
export const restingAnswers = (
  heads: HeadReader,
  ownHead: HeadName,
  /** The resting words — the pass's own assistant block. */
  answer: BlockId,
  /** The chain tip the pairs extend (the assistant block). */
  tip: BlockId,
  owed: ReadonlySet<string>,
  /** The caller a one-shot ending already serves through the closure
   * delivery — the same words must not arrive twice. */
  skip?: string,
): Readonly<{ blocks: readonly Block[]; changes: readonly HeadChange[]; tip: BlockId; targets: readonly HeadName[] }> | undefined => {
  const blocks: Block[] = []
  const changes: HeadChange[] = []
  const targets: HeadName[] = []
  let chain = tip
  for (const asker of [...owed].sort()) {
    if (asker === (ownHead as string) || asker === skip) continue
    let name: HeadName
    try {
      name = headNameFrom(asker)
    } catch {
      continue
    }
    const target = heads(name)
    if (target === undefined || target.status !== "open") continue // a hung-up asker is owed nothing
    const envelope = BlockClass.create({
      type: MESSAGE_TYPE,
      payload: { role: "user", parts: [{ kind: "block", block: answer }] },
      provenance: sendProvenance(ownHead as string, false),
      parents: [answer],
    })
    const call = BlockClass.create({
      type: MESSAGE_TYPE,
      payload: { role: "tool_call", tool: SYS_SEND as string, input: { to: asker, value: `graph:${answer}`, reply: false }, targets: { block: answer } },
      provenance: machineProvenance(RESTING_ANSWER_OP),
      parents: [chain],
    })
    const result = BlockClass.create({
      type: MESSAGE_TYPE,
      // §15.9: the same ack shape the live handler mints — `queued`
      // states the entry's place in the served queue; two shapes of
      // one ack would drift.
      payload: { role: "tool_result", call: call.id, status: "ok", [ENQUEUED_FIELD]: { head: asker, block: answer, queued: target.inputQueue.length + 1 } },
      provenance: machineProvenance(RESTING_ANSWER_OP),
      parents: [call.id],
    })
    blocks.push(envelope, call, result)
    changes.push(new Head(target).enqueue([envelope.id]))
    targets.push(name)
    chain = result.id
  }
  return blocks.length === 0 ? undefined : { blocks, changes, tip: chain, targets }
}

const RESTING_ANSWER_OP = "resting-answer"

export const closureDelivery = (
  read: BlockReader,
  heads: HeadReader,
  closed: HeadName,
  lastWord: BlockId,
  /** The closed head's map AS IT STANDS AT THE CLOSE — the
   * §14.11 live view for a self-close (a same-output clear must count),
   * the tip fold for a foreign one. */
  store: MapView,
): Readonly<{ blocks: readonly Block[]; changes: readonly HeadChange[] }> | undefined => {
  const note = headNoteOf(read, store)
  if (note === undefined || note.caller === closed) return undefined
  // THE FORK OF THE CLOSURE (§6.7): a closure is WORK RETURNED — the
  // caller awaits a worker's ending, so the delivery lands as input
  // and provokes the receiving pass. A DAEMON is awaited by NOBODY:
  // its close is a fact the record already states (the head leaves
  // the caller's live region by construction, the trajectory stays
  // readable), so nothing delivers and no pass is spent — a phone
  // line's hang-up once cost the caller a full model pass just to
  // nod at it, and a quiet enqueue instead would pin the caller's
  // glass on a spinner for input nobody was going to answer.
  if (note.wait) return undefined
  const target = heads(note.caller)
  if (target === undefined || target.status !== "open") return undefined
  // §6.7: the LAST WORD is the head's own last block — a delivery is
  // closing-pass machinery, not the word. A driven worker whose closing
  // pass consumed "close now" and emitted only the sys_close call
  // delivered the wrap of that very nudge on a live record, while
  // its report stood one block behind; the caller, handed its own
  // words back, hunted the filesystem for the report the closure was
  // supposed to hand it.
  let word = lastWord
  for (;;) {
    const block = read(word)
    if (block === undefined || block.type !== MESSAGE_TYPE) break
    const { kind, data } = block.provenance
    if (kind !== MACHINE_KIND || !isJsonObject(data) || data["op"] !== DELIVERY_OP) break
    const prior = block.parents[0]
    if (prior === undefined) break
    word = prior
  }
  const evidence = BlockClass.create({
    type: MESSAGE_TYPE,
    payload: { role: "user", parts: [{ kind: "json", value: { closed: closed as string } }, { kind: "block", block: word }] },
    provenance: machineProvenance("closure"),
    parents: [word],
  })
  return { blocks: [evidence], changes: [new Head(target).enqueue([evidence.id])] }
}

/**
 * §6.7: close is one commit — one terminal result per unfinished
 * committed call chains from the tip in emission order, the tip advances
 * through them and the status closes; queued inputs stay readable, never
 * processed. With nothing unfinished this is the plain close, so there is
 * no second close mechanism anywhere; the link delivery rides the same
 * commit, and a callee's closure delivers nothing by construction (no
 * note stands on it).
 */
export const closeWithTerminals = (
  read: BlockReader,
  heads: HeadReader,
  state: HeadState,
  cause: Fault,
  /** §7.2/§10.D2: a DOOR's close stamps its own machine-authored
   * call/result pair on the closing head's chain — the same vocabulary
   * the model's gesture leaves; machine-driven closes pass none (their
   * act stands on the caller's own record). The pair chains after the
   * terminals; the closure delivery pins the pre-close last word
   * either way. */
  footprint?: (tip: BlockId) => Readonly<{ call: Block; result: Block }>,
): Readonly<{ blocks: readonly Block[]; changes: readonly HeadChange[] }> => {
  const chain = terminalChain(read, heads, unfinishedCalls(read, state.tip), state.tip, cause)
  const stamped = footprint?.(chain.tip)
  const tip = stamped === undefined ? chain.tip : stamped.result.id
  const delivery = closureDelivery(read, heads, state.name, state.tip, foldMap(read, state.tip))
  return {
    blocks: [...chain.blocks, ...(stamped === undefined ? [] : [stamped.call, stamped.result]), ...(delivery?.blocks ?? [])],
    changes: [new Head(state).advance(tip, 0, [], true), ...chain.changes, ...(delivery?.changes ?? [])],
  }
}
