import assert from "node:assert/strict"
import test from "node:test"
import { Machine, type InvocationRoute } from "../machine.ts"
import { World } from "../world/world.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { exportBundle } from "../memory/bundle.ts"
import { edgeSet } from "../memory/block.ts"
import { Address } from "../memory/address.ts"
import { appendValue, RETURN_VIA } from "../processor/invocation.ts"
import { contextDescriptorData } from "../processor/context-descriptor.ts"
import { readEvent } from "../processor/record.ts"
import { reference } from "../processor/references.ts"
import { decodeJson, isJsonObject } from "../utils/json.ts"

// Two calls, one after the other, each asking for the same research. The first call's task ended before the second
// call asked; the routing names it, and the work goes on in a new session. Phone 2026-09-21: that session was launched
// from the first call's line, so the first call woke twenty minutes after its hangup, spoke to no one, failed after a
// minute, and the ending went to the chat instead of the call that asked.
test("a request routed onto a task that ended goes on from the line asking now: launched as that line's own call, returned to it, and the line that first asked is left as it ended", async t => {
  const memory = volatileMemory(), heads = new VolatileHead()
  const work = memory.append(Buffer.from("Do the work"), [])
  const task = memory.append(contextDescriptorData({ name: "task", description: "Task", session: true,
    parameters: { type: "object", required: ["request"], properties: { request: { type: "string" }, continues: { type: "string" } }, additionalProperties: false } }, 0), [work])
  const speak = memory.append(Buffer.from("Speak"), [])
  const callEdges = edgeSet([speak, task])
  const call = memory.append(contextDescriptorData({ name: "voice", description: "Call", session: true, parameters: { type: "object" } }, callEdges.findIndex(edge => edge.equals(speak))), callEdges)
  const chat = memory.append(Buffer.from("Chat"), [])
  const rootEdges = edgeSet([chat, call, task])
  const root = memory.append(contextDescriptorData({ name: "chat", description: "Chat", parameters: { type: "object" } }, rootEdges.findIndex(edge => edge.equals(chat))), rootEdges)
  let ended: Address | undefined
  const routing = async (invocation: { argument: Address }): Promise<InvocationRoute> => {
    const value = decodeJson(memory.get(invocation.argument)!.data())
    const request = isJsonObject(value) && typeof value["request"] === "string" ? value["request"] : ""
    if (ended !== undefined && request === "the same research again") return { how: "classified_continue", continued: { session: ended, content: [{ kind: "text", text: request }] } }
    return { how: "classified_new" }
  }
  const relaunch = (sessid: Address): Address | undefined => {
    const origin = readEvent(memory, sessid)
    if (origin.kind !== "origin") return undefined
    const argument = decodeJson(memory.get(origin.argument)!.data())
    return isJsonObject(argument) ? appendValue(memory, { ...argument, continues: reference(sessid) }) : undefined
  }
  let asked = 0
  const machine = new Machine({ memory, heads, resultBytes: 16000, routing, relaunch, model: target => ({ generate: async context => {
    if (target.equals(task)) return ScriptedModel.say("The 90-9-1 rule.")
    if (target.equals(call)) {
      if (context.messages.some(message => message.role === "user" && message.origin?.via === RETURN_VIA)) return ScriptedModel.say("Told.")
      if (JSON.stringify(context.messages).includes("sessid")) return { items: [{ kind: "text", text: "On it." }], finishReason: "yield" }
      return ScriptedModel.call("task", { request: asked++ === 0 ? "the research" : "the same research again" })
    }
    return ScriptedModel.say("Noted.")
  } }) })
  await machine.start(exportBundle(memory, root), appendValue(memory, {}))
  const world = new World(machine, { maxSteps: 40 })
  t.after(() => world.shutdown())
  const tasks = () => machine.sessionsView({ ended: true }).filter(session => { const origin = readEvent(memory, session.sessid); return origin.kind === "origin" && origin.target.equals(task) })
  const first = await world.launch(call, appendValue(memory, {}))
  await world.resume()
  assert.equal(tasks().length, 1)
  ended = tasks()[0]!.sessid
  assert.equal(world.execution(first)?.status, "terminal", "the first call ended")
  const events = () => world.trace().events
  const onLine = (line: Address) => events().filter(entry => { try { return machine.identityOf(entry.address).equals(line) } catch { return false } }).length
  const firstLineBefore = onLine(first)
  const second = await world.launch(call, appendValue(memory, {}))
  await world.resume()
  assert.equal(tasks().length, 2, "the work went on in a new session")
  const continued = tasks().find(session => !session.sessid.equals(ended!))!
  const origin = readEvent(memory, continued.sessid)
  assert.equal(origin.kind, "origin")
  if (origin.kind !== "origin") throw new Error("missing origin")
  assert.ok(machine.identityOf(origin.parent!).equals(second), "the new session is the second call's own call of the routine")
  const argument = decodeJson(memory.get(origin.argument)!.data())
  assert.equal(isJsonObject(argument) ? argument["continues"] : undefined, reference(ended), "the new session reads the ended one")
  const delivery = events().find(entry => entry.event.kind === "input" && entry.event.origin?.via === RETURN_VIA && entry.event.origin.from === reference(continued.sessid))
  assert.ok(delivery !== undefined, "the ending was delivered")
  assert.ok(machine.identityOf(delivery!.address).equals(second), "the ending returned to the call that asked")
  assert.equal(onLine(first), firstLineBefore, "the first call's line got no invocation, input or return after it ended")
  assert.equal(world.execution(second)?.status, "terminal", "the second call told the ending and ended")
})
