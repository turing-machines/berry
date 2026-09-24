import assert from "node:assert/strict"
import test from "node:test"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { reference } from "../processor/references.ts"
import { RETURN_VIA } from "../processor/invocation.ts"
import { heardResults, launched, messaged, parked, scenario, spoken, stress, until, words } from "../scripts/sessions-scenario.ts"
import { reference as ref } from "../processor/references.ts"
import { readEvent } from "../processor/record.ts"
import { appendValue } from "../processor/invocation.ts"
import type { Address } from "../memory/address.ts"
import { parseJson } from "../utils/parse-json.cjs"
import { decodeJson, isJsonObject, type Json } from "../utils/json.ts"
import type { Context } from "../model.ts"
import { Notices } from "../server/notices.ts"
import { Conversation } from "../server/conversation.ts"

/** The machine values a line holds, decoded: a receipt, a delivered ending, a cancellation. */
const machineValues = (context: Context): Json[] => context.messages.flatMap(message => message.content.flatMap(part => {
  try {
    if (part.kind === "data" && part.mediaType === "application/json") return [decodeJson(part.data)]
    if (part.kind === "text" && part.text.trimStart().startsWith("{")) return [parseJson(part.text, { repair: false }) as Json]
  } catch { /* Words that are no value. */ }
  return []
}))
/** A tool's receipt stands under `result.value` in its envelope; a delivered value stands bare. */
const holds = (context: Context, key: string): boolean => machineValues(context).some(value => {
  if (!isJsonObject(value)) return false
  const result = value["result"]
  return (key === "error" ? typeof value[key] === "string" : value[key] === true) || (isJsonObject(result) && isJsonObject(result["value"]) && result["value"][key] === true)
})

const text = (message: Readonly<{ content: readonly Readonly<{ kind: string; text?: string }>[] }>): string => message.content.map(part => part.kind === "text" ? part.text ?? "" : "").join("")

test("explicit continuation exposes the previous task's completed history from either execution reference", { timeout: 15_000 }, async t => {
  for (const at of ["origin", "head"] as const) await t.test(at, async t => {
    let launched = false, resumed = false, inspected = false, destination: Address | undefined
    const f = await scenario(turn => {
      if (turn.name === "chat") {
        if (!launched) { launched = true; return ScriptedModel.call("task", { request: "Prepare evidence" }) }
        if (destination !== undefined && !resumed) {
          resumed = true
          return ScriptedModel.call("task", { request: "Continue from that evidence", continues: reference(destination) })
        }
        return ScriptedModel.say("Received")
      }
      if (turn.name !== "task") return parked
      const argument = JSON.parse(turn.context.argument!.text!) as { continues?: string }
      if (argument.continues === undefined) return ScriptedModel.say("Evidence already collected: seven sources")
      if (!inspected) { inspected = true; return ScriptedModel.call("history", { head: argument.continues }) }
      assert.match(words(turn.context), /Evidence already collected: seven sources/, "the next task can read the completed work, not just an origin")
      return ScriptedModel.say("Continued with the existing evidence")
    })
    t.after(() => f.close())
    await f.say("Prepare evidence")
    await until(() => f.delivered().length === 1)
    await f.settled()
    const prior = f.world.sessions({ ended: true })[1]!
    destination = at === "origin" ? prior.sessid : prior.head
    if (at === "head") await f.world.accept([{ kind: "data", address: prior.head, mediaType: "application/json" }])
    await f.say("Continue from that evidence")
    await until(() => f.delivered().length === 2)
    const next = f.world.sessions({ ended: true }).slice(1).find(session => !session.sessid.equals(prior.sessid))!
    const origin = readEvent(f.memory, next.sessid)
    assert.equal(origin.kind, "origin")
    if (origin.kind !== "origin") return
    assert.equal((decodeJson(f.memory.get(origin.argument)!.data()) as { continues: string }).continues, reference(prior.head))
    assert.ok(inspected)
  })
})

test("news and website run concurrently; fan art from a call reaches the chat's website task", { timeout: 15_000 }, async t => {
  let f!: Awaited<ReturnType<typeof scenario>>, started = false, refined = false
  const running = new Set<string>()
  const release: (() => void)[] = []
  f = await scenario(turn => {
    if (turn.name === "chat") {
      if (started) return ScriptedModel.say("Both tasks are running")
      started = true
      return ScriptedModel.bundle({ tool: "task", args: { title: "AI news", request: "Find AI agent news" } }, { tool: "task", args: { title: "Blade Runner website", request: "Build the Blade Runner 2049 website" } })
    }
    if (turn.name === "voice") {
      if (!words(turn.context).includes("fan art") || refined) return parked
      refined = true
      return f.launch("Add fan art to the website")
    }
    if (turn.name === "routing") {
      const tasks = JSON.parse(turn.context.argument!.text!).tasks as { slot: string; request?: string }[]
      const site = tasks.find(task => task.request?.includes("Blade Runner"))!
      assert.ok(site, "the voice's routing candidates include the chat's website")
      return ScriptedModel.say(JSON.stringify({ route: { type: "choice", choice: site.slot, probabilities: { [site.slot]: .99, new: .01 } } }))
    }
    running.add(turn.sessid.toString())
    return new Promise(resolve => { const done = () => resolve(ScriptedModel.say("Done")); release.push(done); turn.signal?.addEventListener("abort", done, { once: true }) })
  }, { routing: { timeoutMs: 3000 } })
  t.after(async () => { release.forEach(done => done()); await f.close() })
  await f.say("Find AI agent news and build a Blade Runner 2049 website")
  await until(() => running.size === 2)
  const site = f.world.sessionsView().find(session => session.title === "Blade Runner website")!
  const call = await f.startCall()
  await f.world.acceptTo(call, [{ kind: "text", text: "Add fan art to the website" }], { origin: { via: "call" } })
  await until(() => f.trace.some(event => event.kind === "machine.routing"))
  assert.equal(f.world.sessionsView().filter(session => session.name === "task").length, 2, "no third task competes for the same website")
  assert.ok(f.world.sessionsView().find(session => session.sessid.equals(site.sessid))!.heard?.some(text => /fan art/.test(text)))
  await f.hangUp(call)
})

test("a task returns once to the chat that launched it; the chat consumes its result", { timeout: 10_000 }, async t => {
  let f!: Awaited<ReturnType<typeof scenario>>
  f = await scenario(turn => {
    if (turn.name === "chat") return launched(turn.context).length ? ScriptedModel.say("Underway") : f.launch("Find the three latest quotes")
    return ScriptedModel.say("Found three quotes: A, B and C")
  })
  t.after(() => f.close())
  await f.say("Find the three latest quotes")
  await f.settled()
  await until(() => f.delivered().length === 1)
  const [message] = f.delivered()
  assert.match(text(message!), /^Found three quotes: A, B and C$/, "the result and a link titled by the request")
  // The one view of the sessions: the task by its request, the chat that launched it, what it ended with; and once
  // ended it leaves the view a model reads, its ending having named it.
  const ended = f.world.sessionsView({ ended: true }).find(session => session.name === "task")!
  assert.equal(ended.request, "Find the three latest quotes")
  assert.equal(ended.launchedBy, "chat")
  assert.ok(ended.launcher!.equals(f.world.sessions({ ended: true })[0]!.sessid), "launched by the chat's line")
  assert.equal(ended.status, "terminal")
  assert.ok(!f.world.sessionsView().some(session => session.name === "task"), "an ended task is not listed: its ending names it")
  assert.equal(f.world.sessionsView({ ended: true })[0]!.name, "chat", "the chat itself stands first (the scenario's chat returns after its word; the seed's never does)")
  assert.equal(message!.to, reference(f.world.sessions({ ended: true })[0]!.sessid), "return names the originating chat")
  await f.settled()
  assert.equal(f.delivered().length, 1, "delivered once")
  assert.ok(f.turns.some(turn => turn.name === "chat" && heardResults(turn.context).length > 0), "the caller consumed the returned result")
  assert.equal(f.world.sessions({ ended: true }).slice(1).length, 1)
  assert.equal(f.world.sessions({ ended: true })[1]!.status, "terminal")
})

