import assert from "node:assert/strict"
import { test } from "node:test"
import { MemoryStore } from "../../adapters/stores/memory.ts"
import { Address } from "../history/address.ts"
import { Block } from "../history/block.ts"
import { canonicalBytes, parseCanonical, type Json } from "../history/canonical.ts"
import { History } from "../history/history.ts"
import { Budget } from "./budget.ts"
import { CallId } from "./call-id.ts"
import { Control } from "./control.ts"
import { Deadline } from "./deadline.ts"
import { decodeEvent, eventBlock, type Event, type Result } from "./events.ts"
import { Permissions } from "./permissions.ts"
import { Outcome } from "./outcome.ts"
import type { Arrival, Callee, Clock, Executor, Invocation, Owner, Performed, TurnInput, TurnOutput } from "./ports.ts"
import { sessionHead } from "./sessions.ts"

const json = (value: Json, edges: Address[] = []): Block => new Block(canonicalBytes(value), edges)
const content = (history: History, address: Address | undefined): Json => parseCanonical(history.get(address!)!.data())

/** Time that moves only when a test moves it; a wake with no delay runs on the next turn of the event loop. */
class ManualClock implements Clock {
  #now = 0
  #timers: Array<{ at: number; wake: () => void; live: boolean }> = []

  now(): number {
    return this.#now
  }

