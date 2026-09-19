import assert from "node:assert/strict"
import test from "node:test"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { COMPLETION_VIA } from "../composition/completion.ts"
import { SESSIONS_VIA } from "../composition/sessions/via.ts"
import type { Context, Generation } from "../model.ts"
import { reference } from "../processor/references.ts"
import { sessionCalls } from "../processor/session-view.ts"
import { launched, parked, scenario, until, type Turn } from "../scripts/sessions-scenario.ts"
import { decodeJson, isJsonObject, type Json } from "../utils/json.ts"
import { parseJson } from "../utils/parse-json.cjs"

const text = (message: Readonly<{ content: readonly Readonly<{ kind: string; text?: string }>[] }>): string => message.content.map(part => part.kind === "text" ? part.text ?? "" : "").join("")
/** The completion's answers as the classifier spells them. */
const answers = (covered: number, claimed: number, unfinished: number): Generation => ScriptedModel.say(JSON.stringify({ covered: { type: "noul", noul: covered }, claimed: { type: "noul", noul: claimed }, unfinished: { type: "noul", noul: unfinished } }))
const PASS = answers(0.95, 0.03, 0.02)
/** The ask a completion turn was handed: the facts, as the classifier reads them. */
const asked = (turn: Turn): Record<string, Json> => parseJson(turn.context.argument?.text ?? "{}") as Record<string, Json>
/** The check's words on a task's line: the machine value it was woken with. */
const feedback = (context: Context): Record<string, Json> | undefined => context.messages.flatMap(message => message.role === "user" && "source" in message && message.source === "machine" && message.origin?.via === COMPLETION_VIA
  ? message.content.flatMap(part => { if (part.kind !== "data") return []; const value = decodeJson(part.data); return isJsonObject(value) ? [value] : [] }) : [])[0]
/** The endings published on the chat line, as the machine values the line that asked reads. */
const endings = (f: Awaited<ReturnType<typeof scenario>>): Record<string, Json>[] => f.world.compile().messages.flatMap(message => message.role === "user" && "source" in message && message.source === "machine" && message.origin?.via === SESSIONS_VIA
  ? message.content.flatMap(part => { if (part.kind !== "data") return []; const value = decodeJson(part.data); return isJsonObject(value) ? [value] : [] }) : [])
const chat = (f: () => Awaited<ReturnType<typeof scenario>>, request: string) => (turn: Turn): Generation => launched(turn.context).length ? ScriptedModel.say("Underway") : f().launch(request)

test("a return the record bears out is delivered once, exactly as without a check, and the classifier read the facts of the task's line", { timeout: 10_000 }, async t => {
  let f!: Awaited<ReturnType<typeof scenario>>
  const asks: Record<string, Json>[] = []
  let running: string | undefined
  f = await scenario(turn => {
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
  }, { completion: { timeoutMs: 3000, stands: path => path === "notes/standing.md", living: () => running === undefined ? [] : [{ process: running, command: "npm run serve" }, { process: "elsewhere:0", command: "sleep 600" }] } })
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
  assert.equal(f.world.sessions().slice(1).filter(session => f.sessions.kindOf(session.sessid) === "task").length, 1, "no continuation")
  assert.equal(asks.length, 1, "one check")
  // The classifier's window spells the screen's reference short, as every window does; the fault's head is the send's own words.
  const screen = /\(screen:(sha256:[0-9a-f]+)\)/.exec(asks[0]!["returned"] as string)![1]!
  const fault = (asks[0]!["calls"] as Record<string, Json>[])[1]!["error"] as string
  assert.match(fault, /^send\.to must name a frame or origin event/, "a failed call carries the head of its fault")
  assert.deepEqual(asks[0], {
    request: "Put the Lisbon departures on a board", heard: ["Only morning departures"],
    returned: `Morning departures are on the [board](https://example.com/lisbon), notes in [the plan](notes/plan.md), the screen is [here](screen:${screen}).`,
    made: ["screen: Lisbon board"],
    calls: [{ tool: "store", outcome: "ok" }, { tool: "send", outcome: "failed", error: fault }], last_failed: true,
    processes: ["npm run serve"],
    links: [{ target: "https://example.com/lisbon", standing: "unopened" }, { target: "notes/plan.md", standing: "absent" }, { target: `screen:${screen}`, standing: "stands" }],
  }, "the request, what was heard, the return, what was made, the calls oldest first with their outcomes, what still runs and how each link stands")
})

