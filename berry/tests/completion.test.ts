import assert from "node:assert/strict"
import test from "node:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ModelCatalog } from "../adapters/models/model-catalog.ts"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { Composition } from "../composition/runtime.ts"
import { RETURN_VIA } from "../processor/invocation.ts"
import type { Memory } from "../memory/memory.ts"
import type { Classifier, Context, Generation } from "../model.ts"
import { line } from "../processor/registers.ts"
import { launched, parked, scenario, until, type Scenario, type Turn } from "../scripts/sessions-scenario.ts"
import { decodeJson, isJsonObject, type Json } from "../utils/json.ts"
import { parseJson } from "../utils/parse-json.cjs"
import { ABSENT_PAGE_CAUSE } from "../world/pages.ts"

const text = (message: Readonly<{ content: readonly Readonly<{ kind: string; text?: string }>[] }>): string => message.content.map(part => part.kind === "text" ? part.text ?? "" : "").join("")
const answers = (covered: number, claimed: number, unfinished: number): Generation => ScriptedModel.say(JSON.stringify({ covered: { type: "noul", noul: covered }, claimed: { type: "noul", noul: claimed }, unfinished: { type: "noul", noul: unfinished } }))
const PASS = answers(0.95, 0.03, 0.02), CLAIMED = answers(0.9, 0.93, 0.05)
const asked = (turn: Turn): Record<string, Json> => parseJson(turn.context.argument?.text ?? "{}") as Record<string, Json>
const tasks = (f: Scenario) => f.world.sessions({ ended: true }).slice(1).filter(session => f.sessions.kindOf(session.sessid) === "task")
const endings = (f: Scenario): Record<string, Json>[] => f.world.compile().messages.flatMap(message => message.role === "user" && "source" in message && message.source === "machine" && message.origin?.via === RETURN_VIA
  ? message.content.flatMap(part => { if (part.kind === "text") return [{ text: part.text }]; const value = decodeJson(part.data); return isJsonObject(value) ? [value] : [] }) : [])
const chat = (f: () => Scenario, request: string) => (turn: Turn): Generation => launched(turn.context).length ? ScriptedModel.say("Underway") : f().launch(request)

test("a return the record bears out is admitted and delivered once, exactly as without a check, and the classifier read the facts of the task's line", { timeout: 10_000 }, async t => {
  let f!: Scenario
  const asks: Record<string, Json>[] = []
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
  }, { completion: {} })
  t.after(() => f.close())
  await f.say("Put the Lisbon departures on a board")
  await until(() => f.world.sessionsView().some(session => session.name === "task" && session.made !== undefined && !session.busy))
  const task = f.world.sessionsView().find(session => session.name === "task")!
  await f.world.acceptTo(task.sessid, [{ kind: "text", text: "Only morning departures" }])
  await until(() => f.delivered().length === 1)
  await f.settled()
  assert.equal(f.delivered().length, 1, "delivered once")
  assert.match(text(f.delivered()[0]!), /^Morning departures are on the \[board\]/)
  assert.equal(endings(f)[0]!["unconfirmed"], undefined, "a passed ending is the ending it always was")
  assert.equal(tasks(f).length, 1, "one task, one session")
  assert.equal(asks.length, 1, "one check")
  assert.equal(asks[0]!["request"], "Put the Lisbon departures on a board")
  const history = asks[0]!["history"] as Record<string, Json>[]
  assert.equal(history[0]!["kind"], "origin")
  assert.equal(history.at(-1)!["kind"], "output", "history ends at the frozen candidate, before the check")
  assert.match(JSON.stringify(history), /Only morning departures/)
  assert.match(JSON.stringify(history), /Lisbon board/)
  assert.match(JSON.stringify(history), /send.to must name a frame or origin event/)
  const calls = history.flatMap(event => event["kind"] === "output" ? (event["items"] as Record<string, Json>[]).filter(item => item["kind"] === "invoke") : [])
  assert.deepEqual(calls.map(call => call["name"]), ["store", "send"])
  assert.equal(history.filter(event => event["kind"] === "result").length, 2, "both call receipts reach the classifier")
  assert.match(JSON.stringify(asks[0]!["returned"]), /notes\/plan.md/)

})

