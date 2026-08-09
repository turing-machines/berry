import type { BlockId } from "../core/codec.ts"
import { type Fault, isFault } from "../core/fault.ts"
import type { HeadName } from "../core/names.ts"

/**
 * What a Step reports to its scheduler, and the one way it stops silently.
 *
 * This is the turn's outcome vocabulary and nothing else — a primitive,
 * because every part that can end a turn needs it: the debt settler, the
 * user-tool driver, the composer. Keeping it beside any of them would make
 * that one the others' dependency and close a cycle.
 *
 * THE LAW IT CARRIES: a quiet ending and a FAILED attempt are different
 * facts. A pass that answered and had nothing more to do leaves the Head
 * asleep; a pass that died — a provider error, a broken composition, an
 * empty completion — leaves its work standing, and the scheduler must come
 * back for it. A live tape lost a whole task to that difference: a command
 * ran, its result settled, the next pass returned nothing, and "nothing to
 * do" put the Head to sleep over work nobody had answered.
 */
export type StepResult = Readonly<{
  ran: boolean
  /** Heads that gained input during this Step and may need scheduling. */
  wake: readonly HeadName[]
  /** Whether this Head itself needs another Step. */
  continueSelf: boolean
  /** The assistant block settled by this Step, if any. */
  assistant: BlockId | undefined
  /** Number of tool calls settled by this Step. */
  calls: number
  /** The attempt FAILED — the pass died, settling nothing. Distinct from a
   * lawful quiet ending: the work it was woken for still stands, and the
   * scheduler must come back for it (§4). */
  failed?: boolean
  /** WHY it failed, for the scheduler that must decide whether coming back
   * unchanged is a retry or a repetition. A live tape burned five minutes
   * on a model reasoning without producing anything, then ran the very same
   * window again: the second attempt could only fail the same way, because
   * nothing about it was different. */
  fault?: Fault
}>

export const IDLE: StepResult = { ran: false, wake: [], continueSelf: false, assistant: undefined, calls: 0 }
export const failedWith = (fault: Fault): StepResult => ({ ...IDLE, failed: true, fault })

/**
 * The tip/epoch fence was lost: a newer epoch or another Machine instance
 * owns this Head now. Whatever this Step was doing is no longer its to
 * settle, so it stops WITHOUT a fault — a fence is the machine's own act,
 * not a failure to report (§4).
 */
export class Fenced extends Error {
  constructor() {
    super("step fenced")
    this.name = "Fenced"
  }
}

/** The one law for every commit a Step makes: a commit that lost the fence
 * for THIS Head is a Fenced stop; one that lost it for another Head — a
 * temp-head close riding the same transaction, a target enqueue — is a real
 * error and travels on. Every commit catch asks this one question here, so
 * no commit path can grow its own weaker reading of the fence. */
export const fencedStop = (error: unknown, own: HeadName): boolean => {
  if (!isFault(error)) return false
  if (error.fault.code !== "head_conflict" && error.fault.code !== "head_closed") return false
  const detail = error.fault.detail
  if (typeof detail !== "object" || detail === null || Array.isArray(detail)) return true
  const head = (detail as { [k: string]: unknown })["head"]
  return head === undefined || head === own
}
