import assert from "node:assert/strict"
import test from "node:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ModelCatalog } from "../adapters/models/model-catalog.ts"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { Completion, UNFINISHED_WORK_CAUSE, taskProcesses } from "../composition/completion.ts"
import { Composition } from "../composition/runtime.ts"
import { SESSIONS_VIA } from "../composition/assistant-delivery.ts"
import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { classifierQuestions, type Classifier, type Context, type Generation } from "../model.ts"
import { contextDescriptorData } from "../processor/context-descriptor.ts"
import { decodeContent } from "../processor/record.ts"
import { line } from "../processor/registers.ts"
import { sessionCalls } from "../processor/session-view.ts"
import { launched, parked, scenario, until, type Scenario, type Script, type Turn } from "../scripts/sessions-scenario.ts"
import { decodeJson, isJsonObject, type Json } from "../utils/json.ts"
import { parseJson } from "../utils/parse-json.cjs"
import { ABSENT_PAGE_CAUSE } from "../world/pages.ts"

const text = (message: Readonly<{ content: readonly Readonly<{ kind: string; text?: string }>[] }>): string => message.content.map(part => part.kind === "text" ? part.text ?? "" : "").join("")
/** The completion's answers as the classifier spells them. */
const answers = (covered: number, claimed: number, unfinished: number): Generation => ScriptedModel.say(JSON.stringify({ covered: { type: "noul", noul: covered }, claimed: { type: "noul", noul: claimed }, unfinished: { type: "noul", noul: unfinished } }))
const PASS = answers(0.95, 0.03, 0.02), CLAIMED = answers(0.9, 0.93, 0.05)
/** The ask a completion turn was handed: the facts, as the classifier reads them. */
const asked = (turn: Turn): Record<string, Json> => parseJson(turn.context.argument?.text ?? "{}") as Record<string, Json>
/** The model's door as the composition wires it (composition/runtime.ts): a task session's own line passes the gate
 * before its generation reaches the Processor. A scenario's task has no frame below its line, so the program's name
 * says whose line it is; the signal stands for the one the machine hands a generation and aborts on a Stop. */
const door = (f: () => Scenario, script: Script, signal?: AbortSignal): Script => async turn => {
  const generation = await script(turn), completion = f().completion
  return turn.name !== "task" || completion === undefined ? generation : completion.gate(turn.sessid, turn.context, generation, signal)
}
/** Whether a window holds the check's refusal: the rejection of a return, said by its code. */
const refused = (context: Context): boolean => context.messages.some(message => "rejection" in message && message.rejection === true && text(message).startsWith(`generation rejected: ${UNFINISHED_WORK_CAUSE}: `))
/** The check's refusals a line's record holds, each with its findings as data and the words it refused. */
const refusals = (f: Scenario, head: Address): readonly Readonly<{ findings: Record<string, Json>; words: string }>[] => line(f.memory, head).flatMap(({ event }) => event.kind !== "rejection" || event.cause !== UNFINISHED_WORK_CAUSE ? []
  : [{ findings: parseJson(event.reason.slice(UNFINISHED_WORK_CAUSE.length + 2)) as Record<string, Json>, words: decodeContent(f.memory.get(event.value!)!).map(part => part.kind === "text" ? part.text : "").join("") }])
const tasks = (f: Scenario) => f.world.sessions().slice(1).filter(session => f.sessions.kindOf(session.sessid) === "task")
/** The endings published on the chat line, as the machine values the line that asked reads. */
const endings = (f: Scenario): Record<string, Json>[] => f.world.compile().messages.flatMap(message => message.role === "user" && "source" in message && message.source === "machine" && message.origin?.via === SESSIONS_VIA
  ? message.content.flatMap(part => { if (part.kind !== "data") return []; const value = decodeJson(part.data); return isJsonObject(value) ? [value] : [] }) : [])
const chat = (f: () => Scenario, request: string) => (turn: Turn): Generation => launched(turn.context).length ? ScriptedModel.say("Underway") : f().launch(request)

