import type { Address } from "../history/address.ts"
import type { Block } from "../history/block.ts"
import { addAmounts, type Amounts } from "./budget.ts"
import { CallId } from "./call-id.ts"
import { decodeEvent, isCallEntry, STOP_SOURCE, type CallEntry, type Event, type Origin, type Step } from "./events.ts"
import type { Arrival } from "./ports.ts"

export type OpenCall = Readonly<{ id: CallId; entry: CallEntry }>

type Read = (address: Address) => Block

/** One line of computation as its events make it: derived from the line's head, never kept as a second truth.
 * The derivation reads the latest step, the arrivals after it and the steps that made the still open calls. */
export class Session {
  readonly id: Address
  readonly origin: Origin
  /** The session whose call opened this one, and whether that call was started rather than awaited. */
  readonly parent: Address | undefined
  readonly started: boolean
  readonly head: Address
  readonly last: Address | undefined
  readonly state: Address | undefined
  readonly inbox: readonly Arrival[]
  readonly open: ReadonlyMap<string, OpenCall>
  readonly spent: Amounts
  /** A session ends when a step returns or the runner stops it; nothing but late results follows. */
  readonly closed: boolean

  private constructor(fields: Omit<Session, "offered">) {
    this.id = fields.id
    this.origin = fields.origin
    this.parent = fields.parent
    this.started = fields.started
    this.head = fields.head
    this.last = fields.last
    this.state = fields.state
    this.inbox = fields.inbox
    this.open = fields.open
    this.spent = fields.spent
    this.closed = fields.closed
  }

  static derive(read: Read, id: Address, head: Address): Session {
    const event = (address: Address): Event => decodeEvent(read(address))
    const after: Array<{ address: Address; event: Event }> = []
    let step: { address: Address; event: Step } | undefined
    for (let at: Address | undefined = head; at !== undefined;) {
      const current = event(at)
      if (current.kind === "origin") break
      if (current.kind === "step") {
        step = { address: at, event: current }
        break
      }
      after.push({ address: at, event: current })
      at = current.previous
    }
    const origin = event(id)
    if (origin.kind !== "origin") throw new Error(`session ${id} does not begin with an origin`)

    const steps = new Map<string, Step>()
    const turnAt = (address: Address): Step => {
      const key = address.toString()
      let found = steps.get(key)
      if (found === undefined) {
        const decoded = event(address)
        if (decoded.kind !== "step") throw new Error(`call ${address} was not made by a step`)
        steps.set(key, found = decoded)
      }
      return found
    }
    const open = new Map<string, OpenCall>()
    const add = (id: CallId): void => {
      const entry = turnAt(id.step).outgoing[id.slot]
      if (entry === undefined || !isCallEntry(entry)) throw new Error(`call ${id} names no call entry`)
      open.set(id.toString(), { id, entry })
    }
    if (step !== undefined) {
      steps.set(step.address.toString(), step.event)
      for (const id of step.event.open) add(id)
      step.event.outgoing.forEach((entry, slot) => { if (isCallEntry(entry)) add(new CallId(step.address, slot)) })
    }

    const inbox: Arrival[] = []
    let spent = step?.event.spent ?? {}
    let closed = step?.event.return !== undefined
    for (const { address, event: arrival } of after.reverse()) {
      if (arrival.kind === "result") {
        spent = addAmounts(spent, arrival.usage)
        if (arrival.late) continue
        open.delete(arrival.call.toString())
        inbox.push({ kind: "result", event: address, call: arrival.call, outcome: arrival.outcome })
      } else if (arrival.kind === "message") {
        if (arrival.source === STOP_SOURCE) closed = true
        else inbox.push({ kind: "message", event: address, content: arrival.content, source: arrival.source })
      }
    }
    let parent: Address | undefined
    let started = false
    if (origin.parent !== undefined) {
      const calling = turnAt(origin.parent.step)
      const entry = calling.outgoing[origin.parent.slot]
      if (entry === undefined || !isCallEntry(entry)) throw new Error(`session ${id} answers ${origin.parent}, which names no call entry`)
      parent = calling.session
      started = entry.start
    }
    return new Session({ id, origin, parent, started, head, last: step?.address, state: step?.event.state, inbox: Object.freeze(inbox), open, spent, closed })
  }

  /** Whether the policy is offered a step: once at birth, then only when something has arrived, so every step
   * consumes at least one arrival and a policy cannot spin. */
  get offered(): boolean {
    return !this.closed && (this.last === undefined || this.inbox.length > 0)
  }
}