test("negative checks resume one task at most twice, then its answer is delivered unconfirmed; application-owner replacement changes nothing", { timeout: 10_000 }, async t => {
  // Stan staging trace 2026-09-23: the unbounded resume refused one task 63 times and a finished page 12 times.
  let f!: Scenario, checks = 0, work = 0
  f = await scenario(turn => {
    if (turn.name === "chat") return chat(() => f, "Finish the work")(turn)
    if (turn.name === "completion") {
      checks++
      assert.equal(f.delivered().length, 0)
      if (checks === 2) f.reborn()
      return CLAIMED
    }
    return ScriptedModel.say(`Result ${++work}`)
  }, { completion: {} })
  t.after(() => f.close())
  await f.say("Finish the work")
  await until(() => f.delivered().length === 1)
  await f.settled()
  assert.equal(checks, 3)
  assert.equal(work, 3)
  assert.equal(tasks(f).length, 1)
  assert.equal(new Set(f.turns.filter(turn => turn.name === "task").map(turn => turn.context.request)).size, 1)
  assert.match(text(f.delivered()[0]!), /Result 3/)
})

test("malformed checks and provider failures never approve a task return, and never lose it: it is delivered unchecked", { timeout: 10_000 }, async t => {
  // Phone 2026-09-20: a finished site's check failed on the provider twelve times, the task was sent back to work, and
  // the site never reached the person; an unanswered check is the resume bound spent, never a refusal or a failure.
  for (const response of ["not JSON", "{}", "error"] as const) {
    let f!: Scenario, work = 0
    f = await scenario(turn => {
      if (turn.name === "chat") return chat(() => f, "Check this")(turn)
      if (turn.name === "completion") {
        if (response === "error") throw new Error("classifier unavailable")
        return ScriptedModel.say(response)
      }
      work++
      return ScriptedModel.say("Unverified success")
    }, { completion: {}, maxSteps: 8 })
    t.after(() => f.close())
    await f.say("Check this")
    await until(() => f.delivered().length === 1)
    assert.equal(work, 1, `the work is not redone over a check that did not answer (${response})`)
    assert.ok(!endings(f).some(value => typeof value["error"] === "string"), "the task did not fail")
    assert.ok(endings(f).some(value => /check could not run/.test(String(value["text"]))), "the ending says it went unchecked, never that it was verified")
  }
})

test("cancelling during classification cancels the child and never delivers the candidate", { timeout: 10_000 }, async t => {
  let f!: Scenario, aborted = false
  f = await scenario(turn => {
    if (turn.name === "chat") return chat(() => f, "Draft a letter")(turn)
    if (turn.name === "completion") return new Promise<Generation>((_, reject) => turn.signal!.addEventListener("abort", () => { aborted = true; reject(turn.signal!.reason) }, { once: true }))
    return ScriptedModel.say("The letter is sent")
  }, { completion: {} })
  t.after(() => f.close())
  await f.say("Draft a letter")
  await until(() => f.turns.some(turn => turn.name === "completion"))
  await f.sessions.interrupt(tasks(f)[0]!.sessid)
  await f.settled()
  assert.equal(aborted, true)
  assert.equal(f.delivered().length, 0)
  assert.equal(tasks(f)[0]!.status, "terminal")
})

test("an empty stop cannot skip the flow, and yields do not run completion", { timeout: 10_000 }, async t => {
  let f!: Scenario, work = 0, checks = 0
  f = await scenario(turn => {
    if (turn.name === "chat") return chat(() => f, "Answer this")(turn)
    if (turn.name === "completion") { checks++; return PASS }
    work++
    return work === 1 ? parked : work === 2 ? ScriptedModel.say("") : ScriptedModel.say("Answer")
  }, { completion: {} })
  t.after(() => f.close())
  await f.say("Answer this")
  await until(() => work === 1)
  assert.equal(checks, 0)
  await f.world.acceptTo(tasks(f)[0]!.sessid, [{ kind: "text", text: "Proceed" }])
  await until(() => f.delivered().length === 1)
  assert.equal(work, 3)
  assert.equal(checks, 1)
  assert.match(text(f.delivered()[0]!), /^Answer/)
})

