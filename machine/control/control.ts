import type { Address } from "../history/address.ts"
import type { Block } from "../history/block.ts"
import type { History } from "../history/history.ts"
import { admit } from "./admission.ts"
import { addAmounts, amounts, type Amounts, type Budget } from "./budget.ts"
import { CallId } from "./call-id.ts"
import type { Deadline } from "./deadline.ts"
import { Dispatcher, type Landed } from "./dispatcher.ts"
import { decodeEvent, eventBlock, note, SESSION_SOURCE, STOP_SOURCE, type Entry } from "./events.ts"
import type { Permissions } from "./permissions.ts"
import { Outcome } from "./outcome.ts"
import type { Callee, Clock, Components, Executor, TurnInput, TurnOutput } from "./ports.ts"
import { due } from "./scheduler.ts"
import type { OpenCall, Session } from "./session.ts"
import { Sessions } from "./sessions.ts"
import { Transaction } from "./transaction.ts"

export type ControlOptions = Readonly<{
  history: History
  components: Components
  clock: Clock
  /** Hears the failures control survives: an owner that throws, an executor that fails, a malformed answer. */
  onError?: (error: unknown) => void
}>

/** A root session, opened by whoever runs the machine. */
export type Root = Readonly<{ owner: Address; argument: Address; permissions: Permissions; budget: Budget; deadline?: Deadline; blocks?: readonly Block[] }>

/** How a session ends, and so the result of the call that opened it. */
type Ending = Readonly<{ status: "completed"; value: Address } | { status: "failed" | "cancelled" | "timed_out"; reason: string }>

const RESERVED_SOURCES = ["control:", SESSION_SOURCE]
const LANDABLE = new Set(["completed", "failed", "unknown"])

const described = (error: unknown): string => error instanceof Error ? error.message : String(error)
const ordered = (calls: Iterable<OpenCall>): CallId[] => [...calls].map(call => call.id).sort((left, right) => left.toString() < right.toString() ? -1 : 1)

/** The heart of the machine: it decides what has become real. It commits, delivers, gives every call exactly
 * one result, checks authority and limits, and derives all due work from the history. It knows no model, no vendor
 * and no domain word, and never reads content. */
export class Control {
  readonly #history: History
  readonly #components: Components
  readonly #clock: Clock
  readonly #onError: (error: unknown) => void
  readonly #sessions: Sessions
  readonly #dispatcher: Dispatcher
  readonly #waiters: Array<() => void> = []
  #scheduled = false
  #timer: Readonly<{ at: number; cancel: () => void }> | undefined
  #closed = false

  private constructor(options: ControlOptions) {
    this.#history = options.history
    this.#components = options.components
    this.#clock = options.clock
    this.#onError = options.onError ?? (error => queueMicrotask(() => { throw error }))
    this.#sessions = new Sessions(options.history)
    this.#dispatcher = new Dispatcher(address => options.history.get(address), (call, session, executor, landed) => this.#land(call, session, executor, landed))
  }

  /** Derives every session from the history and resumes. An open call with nothing in flight is performed again
   * under the same key when its executor delivers at least once, and gets an honest `unknown` otherwise. */
  static open(options: ControlOptions): Control {
    const control = new Control(options)
    control.#recover()
    control.#kick()
    return control
  }

  /** Idle is derived: no pass is due and no call is in flight. A host may park the machine until the next
   * arrival or `wakeAt`. */
  get idle(): boolean {
    return !this.#scheduled && !this.#dispatcher.busy
  }

