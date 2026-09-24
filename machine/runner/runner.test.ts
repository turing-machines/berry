import assert from "node:assert/strict"
import { test } from "node:test"
import { MemoryStore } from "../../adapters/stores/memory.ts"
import { Address } from "../history/address.ts"
import { Block } from "../history/block.ts"
import { canonicalBytes, parseCanonical, type Json } from "../history/canonical.ts"
import { History } from "../history/history.ts"
import { Budget } from "./budget.ts"
import { CallId } from "./call-id.ts"
import { Runner } from "./runner.ts"
import { Deadline } from "./deadline.ts"
import { decodeEvent, eventBlock, type Event, type Result } from "./events.ts"
import { Permissions } from "./permissions.ts"
import { Outcome } from "./outcome.ts"
import type { Arrival, Callee, Clock, Handler, Call, Policy, CallOutput, StepInput, StepOutput } from "./ports.ts"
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
  for (let step = 0; step < 200 && !holds(); step++) await new Promise(resolve => setImmediate(resolve))
  assert.ok(holds(), "the condition never held")
}

const results = (input: StepInput): Array<Extract<Arrival, { kind: "result" }>> => input.inbox.filter((arrival): arrival is Extract<Arrival, { kind: "result" }> => arrival.kind === "result")

const policy = (step: (input: StepInput) => StepOutput, ready: (input: StepInput) => boolean = () => true): Policy => ({ ready, step })

const handler = (handle: (call: Call) => Promise<CallOutput>, shape: Partial<Pick<Handler, "readOnly" | "destructive" | "idempotent">> = {}): Handler =>
  ({ readOnly: shape.readOnly ?? true, destructive: shape.destructive ?? false, idempotent: shape.idempotent ?? true, handle })

const never = (): Promise<CallOutput> => new Promise(() => {})

type Machine = Readonly<{ store: MemoryStore; history: History; runner: Runner; clock: ManualClock; errors: unknown[] }>

