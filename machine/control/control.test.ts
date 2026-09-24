import assert from "node:assert/strict"
import { test } from "node:test"
import { MemoryStore } from "../../adapters/stores/memory.ts"
import { Address } from "../record/address.ts"
import { Block } from "../record/block.ts"
import { canonicalBytes, parseCanonical, type Json } from "../record/canonical.ts"
import { Record } from "../record/record.ts"
import { Budget } from "./budget.ts"
import { CallId } from "./call-id.ts"
import { Control } from "./control.ts"
import { Deadline } from "./deadline.ts"
import { decodeEvent, eventBlock, type Event, type Fate } from "./events.ts"
import { Grant } from "./grant.ts"
import { Outcome } from "./outcome.ts"
import type { Arrival, Callee, Clock, Executor, Invocation, Owner, Performed, TurnInput, TurnOutput } from "./ports.ts"
import { sessionHead } from "./sessions.ts"

const json = (value: Json, edges: Address[] = []): Block => new Block(canonicalBytes(value), edges)
const content = (record: Record, address: Address | undefined): Json => parseCanonical(record.get(address!)!.data())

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

const fates = (input: TurnInput): Array<Extract<Arrival, { kind: "fate" }>> => input.inbox.filter((arrival): arrival is Extract<Arrival, { kind: "fate" }> => arrival.kind === "fate")

const owner = (turn: (input: TurnInput) => TurnOutput, ready: (input: TurnInput) => boolean = () => true): Owner => ({ ready, turn })

const executor = (perform: (invocation: Invocation) => Promise<Performed>, shape: Partial<Pick<Executor, "delivery" | "effect">> = {}): Executor =>
  ({ delivery: shape.delivery ?? "at-least-once", effect: shape.effect ?? "read", perform })

const never = (): Promise<Performed> => new Promise(() => {})

type Machine = Readonly<{ store: MemoryStore; record: Record; control: Control; clock: ManualClock; errors: unknown[] }>

const machine = (callees: ReadonlyArray<readonly [Block, Callee]>, reuse?: Readonly<{ store: MemoryStore; clock: ManualClock }>): Machine => {
  const store = reuse?.store ?? new MemoryStore()
  const clock = reuse?.clock ?? new ManualClock()
  const record = Record.open(store)
  const table = new Map(callees.map(([block, callee]) => [block.address.toString(), callee]))
  const errors: unknown[] = []
  const control = Control.open({ record, components: { resolve: target => table.get(target.toString()) }, clock, onError: error => errors.push(error) })
  return { store, record, control, clock, errors }
}

/** A session's line, oldest event first. */
const line = (record: Record, session: Address): Event[] => {
  const events: Event[] = []
  for (let at: Address | undefined = record.head(sessionHead(session)); at !== undefined;) {
    const event = decodeEvent(record.get(at)!)
    events.push(event)
    at = event.kind === "origin" ? undefined : event.previous
  }
  return events.reverse()
}
const lineFates = (record: Record, session: Address): Fate[] => line(record, session).filter((event): event is Fate => event.kind === "fate")

/** The sessions other than `root`, by their heads. */
const children = (record: Record, root: Address): Address[] =>
  [...record.heads().keys()].filter(name => name.startsWith("session/")).map(name => Address.parse(name.slice("session/".length))).filter(id => !id.equals(root))

const noted = (record: Record, fate: Fate | undefined): Json => (content(record, fate?.outcome.value) as { control: Json }).control

