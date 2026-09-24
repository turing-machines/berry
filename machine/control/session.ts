import type { Address } from "../history/address.ts"
import type { Block } from "../history/block.ts"
import { addAmounts, type Amounts } from "./budget.ts"
import { CallId } from "./call-id.ts"
import { decodeEvent, isCallEntry, STOP_SOURCE, type CallEntry, type Event, type Origin, type Turn } from "./events.ts"
import type { Arrival } from "./ports.ts"

export type OpenCall = Readonly<{ id: CallId; entry: CallEntry }>

type Read = (address: Address) => Block

/** One line of computation as its events make it: derived from the line's head, never kept as a second truth.
 * The derivation reads the latest turn, the arrivals after it and the turns that made the still open calls. */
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
  /** A session ends when a turn returns or control stops it; nothing but late results follows. */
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
    let turn: { address: Address; event: Turn } | undefined
    for (let at: Address | undefined = head; at !== undefined;) {
      const current = event(at)
      if (current.kind === "origin") break
      if (current.kind === "turn") {
        turn = { address: at, event: current }
        break
      }
      after.push({ address: at, event: current })
      at = current.previous
    }
    const origin = event(id)
    if (origin.kind !== "origin") throw new Error(`session ${id} does not begin with an origin`)

    const turns = new Map<string, Turn>()
    const turnAt = (address: Address): Turn => {
      const key = address.toString()
      let found = turns.get(key)
      if (found === undefined) {
        const decoded = event(address)
        if (decoded.kind !== "turn") throw new Error(`call ${address} was not made by a turn`)
        turns.set(key, found = decoded)
      }
      return found
    }
    const open = new Map<string, OpenCall>()
    const add = (id: CallId): void => {
      const entry = turnAt(id.turn).outgoing[id.slot]
      if (entry === undefined || !isCallEntry(entry)) throw new Error(`call ${id} names no call entry`)
      open.set(id.toString(), { id, entry })
    }
    if (turn !== undefined) {
      turns.set(turn.address.toString(), turn.event)
      for (const id of turn.event.open) add(id)
      turn.event.outgoing.forEach((entry, slot) => { if (isCallEntry(entry)) add(new CallId(turn.address, slot)) })
    }

    const inbox: Arrival[] = []
    let spent = turn?.event.spent ?? {}
    let closed = turn?.event.return !== undefined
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
      const calling = turnAt(origin.parent.turn)
      const entry = calling.outgoing[origin.parent.slot]
      if (entry === undefined || !isCallEntry(entry)) throw new Error(`session ${id} answers ${origin.parent}, which names no call entry`)
      parent = calling.session
      started = entry.start
    }
    return new Session({ id, origin, parent, started, head, last: turn?.address, state: turn?.event.state, inbox: Object.freeze(inbox), open, spent, closed })
  }

  /** Whether the owner is offered a turn: once at birth, then only when something has arrived, so every turn
   * consumes at least one arrival and an owner cannot spin. */
  get offered(): boolean {
    return !this.closed && (this.last === undefined || this.inbox.length > 0)
  }
}
