import type { JsonValue } from "../core/json.ts"
import type { Fault } from "../core/fault.ts"
import type { BlockId } from "../core/codec.ts"
import type { Block } from "../core/block.ts"
import { Block as BlockClass, machineProvenance, MESSAGE_TYPE } from "../core/block.ts"
import { fault } from "../core/fault.ts"
import { HEAD_CLOSED, HEAD_UNKNOWN } from "../core/head.ts"
import type { HeadName } from "../core/names.ts"
import { BRANCH_OP, HEAD_NOTE_KEY } from "../core/store.ts"
import type { HeadChange, RecordSnapshot } from "../core/store-model.ts"
import { Head } from "./head.ts"
import { systemDeclaration, branchTail } from "./systools.ts"
import { calleeNameFor, closeWithTerminals } from "./unfinished.ts"

/**
 * The Model callee's COMPOSERS (§14.11) — pure functions over blocks
 * and snapshots. §16.1 THE STEP IS THE ONE APPENDER: nothing here
 * holds the commit-capable port; the driver in machine/step.ts births
 * the callee, steps it and commits — this module only says what the
 * blocks and changes are.
 */

export type UserToolOutcome =
  | Readonly<{ ok: true; parts: JsonValue; close: HeadChange }>
  | Readonly<{ ok: false; fault: Fault; close: HeadChange | undefined }>

/**
 * §14.12: no callee outlives its caller's terminal result. The whole
 * closure of the temporary Head derived from `callId` — terminals for
 * anything unfinished, the advance-close — or nothing when it never
 * committed or already closed. Dispatch uses it when the callee driver
 * throws, and to recompose the close after a foreign fence loss.
 */
export const closeStrandedCallee = (
  at: RecordSnapshot,
  callId: BlockId,
  cause: Fault,
): Readonly<{ blocks: readonly Block[]; changes: readonly HeadChange[] }> => {
  const state = at.head(calleeNameFor(callId))
  if (state === undefined || state.status !== "open") return { blocks: [], changes: [] }
  return closeWithTerminals((id) => at.block(id), (n) => at.head(n), state, cause)
}

/** The callee's advance-close over a fresh snapshot (§14.12). */
export const calleeCloseChange = (at: RecordSnapshot, name: HeadName): HeadChange => {
  const state = at.head(name)
  if (state === undefined) throw fault(HEAD_UNKNOWN, { head: name })
  // §6.6: a CLOSED callee is not an unknown one — every door
  // distinguishes the two facts; a live door once reported closed as
  // unknown and the reader hunted a name that stood in plain sight.
  if (state.status !== "open") throw fault(HEAD_CLOSED, { head: name })
  // §14.11: a callee settles every call within its pass before the loop
  // returns, so nothing is unfinished here — the advance-close is whole.
  return new Head(state).advance(state.tip, 0, [], true)
}

/**
 * The Model callee's birth (§14.11): a temporary Head branches at the
 * call block; the input lands as one user message with one JSON part.
 * Internal pairs mint the callee's own `system` declaration pinning the
 * implementation and its note, and set `window/after` past the setup —
 * the implementation is the callee's complete standing prompt, while
 * the rest of the store and other tools remain for intentional nested
 * calls.
 */
export const branchSetup = (
  call: Block,
  implementation: BlockId,
  input: JsonValue,
): Readonly<{ blocks: readonly Block[]; input: Block; tip: BlockId }> => {
  const blocks: Block[] = []
  // §13.3 THE BIRTH IS A MAP: the callee stands on its implementation
  // alone — an EMPTY map plus the declaration below; the fold stops at
  // the birth base, so the caller's table never crosses and the mirror
  // clears that once policed self-invocation have nothing to police.
  // §14.11 stated at the point of use — the callee's own completion law,
  // through the same note mechanism as the §13.3 spawn note: a live
  // callee holding every inherited tool answered its research assignment
  // with a prose plan, and the machine lawfully returned the plan as the
  // whole answer — the law that governed its termination was invisible
  // to the very head it governed. The note names NO caller, so the
  // closure delivers nothing (§6.7): a callee returns by the merge,
  // never twice.
  const note = BlockClass.create({
    type: MESSAGE_TYPE,
    payload: {
      role: "system",
      parts: [
        {
          kind: "json",
          value: {
            head: calleeNameFor(call.id) as string,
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
  const tail = branchTail(
    call.id,
    systemDeclaration([implementation, note.id]),
    ({ store: storeNote }) => {
      storeNote({ key: HEAD_NOTE_KEY, value: note.id }, { block: note.id }, { key: HEAD_NOTE_KEY, block: note.id })
    },
    [note],
  )
  blocks.push(...tail.blocks)
  const first = BlockClass.create({
    type: MESSAGE_TYPE,
    payload: { role: "user", parts: [{ kind: "json", value: input }] },
    provenance: machineProvenance("call-input"),
    parents: [],
  })
  return { blocks, input: first, tip: tail.tip }
}