test("a task launched from a call returns to that call; the call speaks the result without waking chat", { timeout: 10_000 }, async t => {
  let f!: Awaited<ReturnType<typeof scenario>>
  f = await scenario(turn => {
    if (turn.name === "chat") return ScriptedModel.say("Chat answer")
    if (turn.name === "voice") {
      const results = heardResults(turn.context)
      if (results.length) return spoken(`I heard: ${results.join(" ")}`)
      if (launched(turn.context).length) return spoken("Underway")
      return /weather/.test(words(turn.context)) ? f.launch("What is the weather in Lisbon") : parked
    }
    return ScriptedModel.say("Lisbon: 24 degrees, clear")
  })
  t.after(() => f.close())
  const call = await f.startCall({ conversation: {} })
  await f.world.acceptTo(call, [{ kind: "text", text: "What is the weather in Lisbon?" }])
  // The call stands open, waiting for words, so the world never settles: the result is waited for itself.
  await until(() => f.turns.some(turn => turn.name === "voice" && heardResults(turn.context).length > 0))
  const heard = f.turns.find(turn => turn.name === "voice" && heardResults(turn.context).length > 0)!
  assert.deepEqual(heardResults(heard.context), ["Lisbon: 24 degrees, clear"], "the call hears the task's own words")
  const delivery = heard.context.messages.find(message => message.role === "user" && "source" in message && message.origin?.via === RETURN_VIA)!
  assert.match(delivery.origin?.from ?? "", /^sha256:[0-9a-f]{64}$/, "the delivery names the task's session as its sender")
  assert.equal(delivery.content[0]!.kind, "text", "the caller receives the routine's original Content")
  assert.ok(heard.context.addresses.includes(delivery.origin!.from!.replace(/^sha256:/, "")), "the task's session the value links stands visible to the call: it can name it, send to it, load what it made")
  await until(() => f.delivered().length === 1)
  assert.match(text(f.delivered()[0]!), /^Lisbon: 24 degrees, clear$/, "and the chat has the line with the link, titled by the words the call heard, never by the call's spelling of them")
  await f.hangUp(call)
  await f.settled()
  assert.equal(f.turns.filter(turn => turn.name === "chat").length, 0, "the chat never generated: the call asked, not the person in the chat")
  assert.equal(f.turns.filter(turn => turn.name === "voice" && heardResults(turn.context).length > 0).length, 1, "the call spoke it once")
})