test("values: call ids, grants, budgets and deadlines keep their laws", () => {
  const turn = json({ turn: "x" }).address
  const id = new CallId(turn, 3)
  assert.ok(CallId.parse(id.toString()).equals(id))
  assert.throws(() => CallId.parse(`${turn}:-1`), /invalid call id/)
  assert.throws(() => new Outcome("result", undefined), /carries a value/)

  const [a, b, c] = ["a", "b", "c"].map(name => json({ contract: name }).address) as [Address, Address, Address]
  const grant = new Grant([a, b], [b])
  const child = grant.narrow([b, c])
  assert.deepEqual(child.targets().map(String), [b.toString()], "a child never receives what its parent lacks")
  assert.ok(child.approves(b))
  assert.throws(() => new Grant([a], [b]), /does not grant/)
  assert.deepEqual(Grant.fromJson(grant.toJson()).toJson(), grant.toJson())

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
  const origin = eventBlock({ kind: "origin", owner: owner.address, argument: argument.address, grant: new Grant([owner.address]), budget: new Budget({ calls: 1 }), deadline: new Deadline(10), parent: undefined })
  assert.ok(eventBlock(decodeEvent(origin)).equals(origin))
  const message = eventBlock({ kind: "message", session: origin.address, previous: origin.address, content: argument.address, source: "chat" })
  const decoded = decodeEvent(message)
  assert.equal(decoded.kind === "message" && decoded.source, "chat")
  const forged = new Block(canonicalBytes({ message: { session: origin.address.toString(), previous: origin.address.toString(), content: argument.address.toString(), source: 7 } }), message.edges)
  assert.throws(() => decodeEvent(forged), /canonical encoding/)
  assert.throws(() => decodeEvent(json({ turn: {}, fate: {} })), /not an event/)
})

test("a turn calls an executor, the fate lands on the caller's line, and a return ends the session", async () => {
  const tool = json({ contract: "lookup" })
  const answer = json({ answer: 42 })
  const keys: string[] = []
  const lookup = executor(async invocation => {
    keys.push(invocation.call.toString())
    return { outcome: "result", value: answer.address, blocks: [answer], usage: { tokens: 7 } }
  })
  const self = json({ owner: "asker" })
  const seen: TurnInput[] = []
  const asker = owner(input => {
    seen.push(input)
    const [fate] = fates(input)
    return fate === undefined ? { outgoing: [{ call: tool.address, argument: input.argument }] } : { return: fate.outcome.value! }
  })
  const { record, control } = machine([[self, { owner: asker, wants: [] }], [tool, { executor: lookup }]])
  const question = json({ question: "?" })
  const session = control.open({ owner: self.address, argument: question.address, grant: new Grant([tool.address]), budget: new Budget({}), blocks: [self, question, tool] })
  assert.ok(control.open({ owner: self.address, argument: question.address, grant: new Grant([tool.address]), budget: new Budget({}) }).equals(session), "opening is idempotent")
  await control.settled()

  assert.deepEqual(line(record, session).map(event => event.kind), ["origin", "turn", "fate", "turn"])
  const [first, second] = seen
  assert.equal(keys.length, 1)
  assert.equal(keys[0], new CallId(second!.last!, 0).toString(), "the executor's key is the call's identity")
  assert.equal(first!.inbox.length, 0)
  assert.ok(control.session(session)!.closed)
  assert.deepEqual(control.session(session)!.spent, { calls: 1, tokens: 7 })
  assert.ok(control.idle)
  assert.throws(() => control.deliver(session, question.address, "chat"), /not open/)
})

test("every call has exactly one fate: a cut call's late answer is recorded and never delivered", async () => {
  const [reader, writer] = [json({ contract: "reader" }), json({ contract: "writer" })]
  const pending: Array<{ invocation: Invocation; resolve: (performed: Performed) => void }> = []
  const slow = (effect: Executor["effect"]): Executor => executor(invocation => new Promise(resolve => pending.push({ invocation, resolve })), { effect })
  const self = json({ owner: "impatient" })
  const inboxes: Arrival[][] = []
  const impatient = owner(input => {
    inboxes.push([...input.inbox])
    return input.last === undefined ? { outgoing: [{ call: reader.address, argument: input.argument }, { call: writer.address, argument: input.argument }] } : {}
  })
  const { record, control } = machine([[self, { owner: impatient, wants: [] }], [reader, { executor: slow("read") }], [writer, { executor: slow("reversible") }]])
  const argument = json({ go: true })
  const session = control.open({ owner: self.address, argument: argument.address, grant: new Grant([reader.address, writer.address]), budget: new Budget({}), blocks: [self, argument, reader, writer] })
  await until(() => pending.length === 2)

  const [read, write] = pending as [typeof pending[number], typeof pending[number]]
  assert.ok(control.cancel(read.invocation.call))
  assert.ok(control.cancel(write.invocation.call))
  assert.ok(!control.cancel(read.invocation.call), "a settled call cannot be cut again")
  assert.ok(read.invocation.signal.aborted && write.invocation.signal.aborted)
  const late = json({ late: true })
  read.resolve({ outcome: "result", value: late.address, blocks: [late] })
  await control.settled()

  const recorded = lineFates(record, session)
  assert.deepEqual(recorded.map(fate => [fate.outcome.kind, fate.late]), [["cancelled", false], ["unknown", false], ["result", true]], "a write already under way may have happened, so its honest fate is unknown")
  const delivered = inboxes.flat().filter(arrival => arrival.kind === "fate")
  assert.equal(delivered.length, 2, "the late answer never reaches the owner")
})

