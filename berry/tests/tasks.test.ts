import assert from "node:assert/strict"
import test from "node:test"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { reference } from "../processor/references.ts"
import { SESSIONS_VIA } from "../composition/sessions.ts"
import { heardResults, launched, messaged, parked, scenario, spoken, stress, until, words } from "../scripts/sessions-scenario.ts"
import { reference as ref } from "../processor/references.ts"

const text = (message: Readonly<{ content: readonly Readonly<{ kind: string; text?: string }>[] }>): string => message.content.map(part => part.kind === "text" ? part.text ?? "" : "").join("")

test("a task launched from the chat ends in one line of the chat: its words with a link to its session, and the chat never generates for it", { timeout: 10_000 }, async t => {
  let f!: Awaited<ReturnType<typeof scenario>>
  f = await scenario(turn => {
    if (turn.name === "main") return launched(turn.context).length ? ScriptedModel.say("Underway") : f.launch("Find the three latest quotes")
    return ScriptedModel.say("Found three quotes: A, B and C")
  })
  t.after(() => f.close())
  await f.say("Find the three latest quotes")
  await f.settled()
  await until(() => f.delivered().length === 1)
  const [message] = f.delivered()
  assert.match(text(message!), /^Found three quotes: A, B and C\n\n\[Find the three latest quotes\]\(session:sha256:[0-9a-f]{64}\)$/, "the result and a link titled by the request")
  assert.equal(message!.time, "2026-09-18T15:00:00.000Z")
  await f.settled()
  await f.sessions.deliver()
  assert.equal(f.delivered().length, 1, "delivered once")
  assert.equal(f.turns.filter(turn => turn.name === "main").length, 2, "launch, then the word that it is underway; nothing for the delivery")
  assert.equal(f.world.sessions().slice(1).length, 1)
  assert.equal(f.world.sessions()[1]!.status, "terminal")
})

test("a task launched from a call ends on the call's line, waking it, and in the chat with its link; the call speaks the result", { timeout: 10_000 }, async t => {
  let f!: Awaited<ReturnType<typeof scenario>>
  f = await scenario(turn => {
    if (turn.name === "main") return ScriptedModel.say("Chat answer")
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
  const delivery = heard.context.messages.find(message => message.role === "user" && "source" in message && message.origin?.via === SESSIONS_VIA)!
  assert.match(delivery.origin?.from ?? "", /^sha256:[0-9a-f]{64}$/, "the delivery names the task's session as its sender")
  assert.equal(delivery.content[0]!.kind, "data", "the call hears the machine value itself, as the main line does, never words as text")
  assert.ok(heard.context.addresses.includes(delivery.origin!.from!.replace(/^sha256:/, "")), "the task's session the value links stands visible to the call: it can name it, send to it, load what it made")
  await until(() => f.delivered().length === 1)
  assert.match(text(f.delivered()[0]!), /Lisbon: 24 degrees, clear\n\n\[What is the weather in Lisbon\]\(session:sha256:/, "and the chat has the line with the link")
  await f.hangUp(call)
  await f.settled()
  assert.equal(f.turns.filter(turn => turn.name === "main").length, 0, "the chat never generated: the call asked, not the person in the chat")
  assert.equal(f.turns.filter(turn => turn.name === "voice" && heardResults(turn.context).length > 0).length, 1, "the call spoke it once")
})

test("a message to a running task refines it, and a message to a task that ended continues it in a new session whose argument names the old one", { timeout: 10_000 }, async t => {
  let f!: Awaited<ReturnType<typeof scenario>>
  let phase: "launch" | "refine" | "continue" | "done" = "launch"
  const taskArguments: string[] = []
  f = await scenario(turn => {
    if (turn.name === "main") {
      const sessid = launched(turn.context)[0]
      if (phase === "launch") return sessid === undefined ? f.launch("Draft the letter") : ScriptedModel.say("Underway")
      if (phase === "refine") { phase = "done"; return ScriptedModel.call("send", { to: sessid!, value: "Make it shorter" }) }
      if (phase === "continue") { phase = "done"; return ScriptedModel.call("send", { to: sessid!, value: "Add a closing line" }) }
      return ScriptedModel.say("Sent")
    }
    taskArguments.push(turn.context.argument?.text ?? "")
    if (!/continues/.test(turn.context.argument?.text ?? "") && !messaged(turn.context)) return parked
    return ScriptedModel.say(/continues/.test(turn.context.argument?.text ?? "") ? "Closing line added" : "Draft, shorter")
  })
  t.after(() => f.close())
  await f.say("Draft the letter")
  // The task parks for a word; the world stays busy while it waits, so the wait itself is waited for.
  await until(() => f.turns.some(turn => turn.name === "task") && f.world.sessions().slice(1).length === 1)
  assert.notEqual(f.world.sessions()[1]!.status, "terminal", "the task waits for a word")
  const first = f.world.sessions()[1]!.sessid
  phase = "refine"
  await f.say("Make it shorter")
  await until(() => f.delivered().length === 1)
  await f.settled()
  assert.match(text(f.delivered()[0]!), /^Draft, shorter\n\n\[Draft the letter\]\(session:/, "the refinement reached the running task, which finished with it")
  assert.equal(f.world.sessions()[1]!.status, "terminal")
  phase = "continue"
  await f.say("Add a closing line")
  await f.settled()
  await until(() => f.delivered().length === 2)
  const sessions = f.world.sessions().slice(1)
  assert.equal(sessions.length, 2, "the ended task went on as a new session")
  assert.ok(sessions.every(session => session.status === "terminal"))
  assert.match(taskArguments.at(-1) ?? "", /"continues":"sha256:/, "the continuation's argument names the session it continues")
  assert.match(taskArguments.at(-1) ?? "", /"request":"Draft the letter"/, "and carries the request on")
  assert.match(text(f.delivered()[1]!), /^Closing line added\n\n\[Draft the letter\]\(session:sha256:/)
  assert.notEqual(text(f.delivered()[1]!), text(f.delivered()[0]!), "each session's line has its own link")
  const receipt = f.turns.filter(turn => turn.name === "main").at(-1)!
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
    if (turn.name === "main") return launched(turn.context).length ? ScriptedModel.say("Underway") : ScriptedModel.call("call", { tool: ref(f.task), argument: { request: "Count the chairs" } })
    return ScriptedModel.say("Twelve chairs")
  })
  t.after(() => f.close())
  await f.say("Count the chairs")
  await until(() => f.delivered().length === 1)
  await f.settled()
  assert.equal(f.world.sessions().slice(1).length, 1, "the call made a session, not a child")
  assert.equal(f.world.sessions()[1]!.status, "terminal")
  assert.match(text(f.delivered()[0]!), /^Twelve chairs\n\n\[Count the chairs\]\(session:sha256:/)
  const receipt = f.turns.filter(turn => turn.name === "main").at(-1)!
  assert.match(words(receipt.context), /sessid\W+sha256:[0-9a-f]+/, "the receipt of the call is the launch's: the session's identity")
  assert.equal(f.turns.filter(turn => turn.name === "main").length, 2, "the chat went on without waiting for the task")
})