test("a message to a running task refines it, and a message to a task that ended continues it in a new session whose argument names the old one", { timeout: 10_000 }, async t => {
  let f!: Awaited<ReturnType<typeof scenario>>
  let phase: "launch" | "refine" | "continue" | "done" = "launch"
  const taskArguments: string[] = []
  let continuation = ""
  f = await scenario(turn => {
    if (turn.name === "chat") {
      const sessid = launched(turn.context)[0]
      if (phase === "launch") return sessid === undefined ? f.launch("Draft the letter") : ScriptedModel.say("Underway")
      if (phase === "refine") { phase = "done"; return ScriptedModel.call("send", { to: sessid!, value: "Make it shorter" }) }
      if (phase === "continue") { phase = "done"; return ScriptedModel.call("send", { to: sessid!, value: "Add a closing line" }) }
      return ScriptedModel.say("Sent")
    }
    taskArguments.push(turn.context.argument?.text ?? "")
    if (/continues/.test(turn.context.argument?.text ?? "")) continuation = words(turn.context)
    if (!/continues/.test(turn.context.argument?.text ?? "") && !messaged(turn.context)) return parked
    return ScriptedModel.say(/continues/.test(turn.context.argument?.text ?? "") ? "Closing line added" : "Draft, shorter")
  })
  t.after(() => f.close())
  await f.say("Draft the letter")
  // The task parks for a word; the world stays busy while it waits, so the wait itself is waited for.
  await until(() => f.turns.some(turn => turn.name === "task") && f.world.sessions({ ended: true }).slice(1).length === 1)
  assert.notEqual(f.world.sessions({ ended: true })[1]!.status, "terminal", "the task waits for a word")
  const first = f.world.sessions({ ended: true })[1]!.sessid
  phase = "refine"
  await f.say("Make it shorter")
  await until(() => f.delivered().length === 1)
  await f.settled()
  assert.match(text(f.delivered()[0]!), /^Draft, shorter$/, "the refinement reached the running task, which finished with it")
  assert.equal(f.world.sessions({ ended: true })[1]!.status, "terminal")
  phase = "continue"
  await f.say("Add a closing line")
  await f.settled()
  await until(() => f.delivered().length === 2)
  const sessions = f.world.sessions({ ended: true }).slice(1)
  assert.equal(sessions.length, 2, "the ended task went on as a new session")
  assert.ok(sessions.every(session => session.status === "terminal"))
  assert.match(taskArguments.at(-1) ?? "", /"continues":"sha256:/, "the continuation's argument names the session it continues")
  assert.match(taskArguments.at(-1) ?? "", /"request":"Draft the letter"/, "and carries the request on")
  // Dev 2026-09-20: a continued task spent four generations on history, recall and a find for what its predecessor did.
  assert.match(continuation, /\*\*The task this one continues\.\*\* It ended with a result; its words: Draft, shorter\./, "the continuation is told what the task it continues left, not sent to read its line")
  assert.match(text(f.delivered()[1]!), /^Closing line added$/)
  assert.notEqual(text(f.delivered()[1]!), text(f.delivered()[0]!), "each session's line has its own link")
  const receipt = f.turns.filter(turn => turn.name === "chat").at(-1)!
  assert.match(words(receipt.context), /continues\W+sha256:[0-9a-f]+/, "the receipt of the send names the session that continues the ended one")
  assert.ok(words(receipt.context).includes(reference(first).slice(0, 12)), "and the one it continues")
})

test("many sessions of every kind at once end where they belong, once each, with the chat never generating unasked", { timeout: 60_000 }, async () => {
  for (const [seed, tasks, calls] of [[1, 6, 2], [2, 9, 3], [3, 4, 0]] as const) {
    const report = await stress(seed, tasks, calls)
    assert.deepEqual(report.failures, [], `seed ${seed}: ${report.failures.join("; ")}`)
    assert.equal(report.delivered, tasks + calls + report.continued)
  }
})

test("a program that declares itself a session runs as one however it is invoked: a raw call on the task launches it and the receipt names the session", { timeout: 10_000 }, async t => {
  let f!: Awaited<ReturnType<typeof scenario>>
  f = await scenario(turn => {
    if (turn.name === "chat") return launched(turn.context).length ? ScriptedModel.say("Underway") : ScriptedModel.call("call", { tool: ref(f.task), argument: { request: "Count the chairs" } })
    return ScriptedModel.say("Twelve chairs")
  })
  t.after(() => f.close())
  await f.say("Count the chairs")
  await until(() => f.delivered().length === 1)
  await f.settled()
  assert.equal(f.world.sessions({ ended: true }).slice(1).length, 1, "the call made a session, not a child")
  assert.equal(f.world.sessions({ ended: true })[1]!.status, "terminal")
  assert.match(text(f.delivered()[0]!), /^Twelve chairs$/)
  const receipt = f.turns.filter(turn => turn.name === "chat").at(-1)!
  assert.match(words(receipt.context), /sessid\W+sha256:[0-9a-f]+/, "the receipt of the call is the launch's: the session's identity")
  assert.ok(f.turns.some(turn => turn.name === "chat" && heardResults(turn.context).length > 0), "the caller consumed the returned result")
})

test("routine return delivery is independent of assistant speaking and presentation classifiers", { timeout: 10000 }, async t => {
  let f!: Awaited<ReturnType<typeof scenario>>
  let classifications = 0
  f = await scenario(turn => {
    if (turn.name === "chat") return ScriptedModel.say("Chat")
    if (turn.name === "speaking") { classifications++; return ScriptedModel.say(JSON.stringify({ now: { type: "noul", noul: 0 } })) }
    if (turn.name === "voice") {
      const results = heardResults(turn.context)
      if (results.length) return spoken(results.join(" "))
      if (launched(turn.context).length) return spoken("Underway")
      return /weather/.test(words(turn.context)) ? f.launch("Weather") : parked
    }
    return ScriptedModel.say("Lisbon: clear")
  }, { speaking: {} })
  t.after(() => f.close())
  const call = await f.startCall()
  await f.world.acceptTo(call, [{ kind: "text", text: "weather" }])
  await until(() => f.turns.some(turn => turn.name === "voice" && heardResults(turn.context).length > 0))
  assert.equal(classifications, 0, "application roles cannot intercept an invocation result")
  assert.equal(f.delivered().length, 1)
  assert.equal(f.delivered()[0]!.to, reference(call))
  assert.equal(f.turns.filter(turn => turn.name === "chat").length, 0)
  await f.hangUp(call)
  await f.settled()
})

test("the machine routes a request at the task's door: words that go on with a running task land on its line, a new subject is a task of its own, and a task that ended goes on in a continuation", { timeout: 15_000 }, async t => {
  let f!: Awaited<ReturnType<typeof scenario>>
  const asks: string[] = []
  f = await scenario(turn => {
    if (turn.name === "chat") {
      const heard = words(turn.context)
      // The chat asks for work as it comes, by the one verb: the machine decides where each request lives.
      if (/Only morning/.test(heard) && !/asked-morning/.test(heard)) return ScriptedModel.call("task", { request: "Only morning departures, please. asked-morning" })
      if (/weather in Porto/.test(heard) && !/asked-porto/.test(heard)) return ScriptedModel.call("task", { request: "What is the weather in Porto? asked-porto" })
      if (/Add the baggage/.test(heard) && !/asked-baggage/.test(heard)) return ScriptedModel.call("task", { request: "Add the baggage prices too. asked-baggage" })
      if (launched(turn.context).length === 0) return f.launch("Find flights to Lisbon this Friday")
      return ScriptedModel.say("Underway")
    }
    if (turn.name === "routing") {
      // The classifier as the script plays it, one ask over every task of the line: the same subject goes on with
      // the flights task under whatever slot it stands, another subject is new.
      const ask = parseJson(turn.context.argument?.text ?? "{}") as { request?: string; tasks?: { slot: string; request?: string }[] } | null
      asks.push(`${ask?.request ?? ""} @ ${(ask?.tasks ?? []).map(task => `${task.slot}=${task.request ?? ""}`).join(";")}`)
      const flights = /Porto/.test(ask?.request ?? "") ? undefined : (ask?.tasks ?? []).find(task => /flights/i.test(task.request ?? ""))
      const route = flights?.slot ?? "new"
      return ScriptedModel.say(JSON.stringify({ route: { type: "choice", choice: route, probabilities: { [route]: 0.92, ...(route === "new" ? {} : { new: 0.08 }) }, confidence: 0.92 } }))
    }
    if (turn.name === "task") {
      // A task's request rides in its argument, the words it hears in its messages.
      const heard = `${turn.context.argument?.text ?? ""} ${words(turn.context)}`
      // The flights task stores a screen at its first step and waits for words, ends once it hears the morning
      // condition, and a continuation of it answers the baggage request; the Porto task answers at once.
      if (/Porto/.test(heard)) return ScriptedModel.say("Porto: 19 degrees, overcast")
      if (/baggage/.test(heard)) return ScriptedModel.say("Baggage: 25 EUR on FR, included on TP")
      if (/Only morning/.test(heard)) return ScriptedModel.say("Morning flights: TP 1234 06:40, TP 1240 09:15")
      if (!/Lisbon board/.test(heard)) return ScriptedModel.call("store", { value: { title: "Lisbon board", url: "https://example.com/lisbon" } })
      return parked
    }
    return parked
  }, { routing: { timeoutMs: 3000 } })
  t.after(() => f.close())
  assert.ok(f.routing!.offered)
  const probe = (): string => `tasks=${f.world.sessionsView({ ended: true }).filter(session => session.name === "task").map(session => `${session.request?.slice(0, 20)}:${session.status}`).join("|")} asks=${asks.join("|")} turns=${f.turns.map(turn => turn.name).join(",")} continues=${f.trace.filter(event => event.kind === "machine.routing").length} delivered=${f.delivered().length}`
  const stage = async (name: string, condition: () => boolean): Promise<void> => { await until(condition, 6000).catch(() => { throw new Error(`${name}: ${probe()}`) }) }
  await f.say("Find flights to Lisbon this Friday.")
  await stage("the flights task", () => f.world.sessionsView().some(session => session.name === "task"))
  const flights = f.world.sessionsView().find(session => session.name === "task")!
  assert.equal(flights.request, "Find flights to Lisbon this Friday")
  await stage("the stored screen", () => f.world.sessionsView().some(session => session.sessid.equals(flights.sessid) && session.made !== undefined && !session.busy))
  // A condition on the running search: the machine continues it, the flights task hears it on its line, no new session.
  await f.say("Only morning departures, please.")
  await stage("the continued words", () => f.world.compile(flights.sessid).messages.some(message => message.role === "user" && message.origin?.via === "runtime:route"))
  const continued = f.world.compile(flights.sessid).messages.find(message => message.role === "user" && message.origin?.via === "runtime:route")!
  assert.match(text(continued), /^Only morning departures/, "the request's words, as the line said them")
  assert.equal(f.world.sessionsView({ ended: true }).filter(session => session.name === "task").length, 1, "no task of its own")
  assert.deepEqual(asks, ["Only morning departures, please. asked-morning @ first=Find flights to Lisbon this Friday"], "asked once, the one candidate under the first slot")
  const receipt = f.turns.filter(turn => turn.name === "chat").at(-1)!
  assert.match(words(receipt.context), /\\"continued\\":true/, "the receipt says the request joined a session")
  // The receipt says what stands where the words went, as the one view reads that session: the line that asked has
  // something true to say of the task, never a bare `continued`.
  const joined = machineValues(receipt.context).flatMap(value => isJsonObject(value) && isJsonObject(value["result"]) && isJsonObject(value["result"]["value"]) && value["result"]["value"]["continued"] === true ? [value["result"]["value"]] : []).at(-1)!
  assert.deepEqual({ state: joined["state"], doing: joined["doing"], made: joined["made"] }, { state: "waiting for input", doing: "calling store", made: ["screen: Lisbon board"] })
  await stage("the first ending", () => f.delivered().length === 1)
  assert.match(text(f.delivered()[0]!), /Morning flights/)
  // Another subject: the routing says new, and the request is a task of its own.
  await f.say("And what is the weather in Porto?")
  await stage("the Porto ending", () => f.delivered().length === 2)
  assert.equal(f.world.sessionsView({ ended: true }).filter(session => session.name === "task").length, 2, "a task of its own")
  assert.match(text(f.delivered()[1]!), /Porto: 19 degrees/)
  // The flights task ended; a request that goes on with it lands in a continuation whose argument names it.
  await f.say("Add the baggage prices too.")
  await stage("the baggage ending", () => f.delivered().length === 3)
  const tasks = f.world.sessionsView({ ended: true }).filter(session => session.name === "task")
  assert.equal(tasks.length, 3)
  const continuation = tasks.at(-1)!
  const origin = readEvent(f.memory, continuation.sessid)
  assert.ok(origin.kind === "origin")
  const argument = parseJson(new TextDecoder().decode(f.memory.get(origin.argument)!.data())) as { continues?: string }
  assert.equal(argument.continues, ref(f.world.sessions({ ended: true }).find(session => session.sessid.equals(flights.sessid))!.head), "the continuation carries the completed history")
  assert.match(text(f.delivered()[2]!), /Baggage: 25 EUR/)
  assert.equal(asks.length, 3, `one ask per request, however many tasks stand: ${asks.join(" | ")}`)
  assert.ok(/baggage/.test(asks[2]!) && /flights/i.test(asks[2]!) && /Porto/.test(asks[2]!), "the baggage words were asked over both tasks of the line at once, the ended flights task among them")
})

test("the routing stands at the task's door on a call's line too: the voice asks for work twice, the second request lands on the first task", { timeout: 15_000 }, async t => {
  let f!: Awaited<ReturnType<typeof scenario>>
  let strayed: string | undefined
  const asks: string[] = []
  f = await scenario(turn => {
    if (turn.name === "chat") return ScriptedModel.say("Chat")
    if (turn.name === "voice") {
      const heard = words(turn.context)
      // The voice names a message of its window as what the request continues: a `continues` that names no task of
      // the line answers nothing, so the classifier is asked all the same.
      const message = turn.context.messages.flatMap(held => "address" in held && typeof held.address === "string" ? [held.address] : []).at(-1)
      if (/Only morning/.test(heard) && !/asked-morning/.test(heard)) { strayed = message; return ScriptedModel.call("task", { request: "Only morning departures, please. asked-morning", ...(message === undefined ? {} : { continues: message }) }) }
      if (/flights/.test(heard) && launched(turn.context).length === 0) return f.launch("Find flights to Lisbon this Friday")
      return parked
    }
    if (turn.name === "routing") {
      const ask = parseJson(turn.context.argument?.text ?? "{}") as { request?: string; tasks?: { slot: string; request?: string }[] } | null
      asks.push(`${ask?.request ?? ""} @ ${(ask?.tasks ?? []).map(task => `${task.slot}=${task.request ?? ""}`).join(";")}`)
      return ScriptedModel.say(JSON.stringify({ route: { type: "choice", choice: "first", probabilities: { first: 0.9, new: 0.1 }, confidence: 0.9 } }))
    }
    if (turn.name === "task") {
      const heard = `${turn.context.argument?.text ?? ""} ${words(turn.context)}`
      if (/Only morning/.test(heard)) return ScriptedModel.say("Morning flights: TP 1234 06:40")
      return parked
    }
    return parked
  }, { routing: { timeoutMs: 3000 } })
  t.after(() => f.close())
  const probe = (): string => `tasks=${f.world.sessionsView({ ended: true }).filter(session => session.name === "task").map(session => `${session.request?.slice(0, 20)}:${session.status}`).join("|")} asks=${asks.join("|")} turns=${f.turns.map(turn => turn.name).join(",")} continues=${f.trace.filter(event => event.kind === "machine.routing").length}`
  const stage = async (name: string, condition: () => boolean): Promise<void> => { await until(condition, 6000).catch(() => { throw new Error(`${name}: ${probe()}`) }) }
  const call = await f.startCall({ conversation: {} })
  await f.world.acceptTo(call, [{ kind: "text", text: "Find me flights to Lisbon this Friday." }])
  await stage("the flights task", () => f.world.sessionsView().some(session => session.name === "task"))
  const flights = f.world.sessionsView().find(session => session.name === "task")!
  assert.ok(flights.launcher!.equals(call), "launched by the call")
  await f.world.acceptTo(call, [{ kind: "text", text: "Only morning departures, please." }])
  await stage("the continued words", () => f.world.compile(flights.sessid).messages.some(message => message.role === "user" && message.origin?.via === "runtime:route"))
  assert.equal(f.world.sessionsView({ ended: true }).filter(session => session.name === "task").length, 1, "no task of its own")
  assert.deepEqual(asks, ["Only morning departures, please. asked-morning @ first=Find flights to Lisbon this Friday"])
  assert.match(strayed ?? "", /^sha256:/, "the request named a message as what it continues, and was asked about all the same")
  // The one view says what a session holds and heard, so a classifier and a model tell sessions apart by more than
  // their first words: the call's line holds the task it asked for, the task heard the words routed into it.
  const view = f.world.sessionsView({ ended: true })
  assert.deepEqual(view.find(session => session.sessid.equals(flights.sessid))!.heard, ["Only morning departures, please. asked-morning"], "the task's subject moved with the refinement it took")
  assert.match(view.find(session => session.sessid.equals(flights.sessid))!.doing ?? "", /^ended: Morning flights/, "an ended task says how it ended, so a request that goes on with what it found is routed by that")
  assert.ok(view.find(session => session.sessid.equals(call))!.holds!.some(held => held === "task: Find flights to Lisbon this Friday"), "a call's line holds what its calls were about")
  await stage("the ending", () => f.delivered().length === 1)
  await f.hangUp(call)
})

test("a line interrupts a task on the person's word: the task ends cancelled at once, reports nothing, and the chat keeps the fact as the machine's data", { timeout: 15_000 }, async t => {
  let f!: Awaited<ReturnType<typeof scenario>>
  f = await scenario(turn => {
    if (turn.name === "chat") {
      const heard = words(turn.context)
      const open = launched(turn.context)
      if (/Never mind/.test(heard) && open.length === 1 && !holds(turn.context, "interrupted")) return ScriptedModel.call("interrupt", { session: open[0]!, reason: "the person no longer wants it" })
      if (holds(turn.context, "interrupted")) return ScriptedModel.say("Stopped")
      if (open.length === 0) return f.launch("Find flights to Lisbon this Friday")
      return ScriptedModel.say("Underway")
    }
    return parked
  })
  t.after(() => f.close())
  await f.say("Find me flights to Lisbon this Friday.")
  await until(() => f.world.sessionsView().some(session => session.name === "task"), 6000)
  const task = f.world.sessionsView().find(session => session.name === "task")!
  await f.say("Never mind the flights.")
  await until(() => f.world.sessionsView({ ended: true }).some(session => session.sessid.equals(task.sessid) && session.status === "terminal"), 6000)
  const ended = f.world.sessionsView({ ended: true }).find(session => session.sessid.equals(task.sessid))!
  assert.deepEqual(ended.cancelled, { cancelled: true, by: ref(f.world.sessions({ ended: true })[0]!.sessid), reason: "the person no longer wants it" }, "cancelled by the chat line, with its reason")
  assert.ok(!f.world.sessionsView().some(session => session.sessid.equals(task.sessid)), "an interrupted task leaves the open sessions")
  await until(() => holds(f.world.compile(f.world.sessions({ ended: true })[0]!.sessid), "cancelled"), 6000)
  assert.equal(f.delivered().length, 0, "a cancelled task reports nothing to the person's feed")
  assert.ok(holds(f.world.compile(f.world.sessions({ ended: true })[0]!.sessid), "interrupted"), "the receipt names what ended")
  await assert.rejects(f.sessions.interrupt(task.sessid), /ended already/, "a task that ended is not interrupted again")
})

test("the person's Stop on a task a call asked for ends it cancelled: the call learns it as data and is not woken, nothing is held to be spoken, and a call itself is never interrupted", { timeout: 15_000 }, async t => {
  let f!: Awaited<ReturnType<typeof scenario>>
  let held = 0
  f = await scenario(turn => {
    if (turn.name === "chat") return ScriptedModel.say("Chat")
    if (turn.name === "voice") {
      const heard = words(turn.context)
      if (/flights/.test(heard) && launched(turn.context).length === 0) return f.launch("Find flights to Lisbon this Friday")
      return parked
    }
    if (turn.name === "speaking") { held++; return ScriptedModel.say(JSON.stringify({ now: { type: "noul", noul: 0.9 }, urgency: { type: "score", score: 1, probabilities: { "1": 1 }, confidence: 1 } })) }
    return parked
  }, { speaking: {} })
  t.after(() => f.close())
  const call = await f.startCall({ conversation: {} })
  await f.world.acceptTo(call, [{ kind: "text", text: "Find me flights to Lisbon this Friday." }])
  await until(() => f.world.sessionsView().some(session => session.name === "task"), 6000)
  const task = f.world.sessionsView().find(session => session.name === "task")!
  const voiceTurns = f.turns.filter(turn => turn.name === "voice").length
  assert.equal(await f.sessions.interrupt(task.sessid), true, "the person's Stop ends the task")
  await until(() => holds(f.world.compile(call), "cancelled"), 6000)
  assert.deepEqual(f.world.sessionsView({ ended: true }).find(session => session.sessid.equals(task.sessid))!.cancelled, { cancelled: true, by: "person" })
  for (let n = 0; n < 40; n++) await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.turns.filter(turn => turn.name === "voice").length, voiceTurns, "the call learns of the cancellation as data and is not woken to speak of it")
  assert.equal(held, 0, "nothing is held for the call to say")
  assert.equal(f.delivered().length, 0, "and nothing reaches the person's feed")
  await assert.rejects(f.sessions.interrupt(call), /hangs up/, "a call ends only by the person's hangup")
  await f.hangUp(call)
})

