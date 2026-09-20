import { readFileSync } from "node:fs"
import assert from "node:assert/strict"
import test from "node:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ModelCatalog } from "../adapters/models/model-catalog.ts"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { Completion, UNFINISHED_WORK_CAUSE, taskProcesses } from "../composition/completion.ts"
import { Composition } from "../composition/runtime.ts"
import { readSource } from "../composition/source.ts"
import { SESSIONS_VIA } from "../composition/sessions/via.ts"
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
  assert.deepEqual(refusals(f, tasks(f)[0]!.head), [{ words: "The page is ready and published.", findings: { check: 1, of: 2, unconfirmed: [{ question: "claimed", finding: "An act said done stands nowhere in the record.", evidence: { made: 0, calls_ok: 0 } }] } }],
    "the finding is the program's own criterion for the side the answer fell on, beside it the fact the machine holds for it, a record with no act at all, and the refused words rest as data")
  assert.equal(asks.length, 2, "each return was checked")
  assert.deepEqual(asks[1]!["made"], ["screen: Table lamps"], "the second check reads what the task did after the refusal")
  assert.equal(asks[1]!["returned"], "The page is stored now.")
})

test("the last check refuses nothing: the second return is admitted whatever the answers, the ending carries what stayed unconfirmed, and no third return is asked for", { timeout: 10_000 }, async t => {
  let f!: Scenario
  let asks = 0
  f = await scenario(door(() => f, turn => {
    if (turn.name === "chat") return chat(() => f, "Find pictures of table lamps")(turn)
    if (turn.name === "completion") { asks += 1; return answers(0.4, 0.1, 0.9) }
    return ScriptedModel.say(refused(turn.context) ? "Still looking for pictures." : "I continue working.")
  }), { completion: { timeoutMs: 3000 } })
  t.after(() => f.close())
  await f.say("Find pictures of table lamps")
  await until(() => f.delivered().length === 1)
  await f.settled()
  await f.sessions.deliver()
  assert.equal(f.delivered().length, 1)
  assert.match(text(f.delivered()[0]!), /^Still looking for pictures\./, "the person hears an end, the second return")
  assert.deepEqual(endings(f)[0]!["unconfirmed"], ["A part asked for has no trace.", "The return says the work is still going on."], "what stayed unconfirmed rides with the ending, a question without criteria worded by its instructions")
  assert.deepEqual(refusals(f, tasks(f)[0]!.head).map(held => held.findings["unconfirmed"]), [[{ question: "covered", finding: "A part asked for has no trace.", evidence: { made: 0, calls_ok: 0 } }, { question: "unfinished", finding: "The return says the work is still going on." }]],
    "one refusal, each finding beside the fact the machine holds for it; a return that says the work goes on is its own fact, the words the rejection holds whole")
  assert.equal(asks, 2, "two checks and no more")
  assert.equal(tasks(f).length, 1, "one session")
  assert.equal(f.turns.filter(turn => turn.name === "task").length, 2, "and no third return")
})