test("admission refuses what the grant does not reach, an unapproved irreversible effect and a spent budget", async () => {
  const [open, hidden, send, sendApproved] = ["open", "hidden", "send", "send-approved"].map(name => json({ contract: name })) as [Block, Block, Block, Block]
  let performed = 0
  const count = executor(async () => { performed++; return { outcome: "result", value: open.address } })
  const irreversible = executor(async () => { performed++; return { outcome: "result", value: open.address } }, { delivery: "at-most-once", effect: "irreversible" })
  const self = json({ owner: "greedy" })
  const greedy = owner(input => input.last === undefined
    ? { outgoing: [hidden, send, sendApproved, open, open].map(target => ({ call: target.address, argument: input.argument })) }
    : {})
  const { record, control } = machine([[self, { owner: greedy, wants: [] }], [open, { executor: count }], [hidden, { executor: count }], [send, { executor: irreversible }], [sendApproved, { executor: irreversible }]])
  const argument = json({ n: 1 })
  const session = control.open({ owner: self.address, argument: argument.address, grant: new Grant([open.address, send.address, sendApproved.address], [sendApproved.address]), budget: new Budget({ calls: 2 }), blocks: [self, argument, open, hidden, send, sendApproved] })
  await control.settled()

  const bySlot = new Map(lineFates(record, session).map(fate => [fate.call.slot, fate]))
  assert.match(String(noted(record, bySlot.get(0))), /grant does not reach/)
  assert.match(String(noted(record, bySlot.get(1))), /irreversible effect needs an approval/)
  assert.equal(bySlot.get(2)!.outcome.kind, "result", "an approved irreversible call is dispatched")
  assert.equal(bySlot.get(3)!.outcome.kind, "result")
  assert.match(String(noted(record, bySlot.get(4))), /budget of calls is spent/)
  assert.equal(performed, 2)
})

test("a called session's return is its caller's fate, and its grant and budget only narrow", async () => {
  const [tool, other] = [json({ contract: "tool" }), json({ contract: "other" })]
  const done = json({ done: true })
  let performed = 0
  const work = executor(async () => { performed++; return { outcome: "result", value: done.address, blocks: [done] } })
  const [parentSelf, childSelf] = [json({ owner: "parent" }), json({ owner: "child" })]
  let parentResult: Outcome | undefined
  const parent = owner(input => {
    const [fate] = fates(input)
    if (fate === undefined) return { outgoing: [{ call: childSelf.address, argument: input.argument }] }
    parentResult = fate.outcome
    return { return: fate.outcome.value! }
  })
  const child = owner(input => {
    const answered = fates(input)
    if (input.last === undefined) return { outgoing: [{ call: tool.address, argument: input.argument }, { call: tool.address, argument: input.argument }] }
    return answered.length > 0 ? { return: done.address } : {}
  }, input => input.last === undefined || input.open.length === 0)
  const { record, control } = machine([[parentSelf, { owner: parent, wants: [] }], [childSelf, { owner: child, wants: [tool.address, other.address] }], [tool, { executor: work }], [other, { executor: work }]])
  const argument = json({ task: 1 })
  const root = control.open({ owner: parentSelf.address, argument: argument.address, grant: new Grant([childSelf.address, tool.address]), budget: new Budget({ calls: 2 }), blocks: [parentSelf, childSelf, argument, tool, other] })
  await control.settled()

  const [call] = lineFates(record, root)
  const childId = children(record, root)[0]!
  const origin = control.session(childId)!.origin
  assert.ok(origin.parent!.equals(call!.call), "the child session answers the parent's call")
  assert.deepEqual(origin.grant.targets().map(String), [tool.address.toString()], "the child receives only the part of its parent's grant it wants and the parent holds")
  assert.deepEqual(origin.budget.toJson(), { calls: 1 }, "the child is born with what its parent has left")
  assert.equal(parentResult?.kind, "result")
  assert.ok(parentResult!.value!.equals(done.address), "the child's return is the fate of the parent's call")
  assert.equal(performed, 1, "the child's second call passes its budget and is refused")
  assert.ok(control.session(root)!.closed)
})