test("a generation that asks for work and interrupts a task in one batch never routes the work into that task: the correction of a misheard request starts a task of its own", { timeout: 15_000 }, async t => {
  let f!: Awaited<ReturnType<typeof scenario>>
  const asks: string[] = []
  f = await scenario(turn => {
    if (turn.name === "chat") {
      const heard = words(turn.context)
      const open = launched(turn.context)
      // The worst order: the work is asked for first, the interruption second, in one generation.
      if (/I said AI agents/.test(heard) && open.length === 1 && !holds(turn.context, "interrupted")) return { finishReason: "tool" as const, items: [
        { kind: "call" as const, tool: "task", arguments: { request: "Find the latest news about AI agents" } },
        { kind: "call" as const, tool: "interrupt", arguments: { session: open[0]!, reason: "misheard" } }] }
      if (open.length === 0) return f.launch("Find the latest news about foreign agents")
      return ScriptedModel.say("Underway")
    }
    if (turn.name === "routing") {
      // A classifier that would send the correction into the task it corrects, as the seed's words allow.
      const ask = parseJson(turn.context.argument?.text ?? "{}") as { tasks?: { slot: string; request?: string }[] } | null
      asks.push((ask?.tasks ?? []).map(task => task.request ?? "").join(";"))
      return ScriptedModel.say(JSON.stringify({ route: { type: "choice", choice: "first", probabilities: { first: 0.95, new: 0.05 }, confidence: 0.95 } }))
    }
    return parked
  }, { routing: { timeoutMs: 3000 } })
  t.after(() => f.close())
  await f.say("Find me the latest news about foreign agents.")
  await until(() => f.world.sessionsView().some(session => session.name === "task"), 6000)
  const wrong = f.world.sessionsView().find(session => session.name === "task")!
  await f.say("No, stop that. I said AI agents.")
  await until(() => f.world.sessionsView({ ended: true }).filter(session => session.name === "task").length === 2, 6000)
  const tasks = f.world.sessionsView({ ended: true }).filter(session => session.name === "task")
  assert.ok(tasks.find(session => session.sessid.equals(wrong.sessid))!.cancelled !== undefined, "the misheard task is cancelled")
  const right = tasks.find(session => !session.sessid.equals(wrong.sessid))!
  assert.equal(right.request, "Find the latest news about AI agents", "the correction is a task of its own")
  assert.notEqual(right.status, "terminal", "and it lives: it never rode into the task that was cut")
  assert.deepEqual(asks, [], "the interrupted task was no candidate, so nothing was asked")
  assert.equal(f.world.sessionsView({ ended: true }).find(session => session.sessid.equals(wrong.sessid))!.heard, undefined, "the wrong task heard nothing of the correction")
})