const machine = (callees: ReadonlyArray<readonly [Block, Callee]>, reuse?: Readonly<{ store: MemoryStore; clock: ManualClock }>): Machine => {
  const store = reuse?.store ?? new MemoryStore()
  const clock = reuse?.clock ?? new ManualClock()
  const history = History.open(store)
  const table = new Map(callees.map(([block, callee]) => [block.address.toString(), callee]))
  const errors: unknown[] = []
  const runner = Runner.open({ history, components: { resolve: target => table.get(target.toString()) }, clock, onError: error => errors.push(error) })
  return { store, history, runner, clock, errors }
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

const noted = (history: History, outcome: Result | undefined): Json => (content(history, outcome?.outcome.value) as { runner: Json }).runner

test("values: call ids, permissions, budgets and deadlines keep their laws", () => {
  const step = json({ step: "x" }).address
  const id = new CallId(step, 3)
  assert.ok(CallId.parse(id.toString()).equals(id))
  assert.throws(() => CallId.parse(`${step}:-1`), /invalid call id/)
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
  const policy = json({ policy: "o" })
  const argument = json({ argument: 1 })
  const origin = eventBlock({ kind: "origin", policy: policy.address, argument: argument.address, permissions: new Permissions([policy.address]), budget: new Budget({ calls: 1 }), deadline: new Deadline(10), parent: undefined })
  assert.ok(eventBlock(decodeEvent(origin)).equals(origin))
  const message = eventBlock({ kind: "message", session: origin.address, previous: origin.address, content: argument.address, source: "chat" })
  const decoded = decodeEvent(message)
  assert.equal(decoded.kind === "message" && decoded.source, "chat")
  const forged = new Block(canonicalBytes({ message: { session: origin.address.toString(), previous: origin.address.toString(), content: argument.address.toString(), source: 7 } }), message.edges)
  assert.throws(() => decodeEvent(forged), /canonical encoding/)
  assert.throws(() => decodeEvent(json({ step: {}, outcome: {} })), /not an event/)
})

test("a step calls a handler, the result lands on the caller's line, and a return ends the session", async () => {
  const tool = json({ tool: "lookup" })
  const answer = json({ answer: 42 })
  const keys: string[] = []
  const lookup = handler(async call => {
    keys.push(call.id.toString())
    return { status: "completed", value: answer.address, blocks: [answer], usage: { tokens: 7 } }
  })
  const self = json({ policy: "asker" })
  const seen: StepInput[] = []
  const asker = policy(input => {
    seen.push(input)
    const [result] = results(input)
    return result === undefined ? { outgoing: [{ call: tool.address, argument: input.argument }] } : { return: result.outcome.value! }
  })
  const { history, runner } = machine([[self, { policy: asker, wants: [] }], [tool, { handler: lookup }]])
  const question = json({ question: "?" })
  const session = runner.open({ policy: self.address, argument: question.address, permissions: new Permissions([tool.address]), budget: new Budget({}), blocks: [self, question, tool] })
  assert.ok(runner.open({ policy: self.address, argument: question.address, permissions: new Permissions([tool.address]), budget: new Budget({}) }).equals(session), "opening is idempotent")
  await runner.settled()

  assert.deepEqual(line(history, session).map(event => event.kind), ["origin", "step", "result", "step"])
  const [first, second] = seen
  assert.equal(keys.length, 1)
  assert.equal(keys[0], new CallId(second!.last!, 0).toString(), "the handler's key is the call's identity")
  assert.equal(first!.inbox.length, 0)
  assert.ok(runner.session(session)!.closed)
  assert.deepEqual(runner.session(session)!.spent, { calls: 1, tokens: 7 })
  assert.ok(runner.idle)
  assert.throws(() => runner.deliver(session, question.address, "chat"), /not open/)
})

test("every call has exactly one result: a cut call's late answer is recorded and never delivered", async () => {
  const [reader, writer] = [json({ tool: "reader" }), json({ tool: "writer" })]
  const pending: Array<{ call: Call; resolve: (output: CallOutput) => void }> = []
  const slow = (readOnly: boolean): Handler => handler(call => new Promise(resolve => pending.push({ call, resolve })), { readOnly })
  const self = json({ policy: "impatient" })
  const inboxes: Arrival[][] = []
  const impatient = policy(input => {
    inboxes.push([...input.inbox])
    return input.last === undefined ? { outgoing: [{ call: reader.address, argument: input.argument }, { call: writer.address, argument: input.argument }] } : {}
  })
  const { history, runner } = machine([[self, { policy: impatient, wants: [] }], [reader, { handler: slow(true) }], [writer, { handler: slow(false) }]])
  const argument = json({ go: true })
  const session = runner.open({ policy: self.address, argument: argument.address, permissions: new Permissions([reader.address, writer.address]), budget: new Budget({}), blocks: [self, argument, reader, writer] })
  await until(() => pending.length === 2)

  const [read, write] = pending as [typeof pending[number], typeof pending[number]]
  assert.ok(runner.cancel(read.call.id))
  assert.ok(runner.cancel(write.call.id))
  assert.ok(!runner.cancel(read.call.id), "a settled call cannot be cut again")
  assert.ok(read.call.signal.aborted && write.call.signal.aborted)
  const late = json({ late: true })
  read.resolve({ status: "completed", value: late.address, blocks: [late] })
  await runner.settled()

  const recorded = lineResults(history, session)
  assert.deepEqual(recorded.map(result => [result.outcome.status, result.late]), [["cancelled", false], ["unknown", false], ["completed", true]], "a write already under way may have happened, so its honest outcome is unknown")
  const delivered = inboxes.flat().filter(arrival => arrival.kind === "result")
  assert.equal(delivered.length, 2, "the late answer never reaches the policy")
})

test("admission refuses what the permissions do not allow, an unapproved destructive call and a spent budget", async () => {
  const [open, hidden, send, sendApproved] = ["open", "hidden", "send", "send-approved"].map(name => json({ tool: name })) as [Block, Block, Block, Block]
  let performed = 0
  const count = handler(async () => { performed++; return { status: "completed", value: open.address } })
  const destructive = handler(async () => { performed++; return { status: "completed", value: open.address } }, { readOnly: false, destructive: true, idempotent: false })
  const self = json({ policy: "greedy" })
  const greedy = policy(input => input.last === undefined
    ? { outgoing: [hidden, send, sendApproved, open, open].map(target => ({ call: target.address, argument: input.argument })) }
    : {})
  const { history, runner } = machine([[self, { policy: greedy, wants: [] }], [open, { handler: count }], [hidden, { handler: count }], [send, { handler: destructive }], [sendApproved, { handler: destructive }]])
  const argument = json({ n: 1 })
  const session = runner.open({ policy: self.address, argument: argument.address, permissions: new Permissions([open.address, send.address, sendApproved.address], [sendApproved.address]), budget: new Budget({ calls: 2 }), blocks: [self, argument, open, hidden, send, sendApproved] })
  await runner.settled()

  const bySlot = new Map(lineResults(history, session).map(outcome => [outcome.call.slot, outcome]))
  assert.match(String(noted(history, bySlot.get(0))), /permissions do not allow/)
  assert.match(String(noted(history, bySlot.get(1))), /destructive call needs an approval/)
  assert.equal(bySlot.get(2)!.outcome.status, "completed", "an approved destructive call is dispatched")
  assert.equal(bySlot.get(3)!.outcome.status, "completed")
  assert.match(String(noted(history, bySlot.get(4))), /budget of calls is spent/)
  assert.equal(performed, 2)
})

test("a called session's return is its caller's result, and its permissions and budget only narrow", async () => {
  const [tool, other] = [json({ tool: "tool" }), json({ tool: "other" })]
  const done = json({ done: true })
  let performed = 0
  const work = handler(async () => { performed++; return { status: "completed", value: done.address, blocks: [done] } })
  const [parentSelf, childSelf] = [json({ policy: "parent" }), json({ policy: "child" })]
  let parentResult: Outcome | undefined
  const parent = policy(input => {
    const [result] = results(input)
    if (result === undefined) return { outgoing: [{ call: childSelf.address, argument: input.argument }] }
    parentResult = result.outcome
    return { return: result.outcome.value! }
  })
  const child = policy(input => {
    const answered = results(input)
    if (input.last === undefined) return { outgoing: [{ call: tool.address, argument: input.argument }, { call: tool.address, argument: input.argument }] }
    return answered.length > 0 ? { return: done.address } : {}
  }, input => input.last === undefined || input.open.length === 0)
  const { history, runner } = machine([[parentSelf, { policy: parent, wants: [] }], [childSelf, { policy: child, wants: [tool.address, other.address] }], [tool, { handler: work }], [other, { handler: work }]])
  const argument = json({ task: 1 })
  const root = runner.open({ policy: parentSelf.address, argument: argument.address, permissions: new Permissions([childSelf.address, tool.address]), budget: new Budget({ calls: 2 }), blocks: [parentSelf, childSelf, argument, tool, other] })
  await runner.settled()

  const [call] = lineResults(history, root)
  const childId = children(history, root)[0]!
  const origin = runner.session(childId)!.origin
  assert.ok(origin.parent!.equals(call!.call), "the child session answers the parent's call")
  assert.deepEqual(origin.permissions.allowed().map(String), [tool.address.toString()], "the child receives only the part of its parent's permissions it wants and the parent holds")
  assert.deepEqual(origin.budget.toJson(), { calls: 1 }, "the child is born with what its parent has left")
  assert.equal(parentResult?.status, "completed")
  assert.ok(parentResult!.value!.equals(done.address), "the child's return is the result of the parent's call")
  assert.equal(performed, 1, "the child's second call passes its budget and is refused")
  assert.ok(runner.session(root)!.closed)
})

test("a started session answers at once with its origin; stopping it ends it and its caller hears", async () => {
  const slowTool = json({ tool: "slow" })
  let signal: AbortSignal | undefined
  const slow = handler(call => { signal = call.signal; return never() })
  const [parentSelf, childSelf] = [json({ policy: "starter" }), json({ policy: "worker" })]
  const heard: Arrival[] = []
  let receipt: Outcome | undefined
  const starter = policy(input => {
    const [result] = results(input)
    if (input.last === undefined) return { outgoing: [{ call: childSelf.address, argument: input.argument, start: true }] }
    if (result !== undefined) receipt = result.outcome
    heard.push(...input.inbox.filter(arrival => arrival.kind === "message"))
    return {}
  })
  const worker = policy(input => input.last === undefined ? { outgoing: [{ call: slowTool.address, argument: input.argument }] } : {})
  const { history, runner } = machine([[parentSelf, { policy: starter, wants: [] }], [childSelf, { policy: worker, wants: [slowTool.address] }], [slowTool, { handler: slow }]])
  const argument = json({ job: 1 })
  const root = runner.open({ policy: parentSelf.address, argument: argument.address, permissions: new Permissions([childSelf.address, slowTool.address]), budget: new Budget({}), blocks: [parentSelf, childSelf, argument, slowTool] })
  await until(() => signal !== undefined && receipt !== undefined)

  const child = children(history, root)[0]!
  assert.ok(receipt!.value!.equals(child), "a started call's result is the child's origin")
  assert.ok(runner.stop(child))
  assert.ok(!runner.stop(child), "a closed session cannot be stopped again")
  await runner.settled()
  assert.ok(signal!.aborted, "stopping a session cuts its calls")
  assert.ok(runner.session(child)!.closed)
  assert.equal(heard.length, 1)
  const message = heard[0]!
  assert.ok(message.kind === "message" && message.source === `session:${child}`, "the ending reaches the caller from the child's own source")
  assert.equal(message.kind === "message" && (content(history, message.content) as { runner: Json }).runner, "stopped")
  assert.ok(!runner.session(root)!.closed, "a started child's ending never ends its caller")
})

test("a deadline cuts a call and ends the session that answers it", async () => {
  const slowTool = json({ tool: "slow" })
  let signal: AbortSignal | undefined
  const slow = handler(call => { signal = call.signal; return never() })
  const [parentSelf, childSelf] = [json({ policy: "caller" }), json({ policy: "waiter" })]
  let outcome: Outcome | undefined
  const caller = policy(input => {
    const [arrived] = results(input)
    if (input.last === undefined) return { outgoing: [{ call: childSelf.address, argument: input.argument, timeout: 1000 }] }
    outcome = arrived?.outcome
    return {}
  })
  const waiter = policy(input => input.last === undefined ? { outgoing: [{ call: slowTool.address, argument: input.argument }] } : {})
  const { history, runner, clock } = machine([[parentSelf, { policy: caller, wants: [] }], [childSelf, { policy: waiter, wants: [slowTool.address] }], [slowTool, { handler: slow }]])
  const argument = json({ wait: true })
  const root = runner.open({ policy: parentSelf.address, argument: argument.address, permissions: new Permissions([childSelf.address, slowTool.address]), budget: new Budget({}), blocks: [parentSelf, childSelf, argument, slowTool] })
  await until(() => signal !== undefined)
  assert.equal(runner.wakeAt, 1000, "the next deadline is derived from the history")
  const child = children(history, root)[0]!
  assert.equal(runner.session(child)!.origin.deadline?.at, 1000, "the child's deadline is its call's")

  clock.advance(1000)
  await runner.settled()
  assert.equal(outcome?.status, "timed_out")
  assert.ok(runner.session(child)!.closed)
  assert.ok(signal!.aborted)
  assert.equal(runner.wakeAt, undefined)
})

test("a policy that fails ends its session with an error its caller hears, and the runner keeps running", async () => {
  const [parentSelf, childSelf] = [json({ policy: "caller" }), json({ policy: "broken" })]
  let outcome: Outcome | undefined
  const caller = policy(input => {
    if (input.last === undefined) return { outgoing: [{ call: childSelf.address, argument: input.argument }] }
    outcome = results(input)[0]?.outcome
    return {}
  })
  const broken = policy(() => { throw new Error("boom") })
  const { history, runner, errors } = machine([[parentSelf, { policy: caller, wants: [] }], [childSelf, { policy: broken, wants: [] }]])
  const argument = json({ n: 1 })
  runner.open({ policy: parentSelf.address, argument: argument.address, permissions: new Permissions([childSelf.address]), budget: new Budget({}), blocks: [parentSelf, childSelf, argument] })
  await runner.settled()
  assert.equal(outcome?.status, "failed")
  assert.match(String((content(history, outcome!.value) as { runner: Json }).runner), /the policy failed: boom/)
  assert.match(String(errors[0]), /boom/)
})

test("recovery is not a mode: reopened, an idempotent call is performed again under its key and any other gets unknown", async () => {
  const [again, once] = [json({ tool: "again" }), json({ tool: "once" })]
  const first: string[] = []
  const hanging = (idempotent: boolean): Handler => handler(call => { first.push(call.id.toString()); return never() }, { readOnly: false, idempotent })
  const self = json({ policy: "both" })
  let seen: Array<[number, string]> = []
  const both = policy(input => {
    if (input.last === undefined) return { outgoing: [{ call: again.address, argument: input.argument }, { call: once.address, argument: input.argument }] }
    seen = [...seen, ...results(input).map(result => [result.call.slot, result.outcome.status] as [number, string])]
    return {}
  })
  const callees = (handlers: readonly [Handler, Handler]): Array<readonly [Block, Callee]> => [[self, { policy: both, wants: [] }], [again, { handler: handlers[0] }], [once, { handler: handlers[1] }]]
  const before = machine(callees([hanging(true), hanging(false)]))
  const argument = json({ n: 1 })
  const session = before.runner.open({ policy: self.address, argument: argument.address, permissions: new Permissions([again.address, once.address]), budget: new Budget({}), blocks: [self, argument, again, once] })
  await until(() => first.length === 2)
  before.runner.close()

  const retried: string[] = []
  const done = json({ done: true })
  const after = machine(callees([
    handler(async call => { retried.push(call.id.toString()); return { status: "completed", value: done.address, blocks: [done] } }, { readOnly: false, idempotent: true }),
    handler(async call => { retried.push(call.id.toString()); return { status: "completed", value: done.address, blocks: [done] } }, { readOnly: false, idempotent: false }),
  ]), { store: before.store, clock: before.clock })
  await after.runner.settled()
  assert.deepEqual(retried, [first[0]], "only the at-least-once call is performed again, under the same key")
  assert.deepEqual(seen.sort(), [[0, "completed"], [1, "unknown"]])
  assert.ok(after.runner.session(session) !== undefined)
})

test("runner stamps sources: content cannot claim runner's or a session's", async () => {
  const self = json({ policy: "listener" })
  const heard: string[] = []
  const listener = policy(input => {
    heard.push(...input.inbox.flatMap(arrival => arrival.kind === "message" ? [arrival.source] : []))
    return {}
  })
  const { runner } = machine([[self, { policy: listener, wants: [] }]])
  const argument = json({ n: 1 })
  const session = runner.open({ policy: self.address, argument: argument.address, permissions: new Permissions([]), budget: new Budget({}), blocks: [self, argument] })
  await runner.settled()
  assert.throws(() => runner.deliver(session, argument.address, "runner:stop"), /reserved/)
  assert.throws(() => runner.deliver(session, argument.address, `session:${session}`), /reserved/)
  assert.throws(() => runner.deliver(session, json({ absent: true }).address, "chat"), /stands nowhere/)
  runner.deliver(session, argument.address, "chat")
  await runner.settled()
  assert.deepEqual(heard, ["chat"])
  assert.ok(!runner.session(session)!.closed)
})
