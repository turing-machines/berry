import type { Address } from "../memory/address.ts"
import type { Processor, StandingState } from "./processor.ts"
import type { EventReader } from "./record.ts"
import { computationStart } from "./registers.ts"

export type LocatedComputation = Readonly<{ state: StandingState; parents: readonly Address[] }>

/** A route is derived from selected sessions and frames. Historical or unselected heads
 * never become delivery destinations merely because their Blocks still exist. */
export class ExecutionTree {
  readonly #processor: Processor

  constructor(processor: Processor) { this.#processor = processor }

  locate(root: Address, identity: Address, read?: EventReader): LocatedComputation | undefined {
    const pending: { head: Address; parents: readonly Address[] }[] = [{ head: root, parents: [] }]
    while (pending.length > 0) {
      const { head, parents } = pending.pop()!
      const state = this.#processor.execution(head, read)
      if (computationStart(state.registers).equals(identity)) return { state, parents }
      // A session, live or ended, is found by its identity; only frames need the walk below, and frames stand
      // only under live lines.
      const session = this.#processor.session(head, identity, read)
      if (session !== undefined) return { state: this.#processor.execution(session.head, read), parents: [...parents, head] }
      for (const child of state.children) pending.push({ head: child.head, parents: [...parents, head] })
      for (const session of state.sessions) pending.push({ head: session.head, parents: [...parents, head] })
    }
    return undefined
  }

  replace(route: LocatedComputation, advanced: Address): Address {
    const identity = computationStart(route.state.registers)
    if (!computationStart(this.#processor.registers(advanced)).equals(identity)) throw new Error("replacement belongs to a different computation")
    let head = advanced
    for (let index = route.parents.length - 1; index >= 0; index--) {
      const parent = route.parents[index]!
      head = this.#processor.registers(parent).sessid.equals(this.#processor.registers(head).sessid)
        ? this.#processor.select(parent, head) : this.#processor.selectSession(parent, head)
    }
    return head
  }
}