test("a refinement after a task's ending is asked with task and goes on in its continuation: send caller names nothing on a root no computation messaged, and a task the person interrupted is never gone on with by a message", { timeout: 15_000 }, async t => {
  let f!: Awaited<ReturnType<typeof scenario>>
  let step = 0, refusedSend = false
  let laptops: Address | undefined
  f = await scenario(turn => {
    if (turn.name === "chat") {
      const heard = words(turn.context)
      if (/fourth laptop/.test(heard) && laptops !== undefined && !refusedSend) { refusedSend = true; return ScriptedModel.call("send", { to: ref(laptops), value: "Add a fourth laptop." }) }
      if (launched(turn.context).length === 0) return f.launch("Find flights from Berlin to Lisbon this Friday")
      // The line first answers the ending with send caller, is refused in words that say the road, and takes it.
      if (/Only morning/.test(heard) && step === 0) { step = 1; return ScriptedModel.call("send", { to: "caller", value: "Only morning departures, please." }) }
      if (step === 1) { step = 2; return ScriptedModel.call("task", { request: "Only morning departures, please." }) }
      return ScriptedModel.say("Underway")
    }
    if (turn.name === "routing") return ScriptedModel.say(JSON.stringify({ route: { type: "choice", choice: "first", probabilities: { first: 0.95, new: 0.05 }, confidence: 0.95 } }))
    if (turn.name === "task") {
      const heard = `${turn.context.argument?.text ?? ""} ${words(turn.context)}`
      return /Only morning/.test(heard) ? ScriptedModel.say("Morning flights: TP 1234 06:40") : ScriptedModel.say("Five flights on Friday, the first at 06:40")
    }
    return parked
  }, { routing: { timeoutMs: 3000 } })
  t.after(() => f.close())
  await f.say("Find me flights from Berlin to Lisbon this Friday.")
  await until(() => f.delivered().length === 1, 6000)
  const first = f.world.sessionsView({ ended: true }).find(session => session.name === "task")!
  assert.equal(first.status, "terminal", "the task ended and its ending stands on the chat line")
  await f.say("Only morning departures, please.")
  await until(() => f.delivered().length === 2, 6000)
  const errors = machineValues(f.world.compile(f.world.sessions({ ended: true })[0]!.sessid)).flatMap(value => isJsonObject(value) && isJsonObject(value["result"]) && isJsonObject(value["result"]["value"]) && typeof value["result"]["value"]["error"] === "string" ? [value["result"]["value"]["error"]] : [])
  assert.match(errors[0] ?? "", /invoke the routine that owns it with its declared arguments/, "a delivered ending is no message to answer: the refusal says the road")
  const tasks = f.world.sessionsView({ ended: true }).filter(session => session.name === "task")
  assert.equal(tasks.length, 2, "asked with task, the words went on in a continuation of the task that ended")
  const continuation = tasks.find(session => !session.sessid.equals(first.sessid))!
  const argument = parseJson(new TextDecoder().decode(f.memory.get((readEvent(f.memory, continuation.sessid) as { argument: Address }).argument)!.data())) as { continues?: string }
  assert.equal(argument.continues, ref(f.world.sessions({ ended: true }).find(session => session.sessid.equals(first.sessid))!.head), "its argument names the last head of the task it continues")
  // A task the person interrupted is not gone on with by a message: the receipt says why, and nothing is launched.
  laptops = await f.world.launch(f.task, appendValue(f.memory, { request: "Compare three laptops" }))
  assert.equal(await f.sessions.interrupt(laptops), true)
  await until(() => f.world.sessionsView({ ended: true }).find(session => session.sessid.equals(laptops!))?.cancelled !== undefined, 6000)
  const before = f.world.sessionsView({ ended: true }).length
  await f.say("Add a fourth laptop to the comparison.")
  await until(() => refusedSend, 6000)
  await until(() => !f.world.busy, 6000)
  assert.equal(f.world.sessionsView({ ended: true }).length, before, "no continuation of a task the person turned down")
  const receipts = machineValues(f.world.compile(f.world.sessions({ ended: true })[0]!.sessid)).flatMap(value => isJsonObject(value) && isJsonObject(value["result"]) && isJsonObject(value["result"]["value"]) ? [value["result"]["value"]] : [])
  assert.ok(receipts.some(receipt => receipt["delivered"] === false && typeof receipt["reason"] === "string" && receipt["reason"].startsWith("computation_cancelled")), `the receipt says the person interrupted it: ${JSON.stringify(receipts)}`)
})