test("a classification that fails or runs past its bound admits the return as ever, and a machine without the program never asks", { timeout: 10_000 }, async t => {
  for (const [name, play, options] of [
    ["answers that are no answers", () => ScriptedModel.say("not the answers"), { completion: { timeoutMs: 3000 } }],
    ["a classifier past its bound", () => new Promise(resolve => setTimeout(() => resolve(CLAIMED), 1500)) as never, { completion: { timeoutMs: 150 } }],
    ["no completion program", () => { throw new Error("never asked") }, {}],
  ] as const) {
    let f!: Scenario
    f = await scenario(door(() => f, turn => turn.name === "chat" ? chat(() => f, "Find the three latest quotes")(turn) : turn.name === "completion" ? play() : ScriptedModel.say("Found three quotes: A, B and C")), options)
    t.after(() => f.close())
    await f.say("Find the three latest quotes")
    await until(() => f.delivered().length === 1)
    await f.sessions.deliver()
    assert.equal(f.delivered().length, 1, name)
    assert.match(text(f.delivered()[0]!), /^Found three quotes: A, B and C\n\n\[Find the three latest quotes\]\(session:/, name)
    assert.deepEqual(Object.keys(endings(f)[0]!).sort(), ["at", "id", "kind", "link", "requester", "routine", "text", "title"], `${name}: the ending is the value it always was`)
    assert.equal(tasks(f).length, 1, name)
    assert.deepEqual(refusals(f, tasks(f)[0]!.head), [], `${name}: nothing was refused`)
  }
})

test("a restart loses nothing and repeats nothing: the record alone says how many checks a line has spent, and what stayed unconfirmed stands beside the return for the life that delivers it", { timeout: 10_000 }, async t => {
  let f!: Scenario
  let asks = 0
  let release!: () => void
  const waiting = new Promise<void>(resolve => { release = resolve })
  f = await scenario(door(() => f, async turn => {
    if (turn.name === "chat") return chat(() => f, "Make a page about table lamps")(turn)
    // Every check finds the same defect: only the count of checks spent lets the second return through.
    if (turn.name === "completion") { asks += 1; return CLAIMED }
    if (!refused(turn.context)) return ScriptedModel.say("The page is ready and published.")
    await waiting
    return ScriptedModel.say("The page could not be published: the store refused it.")
  }), { completion: { timeoutMs: 3000 } })
  t.after(() => f.close())
  await f.say("Make a page about table lamps")
  await until(() => f.turns.some(turn => turn.name === "task" && refused(turn.context)))
  // The process's next life between the refusal and the return that follows: new owners over the same record.
  f.reborn()
  // And no owner of endings at all while the task returns, so its ending waits for the life after that one.
  f.sessions.stop()
  release()
  await until(() => tasks(f)[0]!.status === "terminal")
  assert.equal(asks, 2, "the second check was asked, and counted as the last from the record")
  assert.equal(f.delivered().length, 0)
  f.reborn()
  await until(() => f.delivered().length === 1)
  await f.settled()
  await f.sessions.deliver()
  assert.equal(f.delivered().length, 1, "one ending, once")
  assert.match(text(f.delivered()[0]!), /^The page could not be published/)
  assert.deepEqual(endings(f)[0]!["unconfirmed"], ["An act said done stands nowhere in the record."], "read from the return's own event, by a life that never asked the classifier")
  assert.equal(tasks(f).length, 1)
  assert.equal(refusals(f, tasks(f)[0]!.head).length, 1)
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

test("what is no task's return in words is never asked about, and a frame's last generation is never refused", { timeout: 10_000 }, async t => {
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
  // Deliberately exempt: words under a result schema are a value a program reads against that schema, the Processor's
  // own gate, and claim nothing to a person.
  const value = ScriptedModel.say("{\"kettles\":2}"), call = ScriptedModel.call("store", { value: { title: "Kettles", url: "https://example.com/kettles" } })
  assert.equal(await f.completion!.gate(task, { ...context, responseSchema: { type: "object" } }, value), value, "a structured value passes unread")
  assert.equal(await f.completion!.gate(task, context, call), call, "a call is no return")
  assert.equal(await f.completion!.gate(task, context, parked), parked, "a wait is no return")
  const absent: Generation = { ...said, finishReason: "limit", limit: "the page does not stand", cause: ABSENT_PAGE_CAUSE }
  assert.equal(await f.completion!.gate(task, context, absent), absent, "words another check refused already are no return")
  assert.equal(asks, 0, "none of them was asked about")
  // A frame's last generation accepts no call, so a refusal would leave it nothing to do: it is admitted with what
  // stayed unconfirmed, as the bound's is.
  const last = await f.completion!.gate(task, { ...context, toolChoice: "none" }, said)
  assert.deepEqual({ finishReason: last.finishReason, unconfirmed: last.unconfirmed }, { finishReason: "stop", unconfirmed: ["An act said done stands nowhere in the record."] })
  const first = await f.completion!.gate(task, context, said)
  assert.deepEqual({ finishReason: first.finishReason, cause: first.cause, unconfirmed: first.unconfirmed }, { finishReason: "limit", cause: UNFINISHED_WORK_CAUSE, unconfirmed: undefined }, "the same words with calls still open to them are refused")
  assert.equal(asks, 2)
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

test("a score alone refuses nothing: with the work made and nothing the machine holds against the return, a classifier under the threshold leaves it unconfirmed and admitted at the first check, no generation spent", { timeout: 20_000 }, async t => {
  // Phone 2026-09-19T22:13Z: three files in `made`, the link standing, covered 0.62 and claimed 0.52; refused on the
  // score, told nothing it could fix, the task spent 13 generations and passed at 0.72 on wording.
  const tape = await played(t, { acts: [lamp("Brass"), lamp("Glass"), lamp("Paper")], returned: "All three lamp pages are on screens: Brass, Glass and Paper.", answers: { covered: 0.62, claimed: 0.52 } })
  assert.deepEqual({ ...tape, asks: tape.asks.length }, { asks: 1, refused: [], delivered: "All three lamp pages are on screens: Brass, Glass and Paper.", unconfirmed: ["covered is false"] })
  // Every defect over the threshold at once, and still no fact under any: made, no failed call, no link, no process, nothing heard.
  const loud = await played(t, { acts: [lamp("Brass")], returned: "The brass lamp page is on a screen.", answers: { covered: 0.1, claimed: 0.95, failed: 0.95, unanswered: 0.95 } })
  assert.deepEqual({ ...loud, asks: loud.asks.length }, { asks: 1, refused: [], delivered: "The brass lamp page is on a screen.", unconfirmed: ["covered is false", "claimed is true", "failed is true", "unanswered is true"] })
  // Words heard that a call followed are words an act may have taken up: the machine cannot name them as left aside.
  const followed = await played(t, { acts: [lamp("Brass")], heard: "Add a glass one", after: [lamp("Glass")], returned: "Both lamp pages are on screens: Brass and Glass.", answers: { covered: 0.5, unanswered: 0.9 } })
  assert.deepEqual({ refused: followed.refused, delivered: followed.delivered, heard: followed.asks[0]!["heard"] }, { refused: [], delivered: "Both lamp pages are on screens: Brass and Glass.", heard: ["Add a glass one"] })
})

test("work that made something and returns words that point at none of it is refused when the classifier says the request is not covered: the ground is what was made, and naming or linking it is enough", { timeout: 20_000 }, async t => {
  // Phone 2026-09-20, twice: a site written, the return "I will take a screenshot to check it", covered 0.46 and 0.31,
  // unfinished 0.67 and 0.6 under the threshold, and no ground to refuse on: the note was delivered as the result.
  const note = await played(t, { acts: [lamp("Brass")], returned: "The only error is a missing icon. I will take a screenshot to check the look.", answers: { covered: 0.31, unfinished: 0.6 } })
  assert.deepEqual(note.refused, [[{ question: "covered", finding: "covered is false", evidence: { made_not_named: ["screen: Brass"] } }]])
  assert.deepEqual({ asks: note.asks.length, delivered: note.delivered }, { asks: 2, delivered: "The second return." }, "the same session goes on and ends with the return that follows")
  // The same doubt of the classifier over a return that names what was made refuses nothing: a score alone never does.
  const named = await played(t, { acts: [lamp("Brass")], returned: "The Brass page is on a screen; its icon is missing, which harms nothing.", answers: { covered: 0.31, unfinished: 0.6 } })
  assert.deepEqual({ refused: named.refused, delivered: named.delivered }, { refused: [], delivered: "The Brass page is on a screen; its icon is missing, which harms nothing." })
  // The machine's own connection, launched under the call that asked for it, is no process the task left running:
  // the browser's automation server stood in `processes` and was a ground for `claimed` (2026-09-20).
  assert.deepEqual(taskProcesses([{ id: "a", tool: "spawn" }, { id: "b", tool: "browser" }, { id: "c", tool: "mcp" }],
    [{ process: "a", command: "npm run serve" }, { process: "b", command: "node mcp-client browser-server" }, { process: "c", command: "node mcp-client notes" }, { process: "z", command: "another line's" }]), ["npm run serve"])
  // And a return that points at nothing while the classifier is content is admitted: the ground alone refuses nothing.
  const content = await played(t, { acts: [lamp("Brass")], returned: "Done, have a look.", answers: {} })
  assert.deepEqual({ refused: content.refused, delivered: content.delivered }, { refused: [], delivered: "Done, have a look." })
})

test("a refusal names the fact the machine holds: the failed last call, the link that does not stand, the process left running, the words heard that no call followed; only a grounded finding rides it, and the return that follows ends the task", { timeout: 20_000 }, async t => {
  const failed = await played(t, { acts: [lamp("Brass"), { tool: "send" }], returned: "The brass lamp page is on a screen and sent.", answers: { covered: 0.5, failed: 0.9 } })
  const call = (failed.refused[0]![0]!["evidence"] as Record<string, Record<string, Json>>)["last_call"]!
  assert.deepEqual(failed.refused, [[{ question: "failed", finding: "failed is true", evidence: { last_call: { tool: "send", subject: call["subject"]!, error: call["error"]! } } }]], "covered fell short too, with no fact under it, so it rides no refusal")
  assert.match(`${call["subject"]}: ${call["error"]}`, /^[0-9a-f]{12} to no one: send\.to must name a frame/, "the call is named by what it was about and the head of its fault")
  assert.deepEqual({ asks: failed.asks.length, delivered: failed.delivered, unconfirmed: failed.unconfirmed }, { asks: 2, delivered: "The second return.", unconfirmed: undefined })
  const absent = await played(t, { acts: [lamp("Brass")], returned: "The page is on a screen, notes in [the plan](notes/plan.md).", answers: { claimed: 0.9 }, stands: false })
  assert.deepEqual(absent.refused, [[{ question: "claimed", finding: "claimed is true", evidence: { absent_links: ["notes/plan.md"] } }]])
  const running = await played(t, { acts: [lamp("Brass")], returned: "The page is on a screen and the server is stopped.", answers: { claimed: 0.9, unfinished: 0.8 }, runs: true })
  assert.deepEqual(running.refused, [[{ question: "claimed", finding: "claimed is true", evidence: { processes: ["npm run serve"] } }, { question: "unfinished", finding: "unfinished is true", evidence: { processes: ["npm run serve"] } }]])
  const heard = await played(t, { acts: [lamp("Brass")], heard: "Add a glass one", returned: "The brass lamp page is on a screen.", answers: { covered: 0.4, unanswered: 0.9 } })
  assert.deepEqual(heard.refused, [[{ question: "covered", finding: "covered is false", evidence: { heard_after_last_call: ["Add a glass one"] } }, { question: "unanswered", finding: "unanswered is true", evidence: { heard_after_last_call: ["Add a glass one"] } }]])
})

test("a cut is said beside the text as data and never inside it: a long return is shown from its beginning with its whole length, a long list with how many it leaves out, every link of the whole return is read, and no refusal quotes a cut text", { timeout: 20_000 }, async t => {
  // Phone 2026-09-19T22:13Z: the check read a return cut at its bound and ending in an ellipsis, and the person was told "the return was truncated before the publish link".
  const long = `${"The brass lamp page holds the catalogue entry, the price and the care notes. ".repeat(60)}It stands [here](notes/lamp.md).`
  const cut = await played(t, { acts: Array.from({ length: 14 }, (_, n) => lamp(`Lamp${n + 1}`)), returned: long, answers: { claimed: 0.9 }, stands: false })
  const ask = cut.asks[0]!
  assert.equal(ask["returned"], long.slice(0, 4000), "the beginning, with no mark inside it")
  assert.deepEqual({ returned_chars: ask["returned_chars"], made: (ask["made"] as Json[]).length, made_more: ask["made_more"], calls: (ask["calls"] as Json[]).length, calls_more: ask["calls_more"], links: ask["links"] },
    { returned_chars: long.length, made: 12, made_more: 2, calls: 10, calls_more: 4, links: [{ target: "notes/lamp.md", standing: "absent" }] }, "the link past the cut is read from the whole return")
  assert.deepEqual(cut.refused, [[{ question: "claimed", finding: "claimed is true", evidence: { absent_links: ["notes/lamp.md"] } }]])
  assert.ok(!JSON.stringify(cut.refused).includes("…"), "the refusal quotes neither the request nor the return")
  const whole = await played(t, { acts: [lamp("Brass")], returned: "The brass lamp page is on a screen.", answers: {} })
  assert.deepEqual(Object.keys(whole.asks[0]!).sort(), ["calls", "last_failed", "made", "request", "returned"], "what was not cut carries no count")
})

test("the composition's door, with the seed's own programs: a task's return that links a page that does not stand is refused for that first and asks nothing, and the return that follows, its page published by its link and standing, is never refused on a score alone: it is admitted at its first check with what stayed unconfirmed, in the seed's words, in one session", { timeout: 20_000 }, async t => {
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
    return { answers: Object.fromEntries(Object.keys(questions).map(name => [name, { type: "noul" as const, noul: name === "covered" ? 0.9 : name === "claimed" ? 0.93 : 0.04 }])) }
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
  // The classifier finds a claim unshown, and the machine holds nothing against the return: the door made a screen of
  // its link, which stands, no process runs and no call failed. A score with no fact under it refuses nothing.
  assert.deepEqual(events.flatMap(event => event.kind === "rejection" ? [event.cause] : []), [ABSENT_PAGE_CAUSE], "the page's refusal, and none of the check's")
  assert.equal(asks, 1, "the return the page refused was never asked about, and the one that stood was asked about once")
  assert.deepEqual(ending()!["unconfirmed"], [(readSource(new URL("../seed", import.meta.url).pathname).get("completion")!.questions!["claimed"] as Readonly<{ criteria: Record<string, string> }>).criteria["true"]], "the ending says what the check could not confirm, in the seed's own criterion")
  assert.match(ending()!["text"] as string, /\[Harbour\]\(screen:sha256:[0-9a-f]{64}\)/, "and the page the return linked was published before the check read it")
})

test("a return that says it read a page no call opened is refused on that ground, and a page only linked is not", () => {
  // The ground is the machine's fact alone: which linked web addresses no call of the task opened. Whether the return
  // claims to have read them is the classifier's answer; both are needed for a refusal (GROUNDS.claimed).
  const source = readFileSync(new URL("../composition/completion.ts", import.meta.url), "utf8")
  assert.match(source, /looks: \["absent_links", "unopened_links", "processes", "no_act"\]/)
  assert.match(source, /unopened: links\.flatMap\(link => link\.standing === "unopened"/)
})