test("a return the record bears out is admitted and delivered once, exactly as without a check, and the classifier read the facts of the task's line", { timeout: 10_000 }, async t => {
  let f!: Scenario
  const asks: Record<string, Json>[] = []
  let running: string | undefined
  f = await scenario(door(() => f, turn => {
    if (turn.name === "chat") return chat(() => f, "Put the Lisbon departures on a board")(turn)
    if (turn.name === "completion") { asks.push(asked(turn)); return PASS }
    const heard = JSON.stringify(turn.context.messages)
    if (!/Lisbon board/.test(heard)) return ScriptedModel.call("store", { value: { title: "Lisbon board", url: "https://example.com/lisbon" } })
    if (!/Only morning/.test(heard)) return parked
    // The last step fails, a send to a value that is no computation, and the return links what it stored, a file
    // that does not stand and a record that does.
    const stored = /\\"result\\":\{\\"address\\":\\"(sha256:[0-9a-f]+)\\"/.exec(heard)![1]!
    if (!/must name a frame or origin/.test(heard)) return ScriptedModel.call("send", { to: stored, value: "to no one" })
    return ScriptedModel.say(`Morning departures are on the [board](https://example.com/lisbon), notes in [the plan](notes/plan.md), the screen is [here](screen:${/"role":"tool","call":"[^"]+","address":"(sha256:[0-9a-f]{64})"/.exec(heard)![1]!}).`)
  }), { completion: { timeoutMs: 3000, stands: path => path === "notes/standing.md", living: () => running === undefined ? [] : [{ process: running, command: "npm run serve" }, { process: "elsewhere:0", command: "sleep 600" }] } })
  t.after(() => f.close())
  assert.ok(f.completion!.offered)
  await f.say("Put the Lisbon departures on a board")
  await until(() => f.world.sessionsView().some(session => session.name === "task" && session.made !== undefined && !session.busy))
  const task = f.world.sessionsView().find(session => session.name === "task")!
  // A process the task's own call started still runs; one another line started is none of its own.
  running = sessionCalls(f.memory, task.head)[0]!.id
  await f.world.acceptTo(task.sessid, [{ kind: "text", text: "Only morning departures" }])
  await until(() => f.delivered().length === 1)
  await f.settled()
  await f.sessions.deliver()
  assert.equal(f.delivered().length, 1, "delivered once")
  assert.match(text(f.delivered()[0]!), /^Morning departures are on the \[board\]/)
  assert.equal(endings(f)[0]!["unconfirmed"], undefined, "a passed ending is the ending it always was")
  assert.equal(tasks(f).length, 1, "one task, one session")
  assert.deepEqual(refusals(f, tasks(f)[0]!.head), [], "nothing was refused")
  assert.equal(asks.length, 1, "one check")
  // The classifier's window spells the screen's reference short, as every window does; the fault's head is the send's own words.
  const screen = /\(screen:(sha256:[0-9a-f]+)\)/.exec(asks[0]!["returned"] as string)![1]!
  const fault = (asks[0]!["calls"] as Record<string, Json>[])[1]!["error"] as string
  assert.match(fault, /^send\.to must name a frame or origin event/, "a failed call carries the head of its fault")
  assert.deepEqual(asks[0], {
    request: "Put the Lisbon departures on a board", heard: ["Only morning departures"],
    returned: `Morning departures are on the [board](https://example.com/lisbon), notes in [the plan](notes/plan.md), the screen is [here](screen:${screen}).`,
    made: ["screen: Lisbon board"],
    calls: [{ tool: "store", subject: "https://example.com/lisbon", outcome: "ok" }, { tool: "send", subject: `${screen.slice(7, 19)} to no one`, outcome: "failed", error: fault }], last_failed: true,
    processes: ["npm run serve"],
    links: [{ target: "https://example.com/lisbon", standing: "opened" }, { target: "notes/plan.md", standing: "absent" }, { target: `screen:${screen}`, standing: "stands" }],
  }, "the request, what was heard, the return as it came from the model, what was made, the calls oldest first, each with what it was about and how it came out, what still runs and how each link stands, a web address a call named as opened")
})

test("a return the record does not bear out is refused at the door: the session stays open and nothing is delivered, the findings ride the rejection in the seed's words, and the return that passes ends the same session with one ending", { timeout: 10_000 }, async t => {
  let f!: Scenario
  const asks: Record<string, Json>[] = []
  let release!: () => void
  const waiting = new Promise<void>(resolve => { release = resolve })
  f = await scenario(door(() => f, async turn => {
    if (turn.name === "chat") return chat(() => f, "Make a page about table lamps")(turn)
    if (turn.name === "completion") { asks.push(asked(turn)); return asks.length === 1 ? CLAIMED : PASS }
    if (!refused(turn.context)) return ScriptedModel.say("The page is ready and published.")
    await waiting
    return /Table lamps/.test(JSON.stringify(turn.context.messages)) ? ScriptedModel.say("The page is stored now.") : ScriptedModel.call("store", { value: { title: "Table lamps", url: "https://example.com/lamps" } })
  }), { completion: { timeoutMs: 3000 } })
  t.after(() => f.close())
  await f.say("Make a page about table lamps")
  await until(() => f.turns.some(turn => turn.name === "task" && refused(turn.context)))
  await f.sessions.deliver()
  assert.equal(f.delivered().length, 0, "a refused return is no ending: nothing is delivered")
  assert.notEqual(tasks(f)[0]!.status, "terminal", "and the session stands open, generating again on its own line")
  release()
  await until(() => f.delivered().length === 1)
  await f.settled()
  await f.sessions.deliver()
  assert.equal(f.delivered().length, 1, "one ending for the person, the return that passed")
  assert.match(text(f.delivered()[0]!), /^The page is stored now\.\n\n\[Make a page about table lamps\]\(session:sha256:/)
  assert.equal(endings(f)[0]!["unconfirmed"], undefined)
  assert.equal(tasks(f).length, 1, "one task, one session: no continuation stands beside it")
  assert.deepEqual(refusals(f, tasks(f)[0]!.head), [{ words: "The page is ready and published.", findings: { check: 1, unconfirmed: [{ question: "claimed", finding: "An act said done stands nowhere in the record." }] } }],
    "the finding uses the program's criterion and the rejected words remain in the record")
  assert.equal(asks.length, 2, "each return was checked")
  assert.deepEqual(asks[1]!["made"], ["screen: Table lamps"], "the second check reads what the task did after the refusal")
  assert.equal(asks[1]!["returned"], "The page is stored now.")
})

test("negative verdicts keep the same task open beyond the former two-check cap, including after restart", { timeout: 10_000 }, async t => {
  let f!: Scenario, asks = 0
  f = await scenario(door(() => f, turn => {
    if (turn.name === "chat") return chat(() => f, "Find lamp pictures")(turn)
    if (turn.name === "completion") { asks += 1; return asks < 4 ? answers(0.9, 0.1, 0.55) : PASS }
    if (asks === 2) f.reborn()
    assert.equal(f.delivered().length, 0, "no rejected ending reached the caller")
    return ScriptedModel.say(asks < 3 ? "I will take a screenshot." : "The pictures are ready.")
  }), { completion: { timeoutMs: 3000 } })
  t.after(() => f.close())
  await f.say("Find lamp pictures")
  await until(() => f.delivered().length === 1)
  await f.settled()
  assert.equal(asks, 4)
  assert.equal(tasks(f).length, 1)
  assert.deepEqual(refusals(f, tasks(f)[0]!.head).map(held => held.findings["check"]).sort(), [1, 2, 3])
  assert.match(text(f.delivered()[0]!), /^The pictures are ready/)
  await f.sessions.deliver()
  assert.equal(f.delivered().length, 1)
})

test("malformed, incomplete and timed-out classifications never deliver unchecked success", { timeout: 10_000 }, async t => {
  for (const [name, play, timeoutMs] of [
    ["not JSON", () => ScriptedModel.say("not the answers"), 3000],
    ["missing questions", () => ScriptedModel.say('{"covered":{"noul":0.99}}'), 3000],
    ["invalid probability", () => answers(2, 0, 0), 3000],
    ["timeout", () => parked, 25],
  ] as const) {
    let f!: Scenario
    f = await scenario(door(() => f, turn => turn.name === "chat" ? chat(() => f, "Find quotes")(turn) : turn.name === "completion" ? play() : ScriptedModel.say("Found three quotes")), { completion: { timeoutMs } })
    t.after(() => f.close())
    await f.say("Find quotes")
    await until(() => tasks(f)[0]?.status === "terminal")
    await f.sessions.deliver()
    assert.ok(!f.delivered().some(message => text(message).startsWith("Found three quotes")), name)
    assert.ok(f.world.sessionsView({ ended: true }).find(session => session.name === "task")?.failed, name)
    await until(() => f.world.sessions().filter(session => f.sessions.kindOf(session.sessid) === "classification").every(session => session.status === "terminal"))
  }
})

test("a machine without a completion program preserves its explicit unchecked mode", { timeout: 10_000 }, async t => {
  let f!: Scenario
  f = await scenario(door(() => f, turn => turn.name === "chat" ? chat(() => f, "Find quotes")(turn) : ScriptedModel.say("Three quotes")))
  t.after(() => f.close())
  await f.say("Find quotes")
  await until(() => f.delivered().length === 1)
  assert.match(text(f.delivered()[0]!), /^Three quotes/)
})

test("a person's Stop during the check cancels cleanly: the check is withdrawn with the generation, nothing is refused or admitted, and the task ends cancelled with no result", { timeout: 10_000 }, async t => {
  let f!: Scenario
  let release!: () => void
  const waiting = new Promise<void>(resolve => { release = resolve })
  const stop = new AbortController()
  f = await scenario(door(() => f, async turn => {
    if (turn.name === "chat") return chat(() => f, "Draft the letter")(turn)
    if (turn.name === "completion") { await waiting; return CLAIMED }
    return ScriptedModel.say("The letter is drafted and sent.")
  }, stop.signal), { completion: { timeoutMs: 3000 } })
  t.after(() => f.close())
  await f.say("Draft the letter")
  await until(() => f.turns.some(turn => turn.name === "completion"))
  // The machine aborts the signal it handed the generation as it cancels the session; the scenario's model door
  // hands none, so the test's stands for it.
  stop.abort(new DOMException("interrupted", "AbortError"))
  assert.equal(await f.sessions.interrupt(tasks(f)[0]!.sessid), true, "the Stop does not wait out the check")
  release()
  await f.settled()
  await f.sessions.deliver()
  const ended = f.world.sessionsView({ ended: true }).find(session => session.sessid.equals(tasks(f)[0]!.sessid))!
  assert.deepEqual(ended.cancelled, { cancelled: true, by: "person" })
  assert.equal(f.delivered().length, 0, "a cancelled task reports nothing")
  const events = line(f.memory, tasks(f)[0]!.head).map(({ event }) => event)
  assert.ok(!events.some(event => event.kind === "rejection"), "the verdict that came after the Stop refused nothing")
  assert.equal(events.filter(event => event.kind === "return").length, 1, "and the one return is the cancellation's")
  assert.equal(f.turns.filter(turn => turn.name === "task").length, 1, "the task never generated again")
})

test("words that reach the task while its return is checked enter its line as after any step: refused or passed, the next generation reads them, the same session goes on, and a pass that was no return spends no check", { timeout: 10_000 }, async t => {
  for (const [name, first] of [["refused", CLAIMED], ["passed", PASS]] as const) {
    let f!: Scenario
    const asks: Record<string, Json>[] = []
    f = await scenario(door(() => f, async turn => {
      if (turn.name === "chat") return chat(() => f, "Draft the letter")(turn)
      if (turn.name === "completion") {
        asks.push(asked(turn))
        // While the first check is out, a refinement reaches the task, which has not ended.
        if (asks.length === 1) await f.world.acceptTo(tasks(f)[0]!.sessid, [{ kind: "text", text: "Add a closing line" }])
        return asks.length === 1 ? first : PASS
      }
      return ScriptedModel.say(/Add a closing line/.test(JSON.stringify(turn.context.messages)) ? "The letter is drafted, with a closing line." : "The letter is drafted.")
    }), { completion: { timeoutMs: 3000 } })
    t.after(() => f.close())
    await f.say("Draft the letter")
    await until(() => f.delivered().length === 1)
    await f.settled()
    await f.sessions.deliver()
    assert.deepEqual(f.delivered().map(message => text(message).split("\n")[0]), ["The letter is drafted, with a closing line."], `${name}: one ending, the return that read the refinement`)
    assert.equal(tasks(f).length, 1, `${name}: the refinement continued nothing, the task was open`)
    assert.equal(refusals(f, tasks(f)[0]!.head).length, name === "refused" ? 1 : 0, name)
    assert.deepEqual(asks.map(ask => [ask["returned"], ask["heard"]]), [["The letter is drafted.", undefined], ["The letter is drafted, with a closing line.", ["Add a closing line"]]], `${name}: the second check reads the words heard`)
    assert.equal(endings(f)[0]!["unconfirmed"], undefined, name)
  }
})

test("calls and yields skip completion; structured, empty and tool-free stops cannot bypass it", { timeout: 10_000 }, async t => {
  let f!: Scenario
  let asks = 0
  f = await scenario(turn => {
    if (turn.name === "chat") return chat(() => f, "Compare two kettles")(turn)
    if (turn.name === "completion") { asks += 1; return CLAIMED }
    return parked
  }, { completion: { timeoutMs: 3000 } })
  t.after(() => f.close())
  await f.say("Compare two kettles")
  await until(() => tasks(f).length === 1 && f.turns.some(turn => turn.name === "task"))
  const task = tasks(f)[0]!.sessid, context = f.world.compile(task), said = ScriptedModel.say("Both kettles are compared and the table is saved.")
  const call = ScriptedModel.call("store", { value: { title: "Kettles", url: "https://example.com/kettles" } })
  assert.equal(await f.completion!.gate(task, context, call), call)
  assert.equal(await f.completion!.gate(task, context, parked), parked)
  const absent: Generation = { ...said, finishReason: "limit", limit: "the page does not stand", cause: ABSENT_PAGE_CAUSE }
  assert.equal(await f.completion!.gate(task, context, absent), absent)
  assert.equal(asks, 0)
  for (const [ctx, generation] of [[{ ...context, responseSchema: { type: "object" } }, ScriptedModel.say('{"kettles":2}')], [{ ...context, toolChoice: "none" as const }, said], [context, ScriptedModel.say("")]] as const) {
    assert.equal((await f.completion!.gate(task, ctx, generation)).finishReason, "limit")
  }
  assert.equal(asks, 3)
  const stop = new AbortController()
  stop.abort(new Error("cancelled before checking"))
  await assert.rejects(f.completion!.gate(task, context, said, stop.signal), /cancelled before checking/)
  assert.equal(asks, 3, "an already-cancelled check launches no classification")
})

/** The refusal rule's cases share one play: the task does its acts, one call a generation, waits for words where the
 * case has some, and returns; the classifier answers the first return as the case says and passes the second. */
type Play = Readonly<{ acts: readonly Readonly<Record<string, Json>>[]; heard?: string; after?: readonly Readonly<Record<string, Json>>[]; returned: string; answers: Readonly<Record<string, number>>; stands?: boolean; runs?: boolean }>
const QUESTIONS: Readonly<Record<string, Json>> = Object.fromEntries(["covered", "claimed", "failed", "unfinished", "unanswered"].map(name => [name, { type: "noul", instructions: `the ${name} question`, criteria: { true: `${name} is true`, false: `${name} is false` } }]))
const played = async (t: { after(fn: () => unknown): void }, play: Play) => {
  let f!: Scenario, completion!: Completion, step = 0, running: string | undefined
  const asks: Record<string, Json>[] = []
  const calls = [...play.acts, ...(play.heard === undefined ? [] : [undefined]), ...play.after ?? []]
  f = await scenario(async turn => {
    if (turn.name === "chat") return chat(() => f, "Put three lamp pages on screens")(turn)
    if (turn.name === "completion") { asks.push(asked(turn)); return ScriptedModel.say(JSON.stringify(Object.fromEntries(Object.entries({ covered: 0.95, claimed: 0.03, failed: 0.02, unfinished: 0.02, unanswered: 0.02, ...(asks.length === 1 ? play.answers : {}) }).map(([name, noul]) => [name, { type: "noul", noul }])))) }
    const at = step++, act = calls[at]
    // A send to what the task stored, a value that is no computation, is a call that fails, as any line can make one.
    const stored = /\\"result\\":\{\\"address\\":\\"(sha256:[0-9a-f]+)\\"/.exec(JSON.stringify(turn.context.messages))?.[1]
    if (at < calls.length) return act === undefined ? parked : ScriptedModel.call(String(act["tool"]), act["tool"] === "send" ? { to: stored!, value: "to no one" } : act["arguments"] as Record<string, Json>)
    // A process the task's own call started still runs as it returns.
    if (play.runs === true) running = sessionCalls(f.memory, f.world.sessions().find(session => session.sessid.equals(turn.sessid))!.head)[0]!.id
    return completion.gate(turn.sessid, turn.context, ScriptedModel.say(at === calls.length ? play.returned : "The second return."))
  }, {})
  t.after(() => f.close())
  const system = f.memory.append(new TextEncoder().encode("completion"), [])
  const program = f.memory.append(contextDescriptorData({ name: "completion", description: "completion", parameters: { type: "object" }, model: { class: "classifier", role: "classifier" }, questions: classifierQuestions(QUESTIONS) }, 0), [system])
  completion = new Completion(f.memory, () => f.world, program, undefined, { timeoutMs: 3000, stands: () => play.stands ?? true, living: () => running === undefined ? [] : [{ process: running, command: "npm run serve" }] })
  await f.say("Put three lamp pages on screens")
  if (play.heard !== undefined) {
    await until(() => f.world.sessionsView().some(session => session.name === "task" && !session.busy && step === play.acts.length + 1))
    await f.world.acceptTo(tasks(f)[0]!.sessid, [{ kind: "text", text: play.heard }])
  }
  await until(() => f.delivered().length === 1)
  await f.settled()
  await f.sessions.deliver()
  return { asks, refused: refusals(f, tasks(f)[0]!.head).map(held => held.findings["unconfirmed"] as Record<string, Json>[]), delivered: text(f.delivered()[0]!).split("\n")[0], unconfirmed: endings(f)[0]!["unconfirmed"] }
}
const lamp = (title: string): Readonly<Record<string, Json>> => ({ tool: "store", arguments: { value: { title, url: `https://example.com/${title.toLowerCase()}` } } })

test("every negative question refuses, even when calls succeeded and files exist", { timeout: 20_000 }, async t => {
  for (const [question, probability] of [["covered", 0.49], ["claimed", 0.51], ["failed", 0.7], ["unfinished", 0.55], ["unanswered", 0.8]] as const) {
    const tape = await played(t, { acts: [lamp("Brass")], returned: "The Brass page is on a screen.", answers: { [question]: probability } })
    assert.deepEqual(tape.refused, [[{ question, finding: `${question} is ${question === "covered" ? "false" : "true"}` }]])
    assert.equal(tape.asks.length, 2)
    assert.equal(tape.delivered, "The second return.")
  }
})

test("phone regression: a next-step promise with unfinished=0.55 is refused", { timeout: 20_000 }, async t => {
  const tape = await played(t, { acts: [lamp("Brass")], returned: "The browser is open; I will take a screenshot.", answers: { covered: 0.72, unfinished: 0.55 } })
  assert.deepEqual(tape.refused, [[{ question: "unfinished", finding: "unfinished is true" }]])
  assert.equal(tape.delivered, "The second return.")
  assert.deepEqual(taskProcesses([{ id: "a", tool: "spawn" }, { id: "b", tool: "browser" }, { id: "c", tool: "mcp" }],
    [{ process: "a", command: "npm run serve" }, { process: "b", command: "node browser-server" }, { process: "c", command: "node mcp-client" }]), ["npm run serve"])
})

test("a cut is said beside the text as data and never inside it: a long return is shown from its beginning with its whole length, a long list with how many it leaves out, every link of the whole return is read, and no refusal quotes a cut text", { timeout: 20_000 }, async t => {
  // Phone 2026-09-19T22:13Z: the check read a return cut at its bound and ending in an ellipsis, and the person was told "the return was truncated before the publish link".
  const long = `${"The brass lamp page holds the catalogue entry, the price and the care notes. ".repeat(60)}It stands [here](notes/lamp.md).`
  const cut = await played(t, { acts: Array.from({ length: 14 }, (_, n) => lamp(`Lamp${n + 1}`)), returned: long, answers: { claimed: 0.9 }, stands: false })
  const ask = cut.asks[0]!
  assert.equal(ask["returned"], long.slice(0, 4000), "the beginning, with no mark inside it")
  assert.deepEqual({ returned_chars: ask["returned_chars"], made: (ask["made"] as Json[]).length, made_more: ask["made_more"], calls: (ask["calls"] as Json[]).length, calls_more: ask["calls_more"], links: ask["links"] },
    { returned_chars: long.length, made: 12, made_more: 2, calls: 10, calls_more: 4, links: [{ target: "notes/lamp.md", standing: "absent" }] }, "the link past the cut is read from the whole return")
  assert.deepEqual(cut.refused, [[{ question: "claimed", finding: "claimed is true" }]])
  assert.ok(!JSON.stringify(cut.refused).includes("…"), "the refusal quotes neither the request nor the return")
  const whole = await played(t, { acts: [lamp("Brass")], returned: "The brass lamp page is on a screen.", answers: {} })
  assert.deepEqual(Object.keys(whole.asks[0]!).sort(), ["calls", "last_failed", "made", "request", "returned"], "what was not cut carries no count")
})

test("the composition's door, with the seed's own programs: a task's return that links a page that does not stand is refused for that first and asks nothing, and the published return is checked until it passes, in one session", { timeout: 20_000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), "berry-completion-"))
  mkdirSync(join(root, "workspace", "harbour"), { recursive: true })
  writeFileSync(join(root, "workspace", "harbour", "index.html"), "<!doctype html><h1>Harbour</h1>")
  const catalog = ModelCatalog.fromText(`
providers:
  router: {protocol: openrouter, auth_env: OPENROUTER_API_KEY}
models:
  chat: {provider: router, wire: vendor/chat, max_output: 1024, modalities: {input: [text], output: [text]}, upstream: [Vendor], context: 100000, price: {input: 1, output: 2}}
  jev: {provider: router, wire: typesafe/jev-1.13, class: classifier, context: 32000, modalities: {input: [text], output: []}, price: {input: 0.042, output: 0}}
`)
  const rejected = (context: Context, code: string): boolean => context.messages.some(message => "rejection" in message && message.rejection === true && text(message).includes(code))
  // One model plays the chat and the task: the task is the line whose argument holds a request.
  const generate = async (context: Context): Promise<Generation> => {
    if (!/"request"/.test(context.argument?.text ?? "")) return JSON.stringify(context.messages).includes("sessid") ? ScriptedModel.say("Underway") : ScriptedModel.call("task", { request: "Make the harbour page" })
    return ScriptedModel.say(rejected(context, "harbor/index.html") ? "The page is ready and published: [Harbour](harbour/index.html)" : "The page is ready: [Harbour](harbor/index.html)")
  }
  let asks = 0
  // Every classifier program of the seed asks here; the completion's is the one that asks `covered`, and it finds a claim unshown each time.
  const classify = (): Classifier => ({ classify: async (_state, questions) => {
    if (!("covered" in questions)) return { answers: {} }
    asks += 1
    return { answers: Object.fromEntries(Object.keys(questions).map(name => [name, { type: "noul" as const, noul: name === "covered" ? 0.9 : name === "claimed" && asks === 1 ? 0.93 : 0.04 }])) }
  } })
  const runtime = new Composition({ environment: { BERRY_DIR: join(root, "state"), BERRY_WORKSPACE: join(root, "workspace"), BERRY_MODEL: "chat", BERRY_COMPUTER_UNSAFE: "1", OPENROUTER_API_KEY: "fixture", SERPER_API_KEY: "", LOG: "off" }, catalog, models: { create: () => ({ generate }), classify } })
  await runtime.ready
  t.after(async () => { await runtime.shutdown(); rmSync(root, { recursive: true, force: true }) })
  await runtime.world.input([{ kind: "text", text: "Make the harbour page" }])
  const ending = (): Record<string, Json> | undefined => runtime.world.compile().messages.flatMap(message => message.role === "user" && message.origin?.via === SESSIONS_VIA ? message.content.flatMap(part => { if (part.kind !== "data") return []; const value = decodeJson(part.data); return isJsonObject(value) ? [value] : [] }) : [])[0]
  await until(() => ending() !== undefined && !runtime.world.busy)
  const shown = runtime.world.sessionsView({ ended: true }).filter(session => session.name === "task")
  assert.equal(shown.length, 1, "one task, one session, one chip")
  const events = line({ get: address => runtime.world.read(address) } as Memory, shown[0]!.head).map(({ event }) => event)
  assert.deepEqual(events.flatMap(event => event.kind === "rejection" ? [event.cause] : []).sort(), [ABSENT_PAGE_CAUSE, UNFINISHED_WORK_CAUSE].sort())
  assert.equal(asks, 2, "the absent page skips classification; both later stops are checked")
  assert.equal(ending()!["unconfirmed"], undefined)
  assert.match(ending()!["text"] as string, /\[Harbour\]\(screen:sha256:[0-9a-f]{64}\)/, "and the page the return linked was published before the check read it")
})