test("a root that sends to caller before anyone messaged it is told what would work: the open sessions by reference and request, and how to invoke the owning routine", { timeout: 15_000 }, async t => {
  let f!: Awaited<ReturnType<typeof scenario>>
  let tried = false
  f = await scenario(turn => {
    if (turn.name === "chat") {
      if (launched(turn.context).length === 0) return f.launch("Find flights from Berlin to Lisbon this Friday")
      if (/Only morning/.test(words(turn.context)) && !tried) { tried = true; return ScriptedModel.call("send", { to: "caller", value: "Only morning departures." }) }
      return ScriptedModel.say("Underway")
    }
    return parked
  })
  t.after(() => f.close())
  await f.say("Find me flights from Berlin to Lisbon this Friday.")
  await until(() => f.world.sessionsView().some(session => session.name === "task"), 6000)
  const task = f.world.sessionsView().find(session => session.name === "task")!
  await f.say("Only morning departures, please.")
  const refusal = (): string | undefined => machineValues(f.world.compile(f.world.sessions({ ended: true })[0]!.sessid)).flatMap(value => isJsonObject(value) && isJsonObject(value["result"]) && isJsonObject(value["result"]["value"]) && typeof value["result"]["value"]["error"] === "string" ? [value["result"]["value"]["error"]] : [])[0]
  await until(() => refusal() !== undefined, 6000)
  assert.match(refusal()!, /no caller and no computation has messaged it/)
  assert.ok(refusal()!.includes(task.sessid.toString().slice(0, 12)), "the refusal names the open session by its reference")
  assert.match(refusal()!, /Find flights from Berlin to Lisbon this Friday/, "with what it was asked")
  assert.match(refusal()!, /invoke the routine that owns it/, "and says the road a refinement takes")
})

test("a route with no classifier answer refuses the invocation without launching a duplicate task or claiming delivery", { timeout: 15_000 }, async t => {
  let f!: Awaited<ReturnType<typeof scenario>>
  f = await scenario(turn => {
    if (turn.name === "chat") return ScriptedModel.say("Chat")
    if (turn.name === "voice") {
      const heard = words(turn.context)
      if (/Only morning/.test(heard) && !/asked-morning/.test(heard)) return ScriptedModel.call("task", { request: "Only morning departures, please. asked-morning" })
      if (/flights/.test(heard) && launched(turn.context).length === 0) return f.launch("Find flights to Lisbon this Friday")
      return parked
    }
    // A classifier that would route the words into the task, but answers after the call's bound has run out.
    if (turn.name === "routing") {
      return new Promise(resolve => setTimeout(() => resolve(ScriptedModel.say(JSON.stringify({ route: { type: "choice", choice: "first", probabilities: { first: 0.95, new: 0.05 } } }))), 1500)) as never
    }
    return parked
  }, { routing: { timeoutMs: 10_000, liveTimeoutMs: 150, live: () => true } })
  t.after(() => f.close())
  const call = await f.startCall({ conversation: {} })
  await f.world.acceptTo(call, [{ kind: "text", text: "Find me flights to Lisbon this Friday." }])
  await until(() => f.world.sessionsView().some(session => session.name === "task"), 6000)
  const began = performance.now()
  await f.world.acceptTo(call, [{ kind: "text", text: "Only morning departures, please." }])
  const refused = () => f.trace.some(event => event.kind === "machine.tool.end" && event.name === "task" && event.outcome === "failure" && event.reason?.includes("No task was started"))
  for (let attempt = 0; attempt < 100 && !refused(); attempt++) await new Promise(resolve => setTimeout(resolve, 10))
  assert.ok(refused(), "the tool returns an explicit routing refusal")
  assert.equal(f.world.sessionsView({ ended: true }).filter(session => session.name === "task").length, 1)
  assert.ok(performance.now() - began < 1200, `the receipt came within the call's bound, not the classifier's time: ${Math.round(performance.now() - began)} ms`)
  assert.equal(f.trace.filter(event => event.kind === "machine.routing").length, 0, "missing routing evidence is not delivery")
  await f.hangUp(call)
})

