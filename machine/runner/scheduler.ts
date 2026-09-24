import type { OpenCall, Session } from "./session.ts"

export type Due = Readonly<{
  /** Sessions whose policy is offered a step. */
  offered: readonly Session[]
  /** Sessions past their own deadline, or holding calls past theirs. */
  expired: ReadonlyArray<Readonly<{ session: Session; self: boolean; calls: readonly OpenCall[] }>>
  /** The earliest deadline still ahead: when the work due changes next without anything arriving. */
  next: number | undefined
}>

/** Derives what is due from the sessions alone. It keeps no memory between passes, so the first pass after a
 * restart is an ordinary pass: recovery is not a mode. */
export const due = (sessions: Iterable<Session>, now: number): Due => {
  const offered: Session[] = []
  const expired: Array<{ session: Session; self: boolean; calls: OpenCall[] }> = []
  let next: number | undefined
  const ahead = (at: number): void => { if (next === undefined || at < next) next = at }
  for (const session of sessions) {
    if (session.closed) continue
    const own = session.origin.deadline
    const self = own?.expired(now) === true
    if (own !== undefined && !self) ahead(own.at)
    const calls = [...session.open.values()].filter(call => {
      const deadline = call.entry.deadline
      if (deadline === undefined) return false
      if (deadline.expired(now)) return true
      ahead(deadline.at)
      return false
    })
    if (self || calls.length > 0) expired.push({ session, self, calls })
    else if (session.offered) offered.push(session)
  }
  return { offered, expired, next }
}