test("a return the record does not bear out is not delivered: the findings wake the task in the seed's words with their evidence, and the ending that follows is delivered once", { timeout: 10_000 }, async t => {
  let f!: Awaited<ReturnType<typeof scenario>>
  const asks: Record<string, Json>[] = []
  const woken: Turn[] = []
  f = await scenario(turn => {
    if (turn.name === "chat") return chat(() => f, "Make a page about table lamps")(turn)
    if (turn.name === "completion") { asks.push(asked(turn)); return asks.length === 1 ? answers(0.9, 0.93, 0.05) : PASS }
    if (feedback(turn.context) === undefined) return ScriptedModel.say("The page is ready and published.")
    woken.push(turn)
    return /Table lamps/.test(JSON.stringify(turn.context.messages)) ? ScriptedModel.say("The page is stored now.") : ScriptedModel.call("store", { value: { title: "Table lamps", url: "https://example.com/lamps" } })
  }, { completion: { timeoutMs: 3000 } })
  t.after(() => f.close())
  await f.say("Make a page about table lamps")
  await until(() => f.delivered().length === 1)
  await f.settled()
  await f.sessions.deliver()
  assert.equal(f.delivered().length, 1, "one ending for the person, the second return's")
  assert.match(text(f.delivered()[0]!), /^The page is stored now\.\n\n\[Make a page about table lamps\]\(session:sha256:/)
  assert.equal(endings(f)[0]!["unconfirmed"], undefined)
  const tasks = f.world.sessions().slice(1).filter(session => f.sessions.kindOf(session.sessid) === "task")
  assert.equal(tasks.length, 2, "the ended task went on in a continuation, as on any input")
  assert.ok(f.completion!.withheld(tasks[0]!.sessid) && !f.completion!.withheld(tasks[1]!.sessid), "the first ending is held, the second is not")
  assert.match(woken[0]!.context.argument?.text ?? "", new RegExp(`"continues":"${reference(tasks[0]!.sessid).slice(0, 19)}`), "the continuation names the session whose return was held")
  const value = feedback(woken[0]!.context)!
  assert.deepEqual({ kind: value["kind"], session: value["session"], check: value["check"], of: value["of"], returned: value["returned"] }, { kind: "completion", session: reference(tasks[0]!.sessid), check: 1, of: 2, returned: "The page is ready and published." })
  assert.deepEqual(value["unconfirmed"], [{ question: "claimed", finding: "An act said done stands nowhere in the record." }], "the finding is the program's own criterion for the side the answer fell on; nothing was made, so no evidence stands beside it")
  assert.equal(asks.length, 2, "each return was checked")
  assert.deepEqual(asks[1]!["made"], ["screen: Table lamps"], "the second check reads the whole trajectory, the continuation's line and the line it continues")
  assert.equal(asks[1]!["request"], "Make a page about table lamps")
})

test("the last check holds nothing back: the ending is delivered with what stayed unconfirmed, and no third return is asked for", { timeout: 10_000 }, async t => {
  let f!: Awaited<ReturnType<typeof scenario>>
  let asks = 0
  let told: Record<string, Json> | undefined
  f = await scenario(turn => {
    if (turn.name === "chat") return chat(() => f, "Find pictures of table lamps")(turn)
    if (turn.name === "completion") { asks += 1; return answers(0.4, 0.1, 0.9) }
    told ??= feedback(turn.context)
    return ScriptedModel.say(feedback(turn.context) === undefined ? "I continue working." : "Still looking for pictures.")
  }, { completion: { timeoutMs: 3000 } })
  t.after(() => f.close())
  await f.say("Find pictures of table lamps")
  await until(() => f.delivered().length === 1)
  await f.settled()
  await f.sessions.deliver()
  assert.equal(f.delivered().length, 1)
  assert.match(text(f.delivered()[0]!), /^Still looking for pictures\./, "the person hears an end, the second return")
  assert.deepEqual(endings(f)[0]!["unconfirmed"], ["A part asked for has no trace.", "The return says the work is still going on."], "what stayed unconfirmed rides with the ending, a question without criteria worded by its instructions")
  assert.deepEqual(told!["unconfirmed"], [{ question: "covered", finding: "A part asked for has no trace.", evidence: { request: "Find pictures of table lamps" } }, { question: "unfinished", finding: "The return says the work is still going on." }],
    "the held return's findings reached the task, each pointing at the facts it was read from, where any stand")
  assert.equal(asks, 2, "two checks and no more")
  assert.equal(f.world.sessions().slice(1).filter(session => f.sessions.kindOf(session.sessid) === "task").length, 2, "one continuation and no more")
})

test("a classification that fails or runs past its bound delivers the ending as ever, and a machine without the program never asks", { timeout: 10_000 }, async t => {
  for (const [name, play, options] of [
    ["answers that are no answers", () => ScriptedModel.say("not the answers"), { completion: { timeoutMs: 3000 } }],
    ["a classifier past its bound", () => new Promise(resolve => setTimeout(() => resolve(PASS), 1500)) as never, { completion: { timeoutMs: 150 } }],
    ["no completion program", () => { throw new Error("never asked") }, {}],
  ] as const) {
    let f!: Awaited<ReturnType<typeof scenario>>
    f = await scenario(turn => turn.name === "chat" ? chat(() => f, "Find the three latest quotes")(turn) : turn.name === "completion" ? play() : ScriptedModel.say("Found three quotes: A, B and C"), options)
    t.after(() => f.close())
    await f.say("Find the three latest quotes")
    await until(() => f.delivered().length === 1)
    await f.sessions.deliver()
    assert.equal(f.delivered().length, 1, name)
    assert.match(text(f.delivered()[0]!), /^Found three quotes: A, B and C\n\n\[Find the three latest quotes\]\(session:/, name)
    assert.deepEqual(Object.keys(endings(f)[0]!).sort(), ["at", "id", "kind", "link", "requester", "routine", "text", "title"], `${name}: the ending is the value it always was`)
    assert.equal(f.world.sessions().slice(1).filter(session => f.sessions.kindOf(session.sessid) === "task").length, 1, name)
  }
})

test("a restart between a held ending and the return that follows loses nothing and repeats nothing: the record says what was held and how many checks are spent", { timeout: 10_000 }, async t => {
  let f!: Awaited<ReturnType<typeof scenario>>
  let asks = 0
  let release!: () => void
  const waiting = new Promise<void>(resolve => { release = resolve })
  f = await scenario(async turn => {
    if (turn.name === "chat") return chat(() => f, "Make a page about table lamps")(turn)
    // Every check finds the same defect: only the count of checks spent lets the second ending through.
    if (turn.name === "completion") { asks += 1; return answers(0.9, 0.93, 0.05) }
    if (feedback(turn.context) === undefined) return ScriptedModel.say("The page is ready and published.")
    await waiting
    return ScriptedModel.say("The page could not be published: the store refused it.")
  }, { completion: { timeoutMs: 3000 } })
  t.after(() => f.close())
  await f.say("Make a page about table lamps")
  await until(() => f.turns.some(turn => turn.name === "task" && feedback(turn.context) !== undefined))
  assert.equal(f.delivered().length, 0, "the first ending is held")
  const held = f.world.sessions().slice(1).find(session => f.sessions.kindOf(session.sessid) === "task")!
  // The process's next life: new owners over the same record, the old ones' memory gone.
  f.reborn()
  await f.sessions.deliver()
  assert.ok(f.completion!.withheld(held.sessid), "the held ending is read from the record")
  assert.equal(f.delivered().length, 0, "and stays held: the continuation delivers in its place")
  assert.equal(asks, 1, "nothing is asked again about it")
  release()
  await until(() => f.delivered().length === 1)
  await f.settled()
  await f.sessions.deliver()
  assert.equal(f.delivered().length, 1, "one ending, once")
  assert.match(text(f.delivered()[0]!), /^The page could not be published/)
  assert.deepEqual(endings(f)[0]!["unconfirmed"], ["An act said done stands nowhere in the record."], "the second check was the last, counted from the record")
  assert.equal(asks, 2)
  assert.equal(f.world.sessions().slice(1).filter(session => f.sessions.kindOf(session.sessid) === "task").length, 2)
})

test("a task that went on before its check came back is not held back: the person's words continued it, so its ending is delivered with what stayed unconfirmed and no second continuation stands beside theirs", { timeout: 10_000 }, async t => {
  let f!: Awaited<ReturnType<typeof scenario>>
  let asks = 0
  f = await scenario(async turn => {
    if (turn.name === "chat") return chat(() => f, "Draft the letter")(turn)
    if (turn.name === "completion") {
      asks += 1
      // While the first check is out, words reach the ended task and continue it, as any input does.
      if (asks === 1) await f.world.acceptTo(f.world.sessions().slice(1).find(session => f.sessions.kindOf(session.sessid) === "task")!.sessid, [{ kind: "text", text: "Add a closing line" }])
      return asks === 1 ? answers(0.9, 0.93, 0.05) : PASS
    }
    return ScriptedModel.say(/Add a closing line/.test(JSON.stringify(turn.context.messages)) ? "Closing line added." : "The letter is drafted and sent.")
  }, { completion: { timeoutMs: 3000 } })
  t.after(() => f.close())
  await f.say("Draft the letter")
  await until(() => f.delivered().length === 2)
  await f.settled()
  await f.sessions.deliver()
  assert.deepEqual(f.delivered().map(message => text(message).split("\n")[0]), ["The letter is drafted and sent.", "Closing line added."], "both endings, each once")
  assert.deepEqual(endings(f).map(ending => ending["unconfirmed"]), [["An act said done stands nowhere in the record."], undefined])
  assert.equal(f.world.sessions().slice(1).filter(session => f.sessions.kindOf(session.sessid) === "task").length, 2, "the person's continuation alone")
  assert.equal(asks, 2)
})