test("a task that fails ends failed, one fact every reader reads: the view, the chat woken to tell the person in its own words while the waking publication stays out of the feed and the notices, and the routing, which goes on with it as with an ended one", { timeout: 15_000 }, async t => {
  // Phone tape 2026-09-20T00:22-00:25Z: a task's generation failed after 165 s, its return was the machine's
  // `{"error":"invalid_model_request"}`, and nothing anywhere said so.
  let f!: Awaited<ReturnType<typeof scenario>>
  let attempts = 0
  const asks: { status?: string }[][] = []
  f = await scenario(turn => {
    if (turn.name === "chat") {
      const heard = words(turn.context)
      if (/Run it again/.test(heard) && !/asked-again/.test(heard)) return ScriptedModel.call("task", { request: "Build the landing page again. asked-again" })
      if (holds(turn.context, "error")) return ScriptedModel.say("The page did not get built, nothing was made. Shall I run it again?")
      return launched(turn.context).length ? ScriptedModel.say("Underway") : f.launch("Build a landing page")
    }
    if (turn.name === "routing") {
      const ask = parseJson(turn.context.argument?.text ?? "{}") as { tasks?: { slot: string; status?: string }[] } | null
      asks.push(ask?.tasks ?? [])
      return ScriptedModel.say(JSON.stringify({ route: { type: "choice", choice: "first", probabilities: { first: 0.93, new: 0.07 }, confidence: 0.93 } }))
    }
    if (++attempts === 1) throw new Error("invalid_model_request")
    return ScriptedModel.say("The landing page is built")
  }, { routing: { timeoutMs: 3000 } })
  t.after(() => f.close())
  await f.say("Build a landing page")
  // The failure's publication wakes the chat and is not a message of the feed, so the view is what says it ended.
  await until(() => f.world.sessionsView({ ended: true }).some(session => session.name === "task" && session.failed !== undefined))
  // The one view: failed with the head of the fault, never cancelled, and the model's reading of it says so.
  const failed = f.world.sessionsView({ ended: true }).find(session => session.name === "task")!
  assert.deepEqual(failed.failed, { failed: true, reason: "invalid_model_request" })
  assert.equal(failed.cancelled, undefined, "exactly one of the three")
  // The feed and the notices: the failure's publication WAKES the chat, so it is the model's input and not the person's
  // message; the chat's own words about it are what the person reads and what raises the notice. The machine's words
  // stay in the value the chat reads, plain and never the error object.
  const shown = new Conversation(f.world).page(f.world.head).messages
  assert.ok(!shown.some(message => message.role === "assistant" && /The task failed before it finished/.test(text(message))), "a publication that wakes the line is not shown")
  const asked = shown.find(message => message.role === "user" && !("source" in message))!
  const page = await new Notices(f.world).page(f.world.head, (await import("../memory/address.ts")).Address.parse(asked.id), false)
  assert.ok(!page.notices.some(notice => /The task failed before it finished/.test(notice.body)), `no notice of the machine's own words: ${JSON.stringify(page.notices)}`)
  // The requester's wake: the chat, which asked, generates for the failure and reads it as data with the reason.
  await until(() => f.turns.some(turn => turn.name === "chat" && holds(turn.context, "error")))
  await f.settled()
  const woken = f.turns.filter(turn => turn.name === "chat" && holds(turn.context, "error"))
  assert.equal(woken.length, 1, "woken once for the failure")
  const value = machineValues(woken[0]!.context).find(value => isJsonObject(value) && typeof value["error"] === "string") as Record<string, Json>
  assert.equal(value["error"], "invalid_model_request")
  assert.equal(value["link"], undefined)
  await f.settled()
  assert.equal(f.turns.filter(turn => turn.name === "chat" && holds(turn.context, "error")).length, 1, "delivered once: a second delivery wakes nobody")
  assert.equal(f.delivered().length, 1, "the failed result was delivered to the caller")
  // The routing: a failed task is a candidate as an ended one is, says it failed, and the request goes on in its continuation.
  await f.say("Run it again")
  // The second run returns through the same input path.
  await until(() => f.delivered().length === 2, 6000)
  assert.deepEqual(asks.map(tasks => tasks.map(task => task.status)), [["failed"]], "the failed task stood in the routing's ask, as failed")
  const tasks = f.world.sessionsView({ ended: true }).filter(session => session.name === "task")
  assert.equal(tasks.length, 2)
  const origin = readEvent(f.memory, tasks[1]!.sessid)
  assert.ok(origin.kind === "origin")
  assert.equal((parseJson(new TextDecoder().decode(f.memory.get(origin.argument)!.data())) as { continues?: string }).continues, ref(f.world.sessions({ ended: true }).find(session => session.sessid.equals(failed.sessid))!.head), "the continuation includes the work before the failure")
  assert.equal(tasks[1]!.failed, undefined, "the second run returned")
  // The receipt of the request that went on with it says how that session stood, as the one view reads it.
  const joined = f.turns.filter(turn => turn.name === "chat").flatMap(turn => machineValues(turn.context)).flatMap(value => isJsonObject(value) && isJsonObject(value["result"]) && isJsonObject(value["result"]["value"]) && value["result"]["value"]["continued"] === true ? [value["result"]["value"]] : []).at(-1)!
  assert.deepEqual({ state: joined["state"], reason: joined["reason"] }, { state: "failed", reason: "invalid_model_request" })
  assert.match(text(f.delivered()[1]!), /^The landing page is built/)
})

test("a call's task that fails wakes the call, which asked, with the machine's words and the reason, and never the chat", { timeout: 15_000 }, async t => {
  let f!: Awaited<ReturnType<typeof scenario>>
  f = await scenario(turn => {
    if (turn.name === "chat") return ScriptedModel.say("Chat answer")
    if (turn.name === "voice") {
      if (holds(turn.context, "error")) return spoken("The requested work failed")
      if (launched(turn.context).length) return spoken("Underway")
      return /weather/.test(words(turn.context)) ? f.launch("What is the weather in Lisbon") : parked
    }
    // The task stores a screen, and its next generation fails.
    if (!/Lisbon board/.test(words(turn.context))) return ScriptedModel.call("store", { value: { title: "Lisbon board", url: "https://example.com/lisbon" } })
    throw new Error("computation_step_limit")
  })
  t.after(() => f.close())
  const call = await f.startCall({ conversation: {} })
  await f.world.acceptTo(call, [{ kind: "text", text: "What is the weather in Lisbon?" }])
  await until(() => f.turns.some(turn => turn.name === "voice" && holds(turn.context, "error")))
  const heard = f.turns.find(turn => turn.name === "voice" && holds(turn.context, "error"))!
  const error = machineValues(heard.context).find(value => isJsonObject(value) && typeof value["error"] === "string") as Record<string, Json>
  assert.equal(error["error"], "computation_step_limit")
  assert.equal(f.delivered()[0]!.to, reference(call))
  await until(() => f.delivered().length === 1)
  await f.hangUp(call)
  await f.settled()
  assert.equal(f.turns.filter(turn => turn.name === "chat").length, 0, "the chat never generated: the call asked and told the person")
})

