import assert from "node:assert/strict"
import test from "node:test"
import { setImmediate as tick } from "node:timers/promises"
import { Machine } from "../machine.ts"
import { World } from "../world/world.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { exportBundle } from "../memory/bundle.ts"
import { edgeSet } from "../memory/block.ts"
import { appendValue, RETURN_VIA } from "../processor/invocation.ts"
import { contextDescriptorData } from "../processor/context-descriptor.ts"
import { appendContent, readEvent } from "../processor/record.ts"
import { reference } from "../processor/references.ts"
import { Conversation } from "../server/conversation.ts"
import { Screens } from "../server/screen.ts"
import { sessionEnd } from "../processor/session-view.ts"
import { encodeJson } from "../utils/json.ts"
import type { Context } from "../model.ts"

test("return delivery preserves newly created Content bindings across restart", async () => {
  const memory = volatileMemory(), heads = new VolatileHead()
  const system = memory.append(Buffer.from("Read returned evidence"), [])
  const routine = memory.append(contextDescriptorData({ name: "worker", description: "Worker", session: true, parameters: { type: "object" } }, 0), [system])
  const options = { memory, heads, resultBytes: 16000, model: () => ({ generate: async () => { throw new Error("This test only commits transitions") } }) }
  const machine = new Machine(options)
  await machine.start(exportBundle(memory, routine), appendValue(memory, {}))
  const child = await machine.launch(routine, appendValue(memory, {}))
  const report = memory.append(Buffer.from("# Newly created report"), [])
  const artifact = appendValue(memory, { title: "New report", content: reference(report), mediaType: "text/markdown" })
  const value = appendContent(memory, [{ kind: "text", text: JSON.stringify({ text: "Ready", artifact: reference(artifact) }) }])
  assert.ok(!machine.compile().addresses.includes(artifact.toString()), "the caller has not seen the child's result")
  await machine.finish(child, value)
  const received = machine.trace().events.find(({ event }) => event.kind === "input" && event.origin?.via === RETURN_VIA)!.event
  assert.ok(received.kind === "input" && received.contentAddress?.equals(value), "delivery uses the same immutable Content")
  assert.ok(machine.compile().addresses.includes(artifact.toString()), "the returned reference can be used by the caller")
  assert.ok(!machine.compile().addresses.includes(report.toString()), "delivery does not recursively grant unseen descendants")
  const restored = new Machine(options)
  await restored.start()
  assert.ok(restored.compile().addresses.includes(artifact.toString()))
})

test("a return delivered to a nested caller is not delivered again after that caller ends and the machine restarts", async () => {
  const memory = volatileMemory(), heads = new VolatileHead()
  const system = memory.append(Buffer.from("Handle input"), [])
  const routine = memory.append(contextDescriptorData({ name: "worker", description: "Worker", session: true, parameters: { type: "object" } }, 0), [system])
  const options = { memory, heads, resultBytes: 16000, model: () => ({ generate: async () => { throw new Error("This test only commits transitions") } }) }
  const machine = new Machine(options)
  await machine.start(exportBundle(memory, routine), appendValue(memory, {}))
  const caller = await machine.launch(routine, appendValue(memory, { depth: 1 }))
  const child = await machine.launch(routine, appendValue(memory, { depth: 2 }), caller)
  await machine.finish(child, appendContent(memory, [{ kind: "text", text: "Child result" }]))
  const received = () => machine.trace().events.filter(({ event }) => event.kind === "input" && event.origin?.via === RETURN_VIA && event.origin.from === reference(child))
  assert.equal(received().length, 1)
  assert.ok(machine.identityOf(received()[0]!.address).equals(caller))
  await machine.finish(caller, appendContent(memory, [{ kind: "text", text: "Caller result" }]))
  assert.equal(received().length, 1)
  const restored = new Machine(options)
  await restored.start()
  await restored.input([{ kind: "text", text: "Next turn" }])
  const deliveries = restored.trace().events.filter(({ event }) => event.kind === "input" && event.origin?.via === RETURN_VIA)
  assert.equal(deliveries.length, 2, "one delivery for each return, without a separate receipt journal")
  assert.equal(deliveries.filter(({ event }) => event.kind === "input" && event.origin?.from === reference(child)).length, 1)
})

for (const continuation of [false, true]) test(`application result fields cannot cancel delivery (${continuation ? "declared return" : "model return"})`, async t => {
  const memory = volatileMemory()
  const system = memory.append(Buffer.from("Return the report"), [])
  const on_stop = { return: { $expr: "$($head.edges[json($head.data()).content])" } }
  const flow = continuation ? appendValue(memory, on_stop) : undefined
  const edges = edgeSet([system, ...(flow === undefined ? [] : [flow])])
  const worker = memory.append(contextDescriptorData({ name: "report", description: "Report", session: true, parameters: { type: "object" },
    ...(continuation ? { on_stop } : {}),
  }, edges.findIndex(edge => edge.equals(system)), flow === undefined ? undefined : reference(flow)), edges)
  const root = memory.append(contextDescriptorData({ name: "chat", description: "Chat", parameters: { type: "object" } }, 0), [system])
  let received = 0
  const machine = new Machine({ memory, heads: new VolatileHead(), resultBytes: 16000, model: target => ({ generate: async context => {
    if (target.equals(worker)) return { items: [{ kind: "data", mediaType: "application/json", data: encodeJson({ cancelled: true, by: "customer", error: "Order was cancelled" }) }], finishReason: "stop" }
    if (context.messages.some(message => message.role === "user" && message.origin?.via === RETURN_VIA)) received++
    return ScriptedModel.say("The customer cancelled the order.")
  } }) })
  await machine.start(exportBundle(memory, root), appendValue(memory, {}))
  const world = new World(machine, { maxSteps: 20 })
  t.after(() => world.shutdown())
  const session = await world.launch(worker, appendValue(memory, {}))
  await world.resume()
  assert.equal(received, 1, "application JSON wakes its caller normally")
  assert.deepEqual(sessionEnd(memory, world.execution(session)!.registers.head), { returned: true })
})

