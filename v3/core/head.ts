import { fault } from "./fault.ts"
import type { BlockId } from "./codec.ts"
import type { HeadName } from "./names.ts"

/**
 * The minimal cursor state (§4). HeadState is the persisted value; the
 * Machine-domain Head aggregate applies these pure transitions over one
 * captured state. RecordStore remains the durable source of truth.
 */
export type HeadStatus = "open" | "closed"

export type HeadState = Readonly<{
  name: HeadName
  tip: BlockId
  epoch: number
  status: HeadStatus
  inputQueue: readonly BlockId[]
}>

export const createHeadState = (name: HeadName, tip: BlockId): HeadState => ({
  name,
  tip,
  epoch: 0,
  status: "open",
  inputQueue: [],
})

/** `epoch` is a non-negative safe integer; a transition faults before
 * overflow (§4). */
const bumpEpoch = (state: HeadState): number => {
  if (state.epoch + 1 > Number.MAX_SAFE_INTEGER - 1) {
    throw fault("head_epoch_overflow", { head: state.name, epoch: state.epoch })
  }
  return state.epoch + 1
}

export type Advance = Readonly<{
  expectedTip: BlockId
  expectedEpoch: number
  nextTip: BlockId
  dequeueCount: number
}>

/**
 * Compare-and-set advancement (§4): if the expected tip or epoch no longer
 * matches, nothing applies. Advancement removes only the captured input-queue
 * prefix; inputs that arrived later remain queued.
 */
export const advanceHead = (state: HeadState, advance: Advance): HeadState => {
  if (state.status !== "open") {
    throw fault("head_closed", { head: state.name })
  }
  if (state.tip !== advance.expectedTip || state.epoch !== advance.expectedEpoch) {
    throw fault("head_conflict", {
      head: state.name,
      expected: { tip: advance.expectedTip, epoch: advance.expectedEpoch },
      observed: { tip: state.tip, epoch: state.epoch },
    })
  }
  if (
    !Number.isSafeInteger(advance.dequeueCount) ||
    advance.dequeueCount < 0 ||
    advance.dequeueCount > state.inputQueue.length
  ) {
    throw fault("head_dequeue_invalid", {
      head: state.name,
      queued: state.inputQueue.length,
      observed: advance.dequeueCount,
    })
  }
  return {
    ...state,
    tip: advance.nextTip,
    inputQueue: state.inputQueue.slice(advance.dequeueCount),
  }
}

/** Enqueue appends without invalidating a running Step (§3). A closed target
 * faults; inputs are never silently dropped (§4 Head IPC) — with ONE
 * exception that is not a drop: an input identical to one already WAITING
 * is zero new information (§13 meter repetition), and the queue holds one
 * copy. Blocks are content-addressed, so "identical" is equality of id.
 * Re-enqueuing after the copy LANDED delivers again — a later identical
 * act is a new fact. This is the law, stated once, for every producer: a
 * live tape held the machine's own retry report three times in one window
 * and a page's error storm one delivery per render, and each door was
 * growing its own coalescing patch. */
export const enqueueHead = (state: HeadState, block: BlockId): HeadState => {
  if (state.status !== "open") {
    throw fault("head_closed", { head: state.name })
  }
  if (state.inputQueue.includes(block)) return state
  return { ...state, inputQueue: [...state.inputQueue, block] }
}

/** Interruption fences the running Step by incrementing epoch (§4). The
 * optional cause is a separate enqueue in the same commit. */
export const interruptHead = (state: HeadState): HeadState => {
  if (state.status !== "open") {
    throw fault("head_closed", { head: state.name })
  }
  return { ...state, epoch: bumpEpoch(state) }
}

/** Closing prevents further advancement but never removes the trajectory;
 * queued inputs remain readable (§4). */
export const closeHead = (state: HeadState): HeadState => {
  if (state.status !== "open") {
    throw fault("head_closed", { head: state.name })
  }
  return { ...state, epoch: bumpEpoch(state), status: "closed" }
}