test("a task title comes from its argument; deterministic calls receive their explicitly mapped arguments", { timeout: 15_000 }, async t => {
  // Phone tape 2026-09-20T00:22-00:25Z: seven typed words, a 1 353-byte specification the chat invented, and both the
  // chip's title and the completion's `request` read the specification.
  const elaboration = "Create a self-contained HTML file with inline CSS and JS: a hero, three sections with invented texts, a footer"
  let f!: Awaited<ReturnType<typeof scenario>>
  f = await scenario(turn => {
    if (turn.name === "chat") {
      const heard = words(turn.context)
      if (/two things/.test(heard) && !/asked-two/.test(heard)) return ScriptedModel.bundle({ tool: "task", args: { request: "The weather in Porto. asked-two" } }, { tool: "task", args: { request: "The flights to Porto. asked-two" } })
      if (/routine is due/.test(heard) && !/asked-routine/.test(heard)) return ScriptedModel.call("task", { request: "Run the morning digest. asked-routine" })
      return launched(turn.context).length ? ScriptedModel.say("Underway") : ScriptedModel.call("task", { title: "Old film website", request: elaboration })
    }
    if (turn.name === "completion") return ScriptedModel.say(JSON.stringify({ covered: { noul: 0.95 }, claimed: { noul: 0.05 }, unfinished: { noul: 0.05 } }))
    return /self-contained HTML/.test(turn.context.argument?.text ?? "") ? ScriptedModel.say("The site stands") : ScriptedModel.say("Done")
  }, { completion: {} })
  t.after(() => f.close())
  await f.say("make a site  in the style of an old film")
  await until(() => f.delivered().length === 1)
  const site = f.world.sessionsView({ ended: true }).find(session => session.name === "task")!
  assert.equal(site.asked, "make a site in the style of an old film", "the view binds the input the asking generation answered")
  assert.equal(site.request, elaboration, "and keeps what the line passed the task beside it")
  assert.equal(site.title, "Old film website", "the model supplies the display title independently of both requests")
  assert.match(text(f.delivered()[0]!), /^The site stands$/)
  assert.match(f.turns.find(turn => turn.name === "task")!.context.argument?.text ?? "", /self-contained HTML/, "the task still receives the elaboration as its argument")
  const checked = JSON.parse(f.turns.find(turn => turn.name === "completion")!.context.argument!.text)
  assert.equal(checked.request, elaboration, "the declaration maps the invocation argument without a hidden task-specific rewrite")
  assert.equal(checked.history[0].argument.request, elaboration)
  // Several tasks asked at once are each a part of the words: only its own request names a part.
  await f.say("two things, please")
  await until(() => f.delivered().length === 3, 6000)
  const parts = f.world.sessionsView({ ended: true }).filter(session => /asked-two/.test(session.request ?? ""))
  assert.deepEqual(parts.map(session => session.asked), [undefined, undefined])
  assert.deepEqual(parts.map(part => part.request).sort(), ["The flights to Porto. asked-two", "The weather in Porto. asked-two"])
  // A generation the machine woke, a routine, a timer, answers no person's words: today's behaviour.
  await f.world.accept([{ kind: "text", text: "The morning routine is due" }], { source: "machine", origin: { via: "timer", from: "morning" } })
  void f.world.resume().catch(() => undefined)
  await until(() => f.delivered().length === 4, 6000)
  const routine = f.world.sessionsView({ ended: true }).find(session => /asked-routine/.test(session.request ?? ""))!
  assert.equal(routine.asked, undefined)
  const last = JSON.parse(f.turns.findLast(turn => turn.name === "completion")!.context.argument!.text)
  assert.equal(last.request, "Run the morning digest. asked-routine")
  assert.equal(last.elaboration, undefined)
})

test("a task reads the person's own words beside the request the chat wrote for them", { timeout: 10_000 }, async t => {
  // Phone 2026-09-20..23: the chat turned seven words into a 1 353-byte specification, and chose a city the person
  // never named; the task worked to the chat's reading. The observation states what the person said.
  let task: Context | undefined
  const f = await scenario(turn => {
    if (turn.name === "chat") return launched(turn.context).length ? ScriptedModel.say("Underway") : f.launch("Build a dark cinematic single-page site with neon accents, fog, glitch effects and a monospace font")
    if (turn.name === "task") { task ??= turn.context; return ScriptedModel.say("Done") }
    return ScriptedModel.say("")
  })
  t.after(() => f.close())
  await f.say("Make a Blade Runner site")
  await until(() => task !== undefined)
  assert.match(JSON.stringify(task!.messages), /What the person said, in their own words\.\*\* Make a Blade Runner site/, "the person's words stand beside the chat's reading of them")
})

test("an ending goes to the line that asked last: a refinement the chat routed into a task a call started brings the result to the chat", { timeout: 10_000 }, async t => {
  // Phone 2026-09-21T22:52Z: the chat routed three refinements into a task a call had started, the result went to the
  // call, which never said it, and the chat that had promised it heard nothing.
  let f!: Awaited<ReturnType<typeof scenario>>
  let refined = false
  f = await scenario(turn => {
    if (turn.name === "voice") {
      if (launched(turn.context).length) return spoken("Underway")
      return /weather/.test(words(turn.context)) ? f.launch("What is the weather in Lisbon") : parked
    }
    if (turn.name === "chat") {
      const task = f.world.sessionsView().find(session => session.name === "task")
      if (!refined && task !== undefined) { refined = true; return ScriptedModel.call("task", { request: "Only the morning, please", continues: ref(task.sessid) }) }
      return ScriptedModel.say("Underway")
    }
    return /Only the morning/.test(words(turn.context)) ? ScriptedModel.say("Lisbon morning: 19 degrees") : parked
  })
  t.after(() => f.close())
  const call = await f.startCall({ conversation: {} })
  await f.world.acceptTo(call, [{ kind: "text", text: "What is the weather in Lisbon?" }])
  await until(() => f.world.sessionsView().some(session => session.name === "task"))
  await f.say("Only the morning, please")
  await until(() => f.delivered().length === 1)
  const [ending] = f.delivered()
  assert.equal(ending!.to, ref(f.world.sessions({ ended: true })[0]!.sessid), "the result goes to the chat, whose request the task took last")
  assert.ok(!f.turns.some(turn => turn.name === "voice" && heardResults(turn.context).length > 0), "the call is not handed a result it no longer asked for")
})
