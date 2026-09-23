import assert from "node:assert/strict"
import test from "node:test"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { readEvent } from "../processor/record.ts"
import { line } from "../processor/registers.ts"
import { reference } from "../processor/references.ts"
import { decodeJson, isJsonObject } from "../utils/json.ts"
import { parked, scenario, until, words } from "../scripts/sessions-scenario.ts"

const tasks = (f: Awaited<ReturnType<typeof scenario>>) => f.world.sessionsView({ ended: true }).filter(session => session.name === "task")

// Stan staging trace 2026-09-23: four `task` calls were refused as "ambiguous" at shares 0.61–0.69 while the chat's
// seed forbids it to choose a destination, so the refusal had no exit; the chat fell back to a download link.
test("a routing classifier in doubt starts work of its own: an answered classifier never refuses", { timeout: 15_000 }, async t => {
  let f!: Awaited<ReturnType<typeof scenario>>
  f = await scenario(turn => {
    if (turn.name === "chat") {
      const heard = words(turn.context)
      if (/catalog page/.test(heard) && !/asked-page/.test(heard)) return ScriptedModel.call("task", { request: "Make a catalog page of the places. asked-page" })
      if (/Find kebab/.test(heard) && !/asked-find/.test(heard)) return ScriptedModel.call("task", { request: "Find kebab places in Madrid. asked-find" })
      return ScriptedModel.say("Underway")
    }
    if (turn.name === "routing") return ScriptedModel.say(JSON.stringify({ route: { type: "choice", choice: "first", probabilities: { first: 0.66, new: 0.34 } } }))
    return parked
  }, { routing: { timeoutMs: 3000 } })
  t.after(() => f.close())
  await f.say("Find kebab places in Madrid.")
  await until(() => tasks(f).length === 1, 6000)
  await f.say("Now a catalog page of them.")
  await until(() => tasks(f).length === 2, 6000)
  assert.ok(!f.trace.some(event => event.kind === "machine.tool.end" && event.name === "task" && event.outcome === "failure"), "no call was refused")
  assert.equal(f.trace.filter(event => event.kind === "machine.routing").length, 0, "the doubtful request joined no task")
  assert.ok(f.trace.some(event => event.kind === "machine.launch" && event.how === "classified_new"), "the launch says how it was decided")
  const declined = line(f.memory, f.machine.head).flatMap(({ event }) => {
    if (event.kind !== "result") return []
    const value = decodeJson(f.memory.get(event.value)!.data())
    return isJsonObject(value) && typeof value["sessid"] === "string" ? [value] : []
  })
  assert.deepEqual(declined.map(value => value["continued"]), [undefined, false], "the doubted request's receipt says no open work took it; the first, with nothing weighed, says nothing")
})

// Stan staging trace 2026-09-23: a relaunch copied the first session's argument and delivered the new words as a routed
// input, so three kebab tasks in a chain carried the first request word for word and the completion check judged the
// third answer against it (`unanswered` ≈0.8, sixty-three times).
test("a relaunch carries the routed request as its own: the continuation's argument, title and check read what is asked now", { timeout: 15_000 }, async t => {
  let f!: Awaited<ReturnType<typeof scenario>>
  f = await scenario(turn => {
    if (turn.name === "chat") {
      const heard = words(turn.context)
      if (/vegetables/.test(heard) && !/asked-veg/.test(heard)) return ScriptedModel.call("task", { request: "Only places where vegetables carry the dish. asked-veg", title: "Vegetable kebabs" })
      if (/Find kebab/.test(heard) && !/asked-find/.test(heard)) return ScriptedModel.call("task", { request: "Find kebab places in Madrid. asked-find", title: "Madrid kebabs" })
      return ScriptedModel.say("Underway")
    }
    if (turn.name === "routing") return ScriptedModel.say(JSON.stringify({ route: { type: "choice", choice: "first", probabilities: { first: 0.92, new: 0.08 } } }))
    if (turn.name === "completion") return ScriptedModel.say(JSON.stringify({ covered: { noul: 0.95 }, claimed: { noul: 0.05 }, unfinished: { noul: 0.05 } }))
    if (turn.name === "task") {
      const heard = `${turn.context.argument?.text ?? ""} ${words(turn.context)}`
      return ScriptedModel.say(/vegetables/.test(heard) ? "Falafeleria, Barganzo, Kinza" : "De Pita Madre, Yunie Kebab")
    }
    return parked
  }, { routing: { timeoutMs: 3000 }, completion: {} })
  t.after(() => f.close())
  await f.say("Find kebab places in Madrid.")
  await until(() => tasks(f).length === 1 && tasks(f)[0]!.status === "terminal", 6000)
  const first = f.world.sessions({ ended: true }).find(session => session.sessid.equals(tasks(f)[0]!.sessid))!
  await f.say("Only places where vegetables carry the dish.")
  await until(() => tasks(f).length === 2 && tasks(f)[1]!.status === "terminal", 6000)
  const continuation = tasks(f).find(session => !session.sessid.equals(first.sessid))!
  const origin = readEvent(f.memory, continuation.sessid)
  assert.ok(origin.kind === "origin")
  const argument = decodeJson(f.memory.get(origin.argument)!.data())
  assert.ok(isJsonObject(argument))
  assert.equal(argument["request"], "Only places where vegetables carry the dish. asked-veg", "the continuation is asked what is asked now")
  assert.equal(argument["title"], "Vegetable kebabs", "and named by the call that asked")
  assert.equal(argument["continues"], reference(first.head), "and reads the ended line for what it did")
  assert.ok(!f.world.compile(continuation.sessid).messages.some(message => message.role === "user" && message.origin?.via === "runtime:route"), "the words arrive once, as the argument, never again as a routed input")
  const checked = JSON.parse(f.turns.findLast(turn => turn.name === "completion")!.context.argument!.text) as { request?: string }
  assert.equal(checked.request, "Only places where vegetables carry the dish. asked-veg", "the check judges the answer against the latest request")
  assert.equal(continuation.request, "Only places where vegetables carry the dish. asked-veg")
})