for (const trigger of ["interface", "model"] as const) test(`${trigger} invocation returns structured data and a large artifact once; the caller writes the answer`, async t => {
  const memory = volatileMemory(), heads = new VolatileHead()
  const report = memory.append(Buffer.from("# Meeting report\n" + "A recorded decision.\n".repeat(20000)), [])
  const artifact = appendValue(memory, { title: "Meeting report", content: reference(report), mediaType: "text/markdown" })
  const system = memory.append(Buffer.from("Create a report"), [])
  const worker = memory.append(contextDescriptorData({ name: "report", description: "Report", session: true,
    parameters: { type: "object", required: ["artifact"], properties: { artifact: { type: "string" } }, additionalProperties: false },
    returns: { type: "object", required: ["text", "artifact"], properties: { text: { type: "string" }, artifact: { type: "string" } }, additionalProperties: false },
  }, 0), [system])
  const rootSystem = memory.append(Buffer.from("Answer from returned evidence"), [])
  const edges = edgeSet([rootSystem, worker])
  const root = memory.append(contextDescriptorData({ name: "chat", description: "Chat", parameters: { type: "object" } }, edges.findIndex(edge => edge.equals(rootSystem))), edges)
  const contexts: Context[] = []
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  let work = 0
  const machine = new Machine({ memory, heads, resultBytes: 16000, model: target => ({ generate: async context => {
    if (target.equals(worker)) {
      work++
      await gate
      return ScriptedModel.say(JSON.stringify({ text: "We agreed on the next step.", artifact: reference(artifact) }))
    }
    contexts.push(context)
    if (context.messages.some(message => message.role === "user" && message.origin?.via === RETURN_VIA)) return ScriptedModel.say("The report is ready. We agreed on the next step.")
    if (trigger === "model" && !JSON.stringify(context.messages).includes('\\"sessid\\"')) return ScriptedModel.call("report", { artifact: reference(artifact) })
    return ScriptedModel.say("Underway")
  } }) })
  await machine.start(exportBundle(memory, root), appendValue(memory, { artifact: reference(artifact) }))
  const world = new World(machine, { maxSteps: 20 })
  t.after(() => world.shutdown())
  if (trigger === "interface") await world.launch(worker, appendValue(memory, { artifact: reference(artifact) }))
  else void world.resume()
  for (let n = 0; work === 0 && n < 100; n++) await tick()
  assert.equal(work, 1)
  await world.accept([{ kind: "text", text: "Keep the reply short" }])
  release()
  await world.resume()
  const session = world.sessions({ ended: true })[1]!
  const origin = readEvent(memory, session.sessid)
  assert.equal(origin.kind, "origin")
  if (origin.kind !== "origin") throw new Error("missing origin")
  const request = readEvent(memory, origin.parent!)
  assert.equal(request.kind, "output")
  assert.equal(request.kind === "output" ? request.source : undefined, trigger === "interface" ? "machine" : undefined)
  const returned = contexts.filter(context => context.messages.some(message => message.role === "user" && message.origin?.via === RETURN_VIA))
  assert.equal(returned.length, 1)
  assert.match(JSON.stringify(returned[0]!.messages), /Keep the reply short/)
  assert.match(JSON.stringify(returned[0]!.messages), /We agreed on the next step/)
  assert.ok(JSON.stringify(returned[0]!.messages).length < 20000, "the full report stays in its file")
  const page = new Conversation(world).page()
  const attachments = page.messages.flatMap(message => message.content.filter(part => part.kind === "data" && part.address === report.toString()))
  assert.equal(attachments.length, 1, "the artifact chip does not depend on the caller copying its address")
  assert.equal(attachments[0]!.kind === "data" ? attachments[0]!.name : undefined, "Meeting report")
  assert.ok(page.messages.some(message => message.role === "assistant" && message.content.some(part => part.kind === "text" && part.text === "The report is ready. We agreed on the next step.")))
  assert.deepEqual(new Screens(world).list(world.trace()), [{ address: artifact.toString(), title: "Meeting report" }])
  const receipts = () => world.trace().events.filter(entry => entry.event.kind === "input" && entry.event.origin?.via === RETURN_VIA)
  assert.equal(receipts().length, 1)
  await world.resume()
  assert.equal(receipts().length, 1)
  const restored = new Machine({ memory, heads, resultBytes: 16000, model: () => ({ generate: async () => { throw new Error("restoration must not replay") } }) })
  await restored.start()
  await restored.input([{ kind: "text", text: "Next turn" }])
  assert.equal(restored.trace().events.filter(entry => entry.event.kind === "input" && entry.event.origin?.via === RETURN_VIA).length, 1)
  const before = world.head
  await assert.rejects(world.launch(worker, appendValue(memory, {})), /artifact/)
  assert.ok(world.head.equals(before), "invalid arguments cannot publish a partial launch")
})
