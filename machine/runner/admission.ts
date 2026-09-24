import type { Address } from "../history/address.ts"
import type { Block } from "../history/block.ts"
import type { Amounts } from "./budget.ts"
import { Deadline } from "./deadline.ts"
import type { Callee } from "./ports.ts"
import type { Session } from "./session.ts"

export type Admitted = Readonly<{ callee: Callee; deadline: Deadline | undefined }>

export type Candidate = Readonly<{
  call: Address
  argument: Address
  timeout?: number
  start?: boolean
}>

/** Admission belongs to the runner alone. A call is admitted, or refused with a reason that becomes its result.
 * `lineage` is the calling session and every session above it; `spent` is what each has spent with its
 * descendants, and `pending` the calls this step has already admitted. */
export const admit = (input: Readonly<{
  candidate: Candidate
  callee: Callee | undefined
  lineage: readonly Session[]
  spent: (session: Session) => Amounts
  pending: number
  now: number
  read: (address: Address) => Block | undefined
}>): Admitted | string => {
  const { candidate, callee } = input
  const session = input.lineage[0]!
  const permissions = session.origin.permissions
  if (callee === undefined) return "no component answers this target"
  if (!permissions.allows(candidate.call)) return "the session's permissions do not allow this target"
  if (candidate.start === true && !("policy" in callee)) return "only a call answered by a session can be started"
  if ("handler" in callee && !callee.handler.readOnly && callee.handler.destructive && !permissions.approves(candidate.call)) return "a destructive call needs an approval the permissions do not hold"
  for (const holder of input.lineage) {
    const unit = holder.origin.budget.refuses(input.spent(holder), { calls: input.pending + 1 })
    if (unit !== undefined) return holder === session ? `the session's budget of ${unit} is spent` : `the budget of ${unit} above this session is spent`
  }
  const timeout = candidate.timeout
  if (timeout !== undefined && (!Number.isSafeInteger(timeout) || timeout <= 0)) return "a timeout is a positive whole number of milliseconds"
  const deadline = Deadline.narrow(session.origin.deadline, timeout === undefined ? undefined : new Deadline(input.now + timeout))
  if (deadline?.expired(input.now) === true) return "the deadline has passed"
  const argument = input.read(candidate.argument)
  if (argument === undefined) return "the argument stands nowhere"
  const refused = callee.admit?.(argument)
  if (refused !== undefined) return refused
  return { callee, deadline }
}