test("a started session answers at once with its origin; stopping it ends it and its caller hears", async () => {
  const slowTool = json({ contract: "slow" })
  let signal: AbortSignal | undefined
  const slow = executor(invocation => { signal = invocation.signal; return never() })
  const [parentSelf, childSelf] = [json({ owner: "starter" }), json({ owner: "worker" })]
  const heard: Arrival[] = []
  let receipt: Outcome | undefined
  const starter = owner(input => {
    const [fate] = fates(input)
    if (input.last === undefined) return { outgoing: [{ call: childSelf.address, argument: input.argument, start: true }] }
    if (fate !== undefined) receipt = fate.outcome
    heard.push(...input.inbox.filter(arrival => arrival.kind === "message"))
    return {}
  })
  const worker = owner(input => input.last === undefined ? { outgoing: [{ call: slowTool.address, argument: input.argument }] } : {})
  const { record, control } = machine([[parentSelf, { owner: starter, wants: [] }], [childSelf, { owner: worker, wants: [slowTool.address] }], [slowTool, { executor: slow }]])
  const argument = json({ job: 1 })
  const root = control.open({ owner: parentSelf.address, argument: argument.address, grant: new Grant([childSelf.address, slowTool.address]), budget: new Budget({}), blocks: [parentSelf, childSelf, argument, slowTool] })
  await until(() => signal !== undefined && receipt !== undefined)

  const child = children(record, root)[0]!
  assert.ok(receipt!.value!.equals(child), "a started call's fate is the child's origin")
  assert.ok(control.stop(child))
  assert.ok(!control.stop(child), "a closed session cannot be stopped again")
  await control.settled()
  assert.ok(signal!.aborted, "stopping a session cuts its calls")
  assert.ok(control.session(child)!.closed)
  assert.equal(heard.length, 1)
  const message = heard[0]!
  assert.ok(message.kind === "message" && message.source === `session:${child}`, "the ending reaches the caller from the child's own source")
  assert.equal(message.kind === "message" && (content(record, message.content) as { control: Json }).control, "stopped")
  assert.ok(!control.session(root)!.closed, "a started child's ending never ends its caller")
})

test("a deadline cuts a call and ends the session that answers it", async () => {
  const slowTool = json({ contract: "slow" })
  let signal: AbortSignal | undefined
  const slow = executor(invocation => { signal = invocation.signal; return never() })
  const [parentSelf, childSelf] = [json({ owner: "caller" }), json({ owner: "waiter" })]
  let fate: Outcome | undefined
  const caller = owner(input => {
    const [arrived] = fates(input)
    if (input.last === undefined) return { outgoing: [{ call: childSelf.address, argument: input.argument, timeout: 1000 }] }
    fate = arrived?.outcome
    return {}
  })
  const waiter = owner(input => input.last === undefined ? { outgoing: [{ call: slowTool.address, argument: input.argument }] } : {})
  const { record, control, clock } = machine([[parentSelf, { owner: caller, wants: [] }], [childSelf, { owner: waiter, wants: [slowTool.address] }], [slowTool, { executor: slow }]])
  const argument = json({ wait: true })
  const root = control.open({ owner: parentSelf.address, argument: argument.address, grant: new Grant([childSelf.address, slowTool.address]), budget: new Budget({}), blocks: [parentSelf, childSelf, argument, slowTool] })
  await until(() => signal !== undefined)
  assert.equal(control.wakeAt, 1000, "the next deadline is derived from the record")
  const child = children(record, root)[0]!
  assert.equal(control.session(child)!.origin.deadline?.at, 1000, "the child's deadline is its call's")

  clock.advance(1000)
  await control.settled()
  assert.equal(fate?.kind, "deadline")
  assert.ok(control.session(child)!.closed)
  assert.ok(signal!.aborted)
  assert.equal(control.wakeAt, undefined)
})