  after(ms: number, wake: () => void): () => void {
    if (ms <= 0) {
      const handle = setImmediate(wake)
      return () => clearImmediate(handle)
    }
    const timer = { at: this.#now + ms, wake, live: true }
    this.#timers.push(timer)
    return () => { timer.live = false }
  }

  advance(ms: number): void {
    this.#now += ms
    for (const timer of this.#timers.splice(0)) {
      if (!timer.live) continue
      if (timer.at <= this.#now) timer.wake()
      else this.#timers.push(timer)
    }
  }
}

/** Waits a bounded number of event-loop turns for a condition. */
const until = async (holds: () => boolean): Promise<void> => {
  for (let turn = 0; turn < 200 && !holds(); turn++) await new Promise(resolve => setImmediate(resolve))
  assert.ok(holds(), "the condition never held")
}

const results = (input: TurnInput): Array<Extract<Arrival, { kind: "result" }>> => input.inbox.filter((arrival): arrival is Extract<Arrival, { kind: "result" }> => arrival.kind === "result")

const owner = (turn: (input: TurnInput) => TurnOutput, ready: (input: TurnInput) => boolean = () => true): Owner => ({ ready, turn })

const executor = (perform: (invocation: Invocation) => Promise<Performed>, shape: Partial<Pick<Executor, "delivery" | "effect">> = {}): Executor =>
  ({ delivery: shape.delivery ?? "at-least-once", effect: shape.effect ?? "read", perform })

const never = (): Promise<Performed> => new Promise(() => {})

type Machine = Readonly<{ store: MemoryStore; history: History; control: Control; clock: ManualClock; errors: unknown[] }>

const machine = (callees: ReadonlyArray<readonly [Block, Callee]>, reuse?: Readonly<{ store: MemoryStore; clock: ManualClock }>): Machine => {
  const store = reuse?.store ?? new MemoryStore()
  const clock = reuse?.clock ?? new ManualClock()
  const history = History.open(store)
  const table = new Map(callees.map(([block, callee]) => [block.address.toString(), callee]))
  const errors: unknown[] = []
  const control = Control.open({ history, components: { resolve: target => table.get(target.toString()) }, clock, onError: error => errors.push(error) })
  return { store, history, control, clock, errors }
}

/** A session's line, oldest event first. */
const line = (history: History, session: Address): Event[] => {
  const events: Event[] = []
  for (let at: Address | undefined = history.head(sessionHead(session)); at !== undefined;) {
    const event = decodeEvent(history.get(at)!)
    events.push(event)
    at = event.kind === "origin" ? undefined : event.previous
  }
  return events.reverse()
}
const lineResults = (history: History, session: Address): Result[] => line(history, session).filter((event): event is Result => event.kind === "result")

/** The sessions other than `root`, by their heads. */
const children = (history: History, root: Address): Address[] =>
  [...history.heads().keys()].filter(name => name.startsWith("session/")).map(name => Address.parse(name.slice("session/".length))).filter(id => !id.equals(root))

const noted = (history: History, outcome: Result | undefined): Json => (content(history, outcome?.outcome.value) as { control: Json }).control

test("values: call ids, permissions, budgets and deadlines keep their laws", () => {
  const turn = json({ turn: "x" }).address
  const id = new CallId(turn, 3)
  assert.ok(CallId.parse(id.toString()).equals(id))
  assert.throws(() => CallId.parse(`${turn}:-1`), /invalid call id/)
  assert.throws(() => new Outcome("completed", undefined), /carries a value/)

  const [a, b, c] = ["a", "b", "c"].map(name => json({ tool: name }).address) as [Address, Address, Address]
  const permissions = new Permissions([a, b], [b])
  const child = permissions.narrow([b, c])
  assert.deepEqual(child.allowed().map(String), [b.toString()], "a child never receives what its parent lacks")
  assert.ok(child.approves(b))
  assert.throws(() => new Permissions([a], [b]), /do not allow/)
  assert.deepEqual(Permissions.fromJson(permissions.toJson()).toJson(), permissions.toJson())

  const budget = new Budget({ calls: 2, tokens: 100 })
  assert.equal(budget.refuses({ calls: 1 }, { calls: 1 }), undefined)
  assert.equal(budget.refuses({ calls: 2 }, { calls: 1 }), "calls")
  assert.equal(budget.refuses({ tokens: 100 }, { calls: 1 }), "tokens", "a unit spent to its limit refuses the next call")
  assert.deepEqual(budget.remaining({ calls: 1, tokens: 250 }).toJson(), { calls: 1, tokens: 0 })
  assert.throws(() => new Budget({ calls: -1 }), /non-negative/)

  assert.equal(Deadline.narrow(new Deadline(5), new Deadline(3))!.at, 3)
  assert.equal(Deadline.narrow(undefined, new Deadline(3))!.at, 3)
  assert.ok(new Deadline(3).expired(3))
})

test("events decode only from their one canonical encoding", () => {
  const owner = json({ owner: "o" })
  const argument = json({ argument: 1 })
  const origin = eventBlock({ kind: "origin", owner: owner.address, argument: argument.address, permissions: new Permissions([owner.address]), budget: new Budget({ calls: 1 }), deadline: new Deadline(10), parent: undefined })
  assert.ok(eventBlock(decodeEvent(origin)).equals(origin))
  const message = eventBlock({ kind: "message", session: origin.address, previous: origin.address, content: argument.address, source: "chat" })
  const decoded = decodeEvent(message)
  assert.equal(decoded.kind === "message" && decoded.source, "chat")
  const forged = new Block(canonicalBytes({ message: { session: origin.address.toString(), previous: origin.address.toString(), content: argument.address.toString(), source: 7 } }), message.edges)
  assert.throws(() => decodeEvent(forged), /canonical encoding/)
  assert.throws(() => decodeEvent(json({ turn: {}, outcome: {} })), /not an event/)
})

test("a turn calls an executor, the result lands on the caller's line, and a return ends the session", async () => {
  const tool = json({ tool: "lookup" })
  const answer = json({ answer: 42 })
  const keys: string[] = []
  const lookup = executor(async invocation => {
    keys.push(invocation.call.toString())
    return { status: "completed", value: answer.address, blocks: [answer], usage: { tokens: 7 } }
  })
  const self = json({ owner: "asker" })
  const seen: TurnInput[] = []
  const asker = owner(input => {
    seen.push(input)
    const [result] = results(input)
    return result === undefined ? { outgoing: [{ call: tool.address, argument: input.argument }] } : { return: result.outcome.value! }
  })
  const { history, control } = machine([[self, { owner: asker, wants: [] }], [tool, { executor: lookup }]])
  const question = json({ question: "?" })
  const session = control.open({ owner: self.address, argument: question.address, permissions: new Permissions([tool.address]), budget: new Budget({}), blocks: [self, question, tool] })
  assert.ok(control.open({ owner: self.address, argument: question.address, permissions: new Permissions([tool.address]), budget: new Budget({}) }).equals(session), "opening is idempotent")
  await control.settled()

  assert.deepEqual(line(history, session).map(event => event.kind), ["origin", "turn", "result", "turn"])
  const [first, second] = seen
  assert.equal(keys.length, 1)
  assert.equal(keys[0], new CallId(second!.last!, 0).toString(), "the executor's key is the call's identity")
  assert.equal(first!.inbox.length, 0)
  assert.ok(control.session(session)!.closed)
  assert.deepEqual(control.session(session)!.spent, { calls: 1, tokens: 7 })
  assert.ok(control.idle)
  assert.throws(() => control.deliver(session, question.address, "chat"), /not open/)
})

test("every call has exactly one result: a cut call's late answer is recorded and never delivered", async () => {
  const [reader, writer] = [json({ tool: "reader" }), json({ tool: "writer" })]
  const pending: Array<{ invocation: Invocation; resolve: (performed: Performed) => void }> = []
  const slow = (effect: Executor["effect"]): Executor => executor(invocation => new Promise(resolve => pending.push({ invocation, resolve })), { effect })
  const self = json({ owner: "impatient" })
  const inboxes: Arrival[][] = []
  const impatient = owner(input => {
    inboxes.push([...input.inbox])
    return input.last === undefined ? { outgoing: [{ call: reader.address, argument: input.argument }, { call: writer.address, argument: input.argument }] } : {}
  })
  const { history, control } = machine([[self, { owner: impatient, wants: [] }], [reader, { executor: slow("read") }], [writer, { executor: slow("reversible") }]])
  const argument = json({ go: true })
  const session = control.open({ owner: self.address, argument: argument.address, permissions: new Permissions([reader.address, writer.address]), budget: new Budget({}), blocks: [self, argument, reader, writer] })
  await until(() => pending.length === 2)

  const [read, write] = pending as [typeof pending[number], typeof pending[number]]
  assert.ok(control.cancel(read.invocation.call))
  assert.ok(control.cancel(write.invocation.call))
  assert.ok(!control.cancel(read.invocation.call), "a settled call cannot be cut again")
  assert.ok(read.invocation.signal.aborted && write.invocation.signal.aborted)
  const late = json({ late: true })
  read.resolve({ status: "completed", value: late.address, blocks: [late] })
  await control.settled()

  const recorded = lineResults(history, session)
  assert.deepEqual(recorded.map(result => [result.outcome.status, result.late]), [["cancelled", false], ["unknown", false], ["completed", true]], "a write already under way may have happened, so its honest outcome is unknown")
  const delivered = inboxes.flat().filter(arrival => arrival.kind === "result")
  assert.equal(delivered.length, 2, "the late answer never reaches the owner")
})

test("admission refuses what the permissions do not allow, an unapproved irreversible effect and a spent budget", async () => {
  const [open, hidden, send, sendApproved] = ["open", "hidden", "send", "send-approved"].map(name => json({ tool: name })) as [Block, Block, Block, Block]
  let performed = 0
  const count = executor(async () => { performed++; return { status: "completed", value: open.address } })
  const irreversible = executor(async () => { performed++; return { status: "completed", value: open.address } }, { delivery: "at-most-once", effect: "irreversible" })
  const self = json({ owner: "greedy" })
  const greedy = owner(input => input.last === undefined
    ? { outgoing: [hidden, send, sendApproved, open, open].map(target => ({ call: target.address, argument: input.argument })) }
    : {})
  const { history, control } = machine([[self, { owner: greedy, wants: [] }], [open, { executor: count }], [hidden, { executor: count }], [send, { executor: irreversible }], [sendApproved, { executor: irreversible }]])
  const argument = json({ n: 1 })
  const session = control.open({ owner: self.address, argument: argument.address, permissions: new Permissions([open.address, send.address, sendApproved.address], [sendApproved.address]), budget: new Budget({ calls: 2 }), blocks: [self, argument, open, hidden, send, sendApproved] })
  await control.settled()

  const bySlot = new Map(lineResults(history, session).map(outcome => [outcome.call.slot, outcome]))
  assert.match(String(noted(history, bySlot.get(0))), /permissions do not allow/)
  assert.match(String(noted(history, bySlot.get(1))), /irreversible effect needs an approval/)
  assert.equal(bySlot.get(2)!.outcome.status, "completed", "an approved irreversible call is dispatched")
  assert.equal(bySlot.get(3)!.outcome.status, "completed")
  assert.match(String(noted(history, bySlot.get(4))), /budget of calls is spent/)
  assert.equal(performed, 2)
})

test("a called session's return is its caller's result, and its permissions and budget only narrow", async () => {
  const [tool, other] = [json({ tool: "tool" }), json({ tool: "other" })]
  const done = json({ done: true })
  let performed = 0
  const work = executor(async () => { performed++; return { status: "completed", value: done.address, blocks: [done] } })
  const [parentSelf, childSelf] = [json({ owner: "parent" }), json({ owner: "child" })]
  let parentResult: Outcome | undefined
  const parent = owner(input => {
    const [result] = results(input)
    if (result === undefined) return { outgoing: [{ call: childSelf.address, argument: input.argument }] }
    parentResult = result.outcome
    return { return: result.outcome.value! }
  })
  const child = owner(input => {
    const answered = results(input)
    if (input.last === undefined) return { outgoing: [{ call: tool.address, argument: input.argument }, { call: tool.address, argument: input.argument }] }
    return answered.length > 0 ? { return: done.address } : {}
  }, input => input.last === undefined || input.open.length === 0)
  const { history, control } = machine([[parentSelf, { owner: parent, wants: [] }], [childSelf, { owner: child, wants: [tool.address, other.address] }], [tool, { executor: work }], [other, { executor: work }]])
  const argument = json({ task: 1 })
  const root = control.open({ owner: parentSelf.address, argument: argument.address, permissions: new Permissions([childSelf.address, tool.address]), budget: new Budget({ calls: 2 }), blocks: [parentSelf, childSelf, argument, tool, other] })
  await control.settled()

  const [call] = lineResults(history, root)
  const childId = children(history, root)[0]!
  const origin = control.session(childId)!.origin
  assert.ok(origin.parent!.equals(call!.call), "the child session answers the parent's call")
  assert.deepEqual(origin.permissions.allowed().map(String), [tool.address.toString()], "the child receives only the part of its parent's permissions it wants and the parent holds")
  assert.deepEqual(origin.budget.toJson(), { calls: 1 }, "the child is born with what its parent has left")
  assert.equal(parentResult?.status, "completed")
  assert.ok(parentResult!.value!.equals(done.address), "the child's return is the result of the parent's call")
  assert.equal(performed, 1, "the child's second call passes its budget and is refused")
  assert.ok(control.session(root)!.closed)
})

test("a started session answers at once with its origin; stopping it ends it and its caller hears", async () => {
  const slowTool = json({ tool: "slow" })
  let signal: AbortSignal | undefined
  const slow = executor(invocation => { signal = invocation.signal; return never() })
  const [parentSelf, childSelf] = [json({ owner: "starter" }), json({ owner: "worker" })]
  const heard: Arrival[] = []
  let receipt: Outcome | undefined
  const starter = owner(input => {
    const [result] = results(input)
    if (input.last === undefined) return { outgoing: [{ call: childSelf.address, argument: input.argument, start: true }] }
    if (result !== undefined) receipt = result.outcome
    heard.push(...input.inbox.filter(arrival => arrival.kind === "message"))
    return {}
  })
  const worker = owner(input => input.last === undefined ? { outgoing: [{ call: slowTool.address, argument: input.argument }] } : {})
  const { history, control } = machine([[parentSelf, { owner: starter, wants: [] }], [childSelf, { owner: worker, wants: [slowTool.address] }], [slowTool, { executor: slow }]])
  const argument = json({ job: 1 })
  const root = control.open({ owner: parentSelf.address, argument: argument.address, permissions: new Permissions([childSelf.address, slowTool.address]), budget: new Budget({}), blocks: [parentSelf, childSelf, argument, slowTool] })
  await until(() => signal !== undefined && receipt !== undefined)

  const child = children(history, root)[0]!
  assert.ok(receipt!.value!.equals(child), "a started call's result is the child's origin")
  assert.ok(control.stop(child))
  assert.ok(!control.stop(child), "a closed session cannot be stopped again")
  await control.settled()
  assert.ok(signal!.aborted, "stopping a session cuts its calls")
  assert.ok(control.session(child)!.closed)
  assert.equal(heard.length, 1)
  const message = heard[0]!
  assert.ok(message.kind === "message" && message.source === `session:${child}`, "the ending reaches the caller from the child's own source")
  assert.equal(message.kind === "message" && (content(history, message.content) as { control: Json }).control, "stopped")
  assert.ok(!control.session(root)!.closed, "a started child's ending never ends its caller")
})

test("a deadline cuts a call and ends the session that answers it", async () => {
  const slowTool = json({ tool: "slow" })
  let signal: AbortSignal | undefined
  const slow = executor(invocation => { signal = invocation.signal; return never() })
  const [parentSelf, childSelf] = [json({ owner: "caller" }), json({ owner: "waiter" })]
  let outcome: Outcome | undefined
  const caller = owner(input => {
    const [arrived] = results(input)
    if (input.last === undefined) return { outgoing: [{ call: childSelf.address, argument: input.argument, timeout: 1000 }] }
    outcome = arrived?.outcome
    return {}
  })
  const waiter = owner(input => input.last === undefined ? { outgoing: [{ call: slowTool.address, argument: input.argument }] } : {})
  const { history, control, clock } = machine([[parentSelf, { owner: caller, wants: [] }], [childSelf, { owner: waiter, wants: [slowTool.address] }], [slowTool, { executor: slow }]])
  const argument = json({ wait: true })
  const root = control.open({ owner: parentSelf.address, argument: argument.address, permissions: new Permissions([childSelf.address, slowTool.address]), budget: new Budget({}), blocks: [parentSelf, childSelf, argument, slowTool] })
  await until(() => signal !== undefined)
  assert.equal(control.wakeAt, 1000, "the next deadline is derived from the history")
  const child = children(history, root)[0]!
  assert.equal(control.session(child)!.origin.deadline?.at, 1000, "the child's deadline is its call's")

  clock.advance(1000)
  await control.settled()
  assert.equal(outcome?.status, "timed_out")
  assert.ok(control.session(child)!.closed)
  assert.ok(signal!.aborted)
  assert.equal(control.wakeAt, undefined)
})

test("an owner that fails ends its session with an error its caller hears, and control keeps running", async () => {
  const [parentSelf, childSelf] = [json({ owner: "caller" }), json({ owner: "broken" })]
  let outcome: Outcome | undefined
  const caller = owner(input => {
    if (input.last === undefined) return { outgoing: [{ call: childSelf.address, argument: input.argument }] }
    outcome = results(input)[0]?.outcome
    return {}
  })
  const broken = owner(() => { throw new Error("boom") })
  const { history, control, errors } = machine([[parentSelf, { owner: caller, wants: [] }], [childSelf, { owner: broken, wants: [] }]])
  const argument = json({ n: 1 })
  control.open({ owner: parentSelf.address, argument: argument.address, permissions: new Permissions([childSelf.address]), budget: new Budget({}), blocks: [parentSelf, childSelf, argument] })
  await control.settled()
  assert.equal(outcome?.status, "failed")
  assert.match(String((content(history, outcome!.value) as { control: Json }).control), /the owner failed: boom/)
  assert.match(String(errors[0]), /boom/)
})

test("recovery is not a mode: reopened, an at-least-once call is performed again under its key and an at-most-once call gets unknown", async () => {
  const [again, once] = [json({ tool: "again" }), json({ tool: "once" })]
  const first: string[] = []
  const hanging = (delivery: Executor["delivery"]): Executor => executor(invocation => { first.push(invocation.call.toString()); return never() }, { delivery, effect: "reversible" })
  const self = json({ owner: "both" })
  let seen: Array<[number, string]> = []
  const both = owner(input => {
    if (input.last === undefined) return { outgoing: [{ call: again.address, argument: input.argument }, { call: once.address, argument: input.argument }] }
    seen = [...seen, ...results(input).map(outcome => [outcome.call.slot, outcome.outcome.status] as [number, string])]
    return {}
  })
  const callees = (executors: readonly [Executor, Executor]): Array<readonly [Block, Callee]> => [[self, { owner: both, wants: [] }], [again, { executor: executors[0] }], [once, { executor: executors[1] }]]
  const before = machine(callees([hanging("at-least-once"), hanging("at-most-once")]))
  const argument = json({ n: 1 })
  const session = before.control.open({ owner: self.address, argument: argument.address, permissions: new Permissions([again.address, once.address]), budget: new Budget({}), blocks: [self, argument, again, once] })
  await until(() => first.length === 2)
  before.control.close()

  const retried: string[] = []
  const done = json({ done: true })
  const after = machine(callees([
    executor(async invocation => { retried.push(invocation.call.toString()); return { status: "completed", value: done.address, blocks: [done] } }, { delivery: "at-least-once", effect: "reversible" }),
    executor(async invocation => { retried.push(invocation.call.toString()); return { status: "completed", value: done.address, blocks: [done] } }, { delivery: "at-most-once", effect: "reversible" }),
  ]), { store: before.store, clock: before.clock })
  await after.control.settled()
  assert.deepEqual(retried, [first[0]], "only the at-least-once call is performed again, under the same key")
  assert.deepEqual(seen.sort(), [[0, "completed"], [1, "unknown"]])
  assert.ok(after.control.session(session) !== undefined)
})

test("control stamps sources: content cannot claim control's or a session's", async () => {
  const self = json({ owner: "listener" })
  const heard: string[] = []
  const listener = owner(input => {
    heard.push(...input.inbox.flatMap(arrival => arrival.kind === "message" ? [arrival.source] : []))
    return {}
  })
  const { control } = machine([[self, { owner: listener, wants: [] }]])
  const argument = json({ n: 1 })
  const session = control.open({ owner: self.address, argument: argument.address, permissions: new Permissions([]), budget: new Budget({}), blocks: [self, argument] })
  await control.settled()
  assert.throws(() => control.deliver(session, argument.address, "control:stop"), /reserved/)
  assert.throws(() => control.deliver(session, argument.address, `session:${session}`), /reserved/)
  assert.throws(() => control.deliver(session, json({ absent: true }).address, "chat"), /stands nowhere/)
  control.deliver(session, argument.address, "chat")
  await control.settled()
  assert.deepEqual(heard, ["chat"])
  assert.ok(!control.session(session)!.closed)
})