test("a probability of unfinished=0.55 prevents return", { timeout: 10_000 }, async t => {
  let f!: Scenario, checks = 0
  f = await scenario(turn => {
    if (turn.name === "chat") return chat(() => f, "Finish this")(turn)
    if (turn.name === "completion") return ++checks === 1 ? answers(0.95, 0.02, 0.55) : PASS
    return ScriptedModel.say(checks === 0 ? "I will check it" : "Checked")
  }, { completion: {} })
  t.after(() => f.close())
  await f.say("Finish this")
  await until(() => f.delivered().length === 1)
  assert.equal(checks, 2)
  assert.match(text(f.delivered()[0]!), /^Checked/)
  const resumed = f.turns.filter(turn => turn.name === "task").at(-1)!.context
  const receipt = resumed.messages.map(text).find(text => text.startsWith("Machine initiated these invocations:"))!
  assert.match(receipt, /argumentAddress/)
  assert.doesNotMatch(receipt, /"args":/, "the caller does not receive another copy of the check's evidence")
  assert.equal(asked(f.turns.find(turn => turn.name === "completion")!).request, "Finish this", "the child still receives its declared input")
})

test("input arriving during a positive check must be consumed before the task returns", { timeout: 10_000 }, async t => {
  let f!: Scenario, checks = 0, work = 0
  f = await scenario(async turn => {
    if (turn.name === "chat") return chat(() => f, "Draft a letter")(turn)
    if (turn.name === "completion") {
      if (++checks === 1) await f.world.acceptTo(tasks(f)[0]!.sessid, [{ kind: "text", text: "Add a closing line" }])
      return PASS
    }
    work++
    if (work === 2) assert.match(JSON.stringify(turn.context.messages), /Add a closing line/)
    return ScriptedModel.say(work === 1 ? "First draft" : "Draft with closing line")
  }, { completion: {} })
  t.after(() => f.close())
  await f.say("Draft a letter")
  await until(() => f.delivered().length === 1)
  assert.equal(work, 2)
  assert.equal(checks, 2)
  assert.match(text(f.delivered()[0]!), /^Draft with closing line/)
})

test("history and candidate preserve long text and links without a classifier-specific excerpt", { timeout: 10_000 }, async t => {
  let f!: Scenario, ask: Record<string, Json> | undefined
  const answer = "The result is recorded. ".repeat(250) + "[File](notes/end.md)"
  f = await scenario(turn => {
    if (turn.name === "chat") return chat(() => f, "Report the result")(turn)
    if (turn.name === "completion") { ask = asked(turn); return PASS }
    return ScriptedModel.say(answer)
  }, { completion: {} })
  t.after(() => f.close())
  await f.say("Report the result")
  await until(() => f.delivered().length === 1)
  assert.deepEqual(ask!["returned"], [{ text: answer }])
  assert.equal(ask!["returned_chars"], undefined)
  assert.match(JSON.stringify(ask!["history"]), /notes\/end.md/)
  assert.equal(ask!["calls"], undefined, "history is the evidence, without a parallel classification projection")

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
    if (!/"request"/.test(context.argument?.text ?? "")) return JSON.stringify(context.messages).includes("sessid") ? ScriptedModel.say("Underway") : ScriptedModel.call("task", { title: "Harbour page", request: "Make the harbour page" })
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
  const ending = (): Record<string, Json> | undefined => runtime.world.compile().messages.flatMap(message => message.role === "user" && message.origin?.via === RETURN_VIA ? message.content.flatMap(part => { if (part.kind === "text") return [{ text: part.text }]; const value = decodeJson(part.data); return isJsonObject(value) ? [value] : [] }) : [])[0]
  await until(() => ending() !== undefined && !runtime.world.busy)
  const shown = runtime.world.sessionsView({ ended: true }).filter(session => session.name === "task")
  assert.equal(shown.length, 1, "one task, one session, one chip")
  const events = line({ get: address => runtime.world.read(address) } as Memory, shown[0]!.head).map(({ event }) => event)
  assert.deepEqual(events.flatMap(event => event.kind === "rejection" ? [event.cause] : []).sort(), [ABSENT_PAGE_CAUSE])
  assert.equal(asks, 2, "the absent page skips classification; both later stops are checked")
  assert.equal(ending()!["unconfirmed"], undefined)
  const linked = /\[Harbour\]\(screen:sha256:([0-9a-f]{12,64})\)/.exec(ending()!["text"] as string)
  assert.ok(linked, "the published return carries the page link")
  assert.equal(runtime.world.compile().addresses.filter(address => address.startsWith(linked[1]!)).length, 1, "the caller can resolve the returned page's visible spelling")
})