test("an owner that fails ends its session with an error its caller hears, and control keeps running", async () => {
  const [parentSelf, childSelf] = [json({ owner: "caller" }), json({ owner: "broken" })]
  let fate: Outcome | undefined
  const caller = owner(input => {
    if (input.last === undefined) return { outgoing: [{ call: childSelf.address, argument: input.argument }] }
    fate = fates(input)[0]?.outcome
    return {}
  })
  const broken = owner(() => { throw new Error("boom") })
  const { record, control, errors } = machine([[parentSelf, { owner: caller, wants: [] }], [childSelf, { owner: broken, wants: [] }]])
  const argument = json({ n: 1 })
  control.open({ owner: parentSelf.address, argument: argument.address, grant: new Grant([childSelf.address]), budget: new Budget({}), blocks: [parentSelf, childSelf, argument] })
  await control.settled()
  assert.equal(fate?.kind, "error")
  assert.match(String((content(record, fate!.value) as { control: Json }).control), /the owner failed: boom/)
  assert.match(String(errors[0]), /boom/)
})

test("recovery is not a mode: reopened, an at-least-once call is performed again under its key and an at-most-once call gets unknown", async () => {
  const [again, once] = [json({ contract: "again" }), json({ contract: "once" })]
  const first: string[] = []
  const hanging = (delivery: Executor["delivery"]): Executor => executor(invocation => { first.push(invocation.call.toString()); return never() }, { delivery, effect: "reversible" })
  const self = json({ owner: "both" })
  let seen: Array<[number, string]> = []
  const both = owner(input => {
    if (input.last === undefined) return { outgoing: [{ call: again.address, argument: input.argument }, { call: once.address, argument: input.argument }] }
    seen = [...seen, ...fates(input).map(fate => [fate.call.slot, fate.outcome.kind] as [number, string])]
    return {}
  })
  const callees = (executors: readonly [Executor, Executor]): Array<readonly [Block, Callee]> => [[self, { owner: both, wants: [] }], [again, { executor: executors[0] }], [once, { executor: executors[1] }]]
  const before = machine(callees([hanging("at-least-once"), hanging("at-most-once")]))
  const argument = json({ n: 1 })
  const session = before.control.open({ owner: self.address, argument: argument.address, grant: new Grant([again.address, once.address]), budget: new Budget({}), blocks: [self, argument, again, once] })
  await until(() => first.length === 2)
  before.control.close()

  const retried: string[] = []
  const done = json({ done: true })
  const after = machine(callees([
    executor(async invocation => { retried.push(invocation.call.toString()); return { outcome: "result", value: done.address, blocks: [done] } }, { delivery: "at-least-once", effect: "reversible" }),
    executor(async invocation => { retried.push(invocation.call.toString()); return { outcome: "result", value: done.address, blocks: [done] } }, { delivery: "at-most-once", effect: "reversible" }),
  ]), { store: before.store, clock: before.clock })
  await after.control.settled()
  assert.deepEqual(retried, [first[0]], "only the at-least-once call is performed again, under the same key")
  assert.deepEqual(seen.sort(), [[0, "result"], [1, "unknown"]])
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
  const session = control.open({ owner: self.address, argument: argument.address, grant: new Grant([]), budget: new Budget({}), blocks: [self, argument] })
  await control.settled()
  assert.throws(() => control.deliver(session, argument.address, "control:stop"), /reserved/)
  assert.throws(() => control.deliver(session, argument.address, `session:${session}`), /reserved/)
  assert.throws(() => control.deliver(session, json({ absent: true }).address, "chat"), /stands nowhere/)
  control.deliver(session, argument.address, "chat")
  await control.settled()
  assert.deepEqual(heard, ["chat"])
  assert.ok(!control.session(session)!.closed)
})