  /** The earliest deadline ahead, when an idle machine next has work without any arrival. */
  get wakeAt(): number | undefined {
    return due(this.#sessions.all(), this.#clock.now()).next
  }

  session(id: Address): Session | undefined {
    return this.#sessions.get(id)
  }

  /** Resolves once the machine is idle. */
  settled(): Promise<void> {
    if (this.idle) return Promise.resolve()
    return new Promise(resolve => this.#waiters.push(resolve))
  }

  /** Opens a root session. Opening is idempotent: the same origin is the same session, even after it ended. */
  open(root: Root): Address {
    const callee = this.#components.resolve(root.owner)
    if (callee === undefined || !("owner" in callee)) throw new Error(`no owner answers ${root.owner}`)
    const tx = new Transaction(this.#history)
    this.#stage(tx, root.blocks ?? [], [root.owner, root.argument, ...root.permissions.allowed()])
    const refused = callee.admit?.(tx.get(root.argument)!)
    if (refused !== undefined) throw new Error(`the owner refuses the argument: ${refused}`)
    const origin = eventBlock({ kind: "origin", owner: root.owner, argument: root.argument, permissions: root.permissions, budget: root.budget, deadline: root.deadline, parent: undefined })
    if (tx.head(origin.address) !== undefined) return origin.address
    tx.born(origin)
    this.#commit(tx)
    return origin.address
  }

  /** Delivers something that arrived from outside. The source names the door it came through; control's own
   * sources are reserved, so content can never claim one. */
  deliver(session: Address, content: Address, source: string, blocks: readonly Block[] = []): Address {
    if (source.length === 0 || RESERVED_SOURCES.some(prefix => source.startsWith(prefix))) throw new Error(`source ${JSON.stringify(source)} is reserved or empty`)
    const target = this.#sessions.get(session)
    if (target === undefined || target.closed) throw new Error(`session ${session} is not open`)
    const tx = new Transaction(this.#history)
    this.#stage(tx, blocks, [content])
    const event = tx.append(session, previous => eventBlock({ kind: "message", session, previous, content, source }))
    this.#commit(tx)
    return event.address
  }

  /** Cuts an open call: its result is `cancelled`, or `unknown` when an effect may already be under way. A child
   * session that answers the call ends with it. */
  cancel(call: CallId): boolean {
    const session = this.#caller(call)
    const open = session?.open.get(call.toString())
    if (session === undefined || open === undefined) return false
    const tx = new Transaction(this.#history)
    this.#cut(tx, session, open, "cancelled", "cancelled")
    this.#commit(tx)
    return true
  }

  /** Ends a session at once. Its open calls are cut, and its caller hears the ending. */
  stop(id: Address): boolean {
    const session = this.#sessions.get(id)
    if (session === undefined || session.closed) return false
    const tx = new Transaction(this.#history)
    this.#end(tx, session, { status: "cancelled", reason: "stopped" })
    this.#commit(tx)
    return true
  }

  /** Stops acting: in-flight calls are aborted and stay open in the history, so the next open recovers them. */
  close(): void {
    this.#closed = true
    this.#timer?.cancel()
    this.#timer = undefined
    this.#dispatcher.close()
    for (const resolve of this.#waiters.splice(0)) resolve()
  }

  #recover(): void {
    const tx = new Transaction(this.#history)
    const again: Array<() => void> = []
    for (const session of this.#sessions.all()) {
      for (const call of session.open.values()) {
        const callee = this.#components.resolve(call.entry.call)
        if (callee === undefined) this.#result(tx, session, call.id, new Outcome("failed", this.#note(tx, "no component answers this target")))
        else if (!("executor" in callee)) continue
        else if (callee.executor.delivery === "at-least-once") again.push(() => this.#dispatcher.dispatch(session.id, call.id, call.entry, callee.executor))
        else this.#result(tx, session, call.id, new Outcome("unknown", this.#note(tx, "the machine stopped while the call was open")))
      }
    }
    for (const action of again) tx.act(action)
    this.#commit(tx)
  }

  #kick(): void {
    if (this.#scheduled || this.#closed) return
    this.#scheduled = true
    this.#clock.after(0, () => {
      this.#scheduled = false
      this.#step()
    })
  }

  /** One level-triggered pass: cut what expired, then offer each due session one turn. Every commit asks for
   * another pass, so the machine runs until nothing is due, one pass per wake. */
  #step(): void {
    if (this.#closed) return
    try {
      const work = due(this.#sessions.all(), this.#clock.now())
      for (const { session, self, calls } of work.expired) {
        const current = this.#sessions.get(session.id)!
        if (current.closed) continue
        const tx = new Transaction(this.#history)
        if (self) this.#end(tx, current, { status: "timed_out", reason: "the session's deadline passed" })
        else for (const call of calls) if (current.open.has(call.id.toString())) this.#cut(tx, current, call, "timed_out", "the call's deadline passed")
        this.#commit(tx)
      }
      for (const session of work.offered) {
        const current = this.#sessions.get(session.id)!
        if (current.offered) this.#turn(current)
      }
      this.#arm(due(this.#sessions.all(), this.#clock.now()).next)
    } catch (error) {
      this.#onError(error)
    }
    if (this.idle) for (const resolve of this.#waiters.splice(0)) resolve()
  }

  /** In-memory alarms are never the truth: the timer only asks for a pass, which reads deadlines from the history. */
  #arm(next: number | undefined): void {
    if (this.#timer?.at === next) return
    this.#timer?.cancel()
    this.#timer = undefined
    if (next === undefined) return
    const cancel = this.#clock.after(Math.max(0, next - this.#clock.now()), () => {
      this.#timer = undefined
      this.#kick()
    })
    this.#timer = { at: next, cancel }
  }

  #turn(session: Session): void {
    const callee = this.#components.resolve(session.origin.owner)
    // A session whose owner is not assembled waits; it resumes when an assembly supplies one.
    if (callee === undefined || !("owner" in callee)) return
    const input: TurnInput = {
      session: session.id, parent: session.origin.parent, argument: session.origin.argument, state: session.state, last: session.last,
      inbox: session.inbox, open: ordered(session.open.values()), read: address => this.#history.get(address),
    }
    let output: TurnOutput
    try {
      if (!callee.owner.ready(input)) return
      output = callee.owner.turn(input)
    } catch (error) {
      this.#onError(error)
      return this.#fault(session, `the owner failed: ${described(error)}`)
    }
    const tx = new Transaction(this.#history)
    const malformed = this.#malformed(tx, output)
    if (malformed !== undefined) return this.#fault(session, malformed)

    const now = this.#clock.now()
    const lineage = this.#sessions.lineage(session)
    const spent = new Map(lineage.map(holder => [holder, this.#sessions.treeSpent(holder)]))
    const outgoing: Entry[] = []
    const verdicts = new Map<number, Readonly<{ callee: Callee }> | string>()
    let pending = 0
    for (const item of output.outgoing ?? []) {
      if ("message" in item) {
        outgoing.push({ message: item.message, content: item.content })
        continue
      }
      const verdict = admit({ candidate: item, callee: this.#components.resolve(item.call), lineage, spent: holder => spent.get(holder)!, pending, now, read: address => tx.get(address) })
      verdicts.set(outgoing.length, verdict)
      if (typeof verdict !== "string") pending++
      outgoing.push({ call: item.call, argument: item.argument, deadline: typeof verdict === "string" ? undefined : verdict.deadline, start: item.start === true })
    }
    const turn = tx.append(session.id, previous => eventBlock({
      kind: "turn", session: session.id, previous, state: output.state, outgoing, return: output.return, open: input.open,
      spent: pending === 0 ? session.spent : addAmounts(session.spent, { calls: pending }),
    }))

    const childSpent = addAmounts(spent.get(session)!, { calls: pending })
    outgoing.forEach((entry, slot) => {
      if ("message" in entry) {
        const recipient = this.#sessions.get(entry.message)
        // A message to a session that has ended, or to no session, is sent but never delivered.
        if (recipient === undefined || recipient.closed || tx.closed.has(recipient.id.toString())) return
        tx.append(recipient.id, previous => eventBlock({ kind: "message", session: recipient.id, previous, content: entry.content, source: `${SESSION_SOURCE}${session.id}` }))
        return
      }
      const id = new CallId(turn.address, slot)
      const verdict = verdicts.get(slot)!
      if (typeof verdict === "string") return this.#result(tx, session, id, new Outcome("failed", this.#note(tx, verdict)), {}, true)
      if ("executor" in verdict.callee) {
        const executor = verdict.callee.executor
        return tx.act(() => this.#dispatcher.dispatch(session.id, id, entry, executor))
      }
      const origin = tx.born(eventBlock({
        kind: "origin", owner: entry.call, argument: entry.argument, permissions: session.origin.permissions.narrow(verdict.callee.wants),
        budget: session.origin.budget.remaining(childSpent), deadline: entry.deadline, parent: id,
      }))
      if (entry.start) this.#result(tx, session, id, new Outcome("completed", origin), {}, true)
    })
    if (output.return !== undefined) this.#end(tx, session, { status: "completed", value: output.return })
    this.#commit(tx)
  }

  /** Why a turn's output cannot be recorded: blocks out of order, or an address that stands nowhere. */
  #malformed(tx: Transaction, output: TurnOutput): string | undefined {
    const outgoing = output.outgoing ?? []
    if (output.return !== undefined && outgoing.some(item => "call" in item)) return "a returning turn makes no calls"
    const problem = tx.add(output.blocks ?? [])
    if (problem !== undefined) return problem
    const named = [output.state, output.return, ...outgoing.flatMap(item => "call" in item ? [item.call, item.argument] : [item.message, item.content])]
    const absent = named.find(address => address !== undefined && !tx.stands(address))
    return absent === undefined ? undefined : `the turn names ${absent}, which stands nowhere`
  }

  /** A session whose owner failed or answered malformed ends with an error its caller hears. */
  #fault(session: Session, reason: string): void {
    const tx = new Transaction(this.#history)
    this.#end(tx, session, { status: "failed", reason })
    this.#commit(tx)
  }

  /** Closes a session within a change: a stop is recorded on its line, its open calls are cut, and the call that
   * opened it gets the ending as its result, or, when that call was started, the caller receives it as a message. */
  #end(tx: Transaction, session: Session, ending: Ending): void {
    const key = session.id.toString()
    if (tx.closed.has(key)) return
    tx.closed.add(key)
    let value: Address
    if (ending.status === "completed") value = ending.value
    else {
      const reason = value = this.#note(tx, ending.reason)
      tx.append(session.id, previous => eventBlock({ kind: "message", session: session.id, previous, content: reason, source: STOP_SOURCE }))
    }
    for (const call of session.open.values()) this.#cut(tx, session, call, "cancelled", "the session ended")
    const call = session.origin.parent
    const parent = session.parent === undefined ? undefined : this.#sessions.get(session.parent)
    if (call === undefined || parent === undefined) return
    if (!session.started) {
      if (parent.open.has(call.toString()) && !tx.settled.has(call.toString())) this.#result(tx, parent, call, new Outcome(ending.status, value))
    } else if (!parent.closed && !tx.closed.has(parent.id.toString())) {
      tx.append(parent.id, previous => eventBlock({ kind: "message", session: parent.id, previous, content: value, source: `${SESSION_SOURCE}${session.id}` }))
    }
  }

  /** Settles an open call from control's side. An executor already performing an effect that is not a read
   * may have done it, so its honest status is `unknown`. */
  #cut(tx: Transaction, session: Session, call: OpenCall, status: "cancelled" | "timed_out", reason: string): void {
    if (tx.settled.has(call.id.toString())) return
    const child = this.#sessions.answering(call.id)
    if (child !== undefined) {
      this.#result(tx, session, call.id, new Outcome(status, this.#note(tx, reason)))
      if (!child.closed) this.#end(tx, child, { status, reason })
      return
    }
    const flying = this.#dispatcher.flying(call.id)
    this.#result(tx, session, call.id, new Outcome(flying !== undefined && flying.effect !== "read" ? "unknown" : status, this.#note(tx, reason)))
    if (flying !== undefined) tx.act(() => this.#dispatcher.abort(call.id))
  }

  /** Appends a result to the caller's line. The first result of a call wins; any later one is recorded late and
   * never delivered. `fresh` marks a call made by the turn in this same change. */
  #result(tx: Transaction, session: Session, call: CallId, outcome: Outcome, usage: Amounts = {}, fresh = false): void {
    const key = call.toString()
    const late = tx.settled.has(key) || !(fresh || session.open.has(key))
    tx.settled.add(key)
    tx.append(session.id, previous => eventBlock({ kind: "result", session: session.id, previous, call, outcome, usage, late }))
  }

  #land(call: CallId, sessionId: Address, executor: Executor, landed: Landed): void {
    if (this.#closed) return
    try {
      const session = this.#sessions.get(sessionId)!
      let tx = new Transaction(this.#history)
      let outcome: Outcome
      let usage: Amounts = {}
      const failed = (reason: string): Outcome => {
        tx = new Transaction(this.#history)
        return new Outcome(executor.effect === "read" ? "failed" : "unknown", this.#note(tx, reason))
      }
      if ("thrown" in landed) {
        this.#onError(landed.thrown)
        outcome = failed(`the executor failed: ${described(landed.thrown)}`)
      } else {
        try {
          if (!LANDABLE.has(landed.status)) throw new Error(`an executor cannot answer ${landed.status}`)
          const problem = tx.add(landed.blocks ?? [])
          if (problem !== undefined) throw new Error(problem)
          if (landed.value !== undefined && !tx.stands(landed.value)) throw new Error(`the value ${landed.value} stands nowhere`)
          outcome = new Outcome(landed.status, landed.value)
          usage = amounts(landed.usage ?? {}, "an executor's usage")
        } catch (error) {
          this.#onError(error)
          outcome = failed(`the executor answered malformed: ${described(error)}`)
        }
      }
      this.#result(tx, session, call, outcome, usage)
      this.#commit(tx)
    } catch (error) {
      this.#onError(error)
    }
  }

  /** The session that made a call, or none when the call's turn is not a turn of this history. */
  #caller(call: CallId): Session | undefined {
    const block = this.#history.get(call.turn)
    if (block === undefined) return undefined
    try {
      const turn = decodeEvent(block)
      return turn.kind === "turn" ? this.#sessions.get(turn.session) : undefined
    } catch {
      return undefined
    }
  }

  #note(tx: Transaction, reason: string): Address {
    const block = note(reason)
    tx.add([block])
    return block.address
  }

  #stage(tx: Transaction, blocks: readonly Block[], named: readonly Address[]): void {
    const problem = tx.add(blocks)
    if (problem !== undefined) throw new Error(problem)
    const absent = named.find(address => !tx.stands(address))
    if (absent !== undefined) throw new Error(`${absent} stands nowhere`)
  }

  #commit(tx: Transaction): void {
    tx.commit()
    for (const id of tx.sessions()) this.#sessions.refresh(id)
    this.#kick()
  }
}
