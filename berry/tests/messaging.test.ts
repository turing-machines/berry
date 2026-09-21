import assert from "node:assert/strict"
import test from "node:test"
import { setImmediate } from "node:timers/promises"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { Machine } from "../machine.ts"
import type { Generation, Model } from "../model.ts"
import { edgeSet } from "../memory/block.ts"
import type { Address } from "../memory/address.ts"
import { exportBundle, importBundle } from "../memory/bundle.ts"
import type { Memory } from "../memory/memory.ts"
import { contextDescriptorData, toolDefinitionAddress } from "../processor/context-descriptor.ts"
import { appendValue } from "../processor/invocation.ts"
import type { Tool } from "../processor/invocation.ts"
import { Processor } from "../processor/processor.ts"
import { computationStart } from "../processor/registers.ts"
import { reference } from "../processor/references.ts"
import { appendContent, readEvent } from "../processor/record.ts"
import { MessageTool, SEND_DEFINITION } from "../world/message-tool.ts"
import { systemOf } from "../scripts/eval-value.ts"
import { Conversation } from "../server/conversation.ts"

const descriptor = (memory: Memory, name: string, tools: readonly Address[] = []) => {
  const system = memory.append(new TextEncoder().encode(name), [])
  const edges = edgeSet([system, ...tools])
  return memory.append(contextDescriptorData({ name, description: name, parameters: { type: "object" } }, edges.findIndex(edge => edge.equals(system))), edges)
}
const deferred = <T>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(accept => { resolve = accept })
  return { promise, resolve }
}
const tick = async () => { await setImmediate(); await setImmediate() }

test("send commits delivery with acknowledgement, preserves one sessid and replies to the selected child", { timeout: 5000 }, async () => {
  const memory = volatileMemory()
  const sendAddress = toolDefinitionAddress(memory, SEND_DEFINITION)
  const sendBlock = appendValue(memory, SEND_DEFINITION)
  assert.ok(sendAddress.equals(sendBlock))
  const child = descriptor(memory, "child", [sendAddress])
  const root = descriptor(memory, "root", [child, sendAddress])
  let machine!: Machine
  const messageTool = new MessageTool(async (...args) => (await machine.send(...args)))
  const childGate = deferred<Generation>()
  const childReady = deferred<void>()
  let childIdentity!: Address
  let rootTurns = 0
  let childTurns = 0
  let atomicObservations = 0
  const model: Model = { generate: async context => {
    if (systemOf(context) === "child") {
      childTurns++
      if (childTurns === 1) return ScriptedModel.call("send", { to: "caller", value: "Please do the analysis" })
      if (childTurns === 2) { childReady.resolve(); return childGate.promise }
      assert.match(JSON.stringify(context.messages), /Message from another computation/)
      return ScriptedModel.say("I received the answer")
    }
    rootTurns++
    if (rootTurns === 1) return ScriptedModel.call("child", {})
    if (rootTurns === 2) return { items: [], finishReason: "stop" }
    if (rootTurns === 3) {
      await childReady.promise
      return ScriptedModel.call("send", { to: reference(childIdentity), value: "The analysis is done" })
    }
    if (rootTurns === 4) return { items: [], finishReason: "stop" }
    return ScriptedModel.say("Parent done")
  } }
  const heads = new VolatileHead()
  machine = new Machine({ memory, heads, resultBytes: 10_000, tools: [messageTool], model: (_target, registers) => {
    if (registers.frame !== undefined) childIdentity = registers.frame
    return model
  } })
  await machine.start(exportBundle(memory, root), appendValue(memory, {}))
  const rootIdentity = machine.registers.sessid
  const unsubscribe = machine.subscribe(() => {
    const trace = machine.trace()
    for (const { event } of trace.events) {
      if (event.kind !== "input" || event.content[0]?.kind !== "text" || !event.content[0].text.startsWith("Message from another")) continue
      const data = event.content[1]
      assert.ok(data?.kind === "data")
      const envelope = JSON.parse(new TextDecoder().decode(memory.get(data.address)!.data()))
      assert.equal(envelope.tool, reference(sendAddress))
      assert.ok(trace.events.some(({ event }) => event.kind === "result" && reference(event.request) === envelope.request && event.slot === envelope.slot), "no observer sees delivery without its acknowledgement")
      atomicObservations++
    }
  })
  const running = machine.run(20)
  await childReady.promise
  await tick()
  childGate.resolve(ScriptedModel.say("Older response"))
  await running
  unsubscribe()
  assert.ok(childIdentity)
  assert.ok(!childIdentity.equals(rootIdentity))
  const processor = new Processor(memory, { resultBytes: 10_000, tools: [messageTool] })
  assert.ok(processor.registers(childIdentity).sessid.equals(rootIdentity))
  assert.ok(computationStart(processor.registers(childIdentity)).equals(childIdentity))
  assert.equal(childTurns, 3, "delivery during a generation is consumed after that snapshot")
  assert.ok(atomicObservations > 0)
  assert.equal(machine.trace().events.filter(({ event }) => event.kind === "input").length, 2)
  assert.ok(machine.trace().events.filter(({ event }) => event.kind === "input").every(({ event }) => event.kind === "input" && event.source === "machine"))
  const delivered = new Conversation(machine).page().messages.filter(message => message.origin?.via === "computation")
  assert.equal(delivered.length, 1)
  assert.deepEqual(delivered[0]!.content, [{ kind: "text", text: "Please do the analysis" }])
  assert.ok(delivered.every(message => "source" in message && message.source === "machine"), "IPC cannot impersonate user speech")
  await assert.rejects(async () => (await machine.inputTo(childIdentity, [{ kind: "text", text: "Too late" }])), /closed/)
  const cold = volatileMemory()
  const restored = importBundle(cold, machine.export())
  assert.deepEqual(new Processor(cold, { resultBytes: 10_000, tools: [messageTool] }).compile(restored), machine.compile())
})

for (const wrongDestination of [false, true]) test(`a caller can reply through the envelope's interface${wrongDestination ? " after correcting a message address used as the destination" : " without messaging instructions"}`, { timeout: 5000 }, async () => {
  const memory = volatileMemory()
  const sendAddress = toolDefinitionAddress(memory, SEND_DEFINITION)
  const child = descriptor(memory, "child", [sendAddress])
  const root = descriptor(memory, "old-root", [child])
  let machine!: Machine
  let phase = 0, childTurns = 0, answered = false
  let envelope!: { from: string; value: string; tool: string }
  const model: Model = { generate: async context => {
    if (systemOf(context) === "child") {
      if (++childTurns === 1) return ScriptedModel.call("send", { to: "caller", value: "Please analyze and reply" })
      if (!context.messages.some(message => message.role === "user" && message.content.some(part => part.kind === "text" && part.text.startsWith("Message from another")))) return { items: [], finishReason: "yield" }
      answered = true
      return ScriptedModel.say("Answer received")
    }
    assert.ok(!context.tools.some(tool => tool.name === "send"), "delivery must not silently install tools")
    if (phase === 0) { phase++; return ScriptedModel.call("child", {}) }
    const delivery = machine.trace().events.find(({ event }) => event.kind === "input" && event.source === "machine")?.event
    if (!delivery || delivery.kind !== "input") return { items: [], finishReason: "stop" }
    const part = delivery.content[1]
    assert.ok(part?.kind === "data")
    if (phase === 1) { phase++; return ScriptedModel.call("load", { from: reference(part.address) }) }
    if (phase === 2) {
      phase++
      envelope = JSON.parse(new TextDecoder().decode(memory.get(part.address)!.data()))
      return ScriptedModel.call("load", { from: envelope.value })
    }
    if (phase === 3) {
      phase++
      if (wrongDestination) return ScriptedModel.call("call", { tool: envelope.tool, argument: { to: reference(part.address), value: "Verified result" } })
      return ScriptedModel.call("call", { tool: envelope.tool, argument: { to: envelope.from, value: "Verified result" } })
    }
    if (phase === 4 && wrongDestination) {
      phase++
      assert.match(JSON.stringify(context.messages), /send.to must name a frame or origin event/)
      assert.doesNotMatch(JSON.stringify(context.messages), /computation_closed/)
      return ScriptedModel.call("call", { tool: envelope.tool, argument: { to: envelope.from, value: "Verified result" } })
    }
    return ScriptedModel.say("Handled request")
  } }
  machine = new Machine({ memory, heads: new VolatileHead(), resultBytes: 10_000, inputTimeoutMs: 500,
    tools: [new MessageTool(async (...args) => (await machine.send(...args)))], model: () => model })
  await machine.start(exportBundle(memory, root), appendValue(memory, {}))
  await machine.run(30)
  assert.equal(answered, true)
  assert.equal(machine.status, "terminal")
  assert.equal(machine.trace().events.filter(({ event }) => event.kind === "rejection").length, 0)
})

test("late send does not revive a joined child or cancel independent parent work", { timeout: 5000 }, async () => {
  const memory = volatileMemory()
  const sendAddress = appendValue(memory, SEND_DEFINITION)
  const child = descriptor(memory, "child")
  const root = descriptor(memory, "root", [child, sendAddress])
  let machine!: Machine
  let identity!: Address
  let turns = 0
  const tool = new MessageTool(async (...args) => (await machine.send(...args)))
  const model: Model = { generate: async context => {
    if (systemOf(context) === "child") return ScriptedModel.say("Call ended")
    turns++
    if (turns === 1) return ScriptedModel.call("child", {})
    if (turns === 2) return { items: [], finishReason: "stop" }
    if (turns === 3) return ScriptedModel.call("send", { to: reference(identity), value: "Late answer" })
    assert.match(JSON.stringify(context.messages), /computation_closed/)
    return ScriptedModel.say("The analysis remains available in the parent")
  } }
  machine = new Machine({ memory, heads: new VolatileHead(), resultBytes: 10_000, tools: [tool], model: (_target, registers) => {
    if (registers.frame !== undefined) identity = registers.frame
    return model
  } })
  await machine.start(exportBundle(memory, root), appendValue(memory, {}))
  await machine.run(15)
  assert.equal(machine.status, "terminal")
  assert.equal(machine.trace().events.filter(({ event }) => event.kind === "input").length, 0)
  assert.equal(turns, 4)
})

test("yield survives reconstruction, parks without polling and consumes input that overtook its snapshot", { timeout: 5000 }, async () => {
  const memory = volatileMemory()
  const processor = new Processor(memory, { resultBytes: 1000 })
  const root = descriptor(memory, "root")
  let head = processor.origin(root, appendValue(memory, {}))
  const state = processor.state(head)
  const yielding: Generation = { items: [{ kind: "text", text: "Listening" }], finishReason: "yield" }
  const overtaken = processor.input(head, [{ kind: "text", text: "Already here" }])
  assert.equal(processor.status(processor.step(state, yielding, overtaken)), "ready")
  head = processor.step(state, yielding)
  assert.equal(processor.status(head), "waiting")
  assert.equal(new Processor(memory, { resultBytes: 1000 }).execution(head).awaitingInput, true)
  const cold = volatileMemory()
  const imported = importBundle(cold, exportBundle(memory, head))
  assert.equal(new Processor(cold, { resultBytes: 1000 }).execution(imported).awaitingInput, true)
  const heads = new VolatileHead()
  heads.compareExchange(undefined, head)
  let turns = 0
  const machine = new Machine({ memory, heads, resultBytes: 1000, inputTimeoutMs: 1000, model: () => ({ generate: async context => {
    turns++
    assert.match(JSON.stringify(context.messages), /Next utterance/)
    return ScriptedModel.say("Finished")
  } }) })
  await machine.start()
  const running = machine.run(5)
  await tick()
  assert.equal(turns, 0)
  await machine.inputTo(machine.registers.sessid, [{ kind: "text", text: "Next utterance" }])
  await running
  assert.equal(turns, 1)
})

test("closing a yielded child joins its return while parent-owned analysis keeps running", { timeout: 5000 }, async () => {
  const memory = volatileMemory()
  const call = descriptor(memory, "voice")
  const analysis = descriptor(memory, "analysis")
  const root = descriptor(memory, "root", [call, analysis])
  let callIdentity!: Address
  let analysisSignal!: AbortSignal
  const analysed = deferred<Generation>()
  const waiting = deferred<void>()
  let rootTurns = 0
  const model: Model = { generate: async (context, signal) => {
    if (systemOf(context) === "voice") {
      waiting.resolve()
      return { items: [{ kind: "text", text: "I am listening" }], finishReason: "yield" }
    }
    if (systemOf(context) === "analysis") { analysisSignal = signal!; return analysed.promise }
    rootTurns++
    if (rootTurns === 1) return ScriptedModel.call("voice", {})
    if (rootTurns === 2) return ScriptedModel.call("analysis", {})
    if (rootTurns < 5) return { items: [], finishReason: "stop" }
    return ScriptedModel.say("Analysis complete after the call")
  } }
  const machine = new Machine({ memory, heads: new VolatileHead(), resultBytes: 10_000, model: (target, registers) => {
    if (target.equals(call)) callIdentity = registers.frame!
    return model
  } })
  await machine.start(exportBundle(memory, root), appendValue(memory, {}))
  const running = machine.run(20)
  await waiting.promise
  await tick()
  assert.ok(analysisSignal)
  const value = appendContent(memory, [{ kind: "text", text: "Call ended" }])
  assert.equal(await machine.finish(callIdentity, value), true)
  assert.equal(analysisSignal.aborted, false)
  assert.equal(await machine.finish(callIdentity, value), false)
  analysed.resolve(ScriptedModel.say("Analysis complete"))
  await running
  const returns = machine.trace().events.filter(({ event }) => event.kind === "return")
  assert.ok(returns.some(({ event }) => event.kind === "return" && event.value.equals(value)))
  assert.equal(machine.status, "terminal")
})

test("closing an owner cancels and settles its descendants without leaving runnable frames", { timeout: 5000 }, async () => {
  const memory = volatileMemory()
  const child = descriptor(memory, "child")
  const root = descriptor(memory, "root", [child])
  const started = deferred<void>()
  let childSignal!: AbortSignal
  let turns = 0
  const model: Model = { generate: async (context, signal) => {
    if (systemOf(context) === "child") {
      childSignal = signal!
      started.resolve()
      return new Promise<Generation>((_resolve, reject) => signal!.addEventListener("abort", () => reject(signal!.reason), { once: true }))
    }
    return ++turns === 1 ? ScriptedModel.call("child", {}) : { items: [], finishReason: "stop" }
  } }
  const machine = new Machine({ memory, heads: new VolatileHead(), resultBytes: 1000, model: () => model })
  await machine.start(exportBundle(memory, root), appendValue(memory, {}))
  const running = machine.run(10)
  await started.promise
  await machine.finish(machine.registers.sessid, appendContent(memory, [{ kind: "text", text: "Owner closed" }]))
  await running
  assert.equal(childSignal.aborted, true)
  assert.equal(machine.status, "terminal")
  const state = new Processor(memory, { resultBytes: 1000 }).execution(machine.head)
  assert.equal(state.children.length, 0)
  assert.equal(state.tools.length, 0)
  assert.equal(readEvent(memory, machine.head).kind, "return")
  const compiled = machine.compile().messages.at(-1)!
  assert.ok(compiled.role === "user" && "source" in compiled && compiled.source === "machine", "a lifecycle return is not model speech")
  assert.ok(!JSON.stringify(new Conversation(machine).page()).includes("Owner closed"))
})

test("a yielded input wait has a terminal timeout", { timeout: 5000 }, async () => {
  const memory = volatileMemory()
  const machine = new Machine({ memory, heads: new VolatileHead(), resultBytes: 1000, inputTimeoutMs: 5, model: () => ({ generate: async () => ({ items: [], finishReason: "yield" }) }) })
  await machine.start(exportBundle(memory, descriptor(memory, "root")), appendValue(memory, {}))
  await assert.rejects(machine.run(10), /input wait expired/)
})

test("restart after atomic delivery but before handler completion does not resend", { timeout: 5000 }, async () => {
  const memory = volatileMemory()
  const send = toolDefinitionAddress(memory, SEND_DEFINITION)
  const child = descriptor(memory, "child", [send])
  const root = descriptor(memory, "root", [child])
  const committed = deferred<void>()
  let machine!: Machine
  let executions = 0
  let rootTurns = 0
  const transport = new MessageTool(async (...args) => (await machine.send(...args)))
  const interruptedTool: Tool = {
    definition: SEND_DEFINITION,
    execute: async (memory, invocation, signal) => {
      executions++
      await transport.execute(memory, invocation, signal)
      committed.resolve()
      return new Promise<Address>((_resolve, reject) => signal!.addEventListener("abort", () => reject(signal!.reason), { once: true }))
    },
  }
  const model: Model = { generate: async context => {
    if (systemOf(context) === "child") return ScriptedModel.call("send", { to: "caller", value: "Do this once" })
    return ++rootTurns === 1 ? ScriptedModel.call("child", {}) : { items: [], finishReason: "stop" }
  } }
  machine = new Machine({ memory, heads: new VolatileHead(), resultBytes: 10_000, tools: [interruptedTool], model: () => model })
  await machine.start(exportBundle(memory, root), appendValue(memory, {}))
  const cancellation = new AbortController()
  const running = machine.run(20, cancellation.signal)
  await committed.promise
  const snapshot = machine.export()
  cancellation.abort(new Error("process stopped"))
  await assert.rejects(running, /process stopped/)
  const cold = volatileMemory()
  const head = importBundle(cold, snapshot)
  const heads = new VolatileHead()
  heads.compareExchange(undefined, head)
  const restored = new Machine({ memory: cold, heads, resultBytes: 10_000, tools: [interruptedTool], model: () => ({ generate: async () => ScriptedModel.say("Finished") }) })
  await restored.start()
  await restored.run(10)
  assert.equal(executions, 1)
  assert.equal(restored.trace().events.filter(({ event }) => event.kind === "input").length, 1)
  assert.equal(restored.status, "terminal")
})

test("send wakes a nested caller resting on its children, not only the root", { timeout: 5000 }, async () => {
  const memory = volatileMemory()
  const send = toolDefinitionAddress(memory, SEND_DEFINITION)
  const child = descriptor(memory, "child", [send])
  const owner = descriptor(memory, "owner", [child])
  const root = descriptor(memory, "root", [owner])
  const release = deferred<void>()
  let machine!: Machine
  let rootTurns = 0
  let ownerTurns = 0
  let childTurns = 0
  let delivered = false
  const tool = new MessageTool(async (...args) => (await machine.send(...args)))
  const model: Model = { generate: async context => {
    if (systemOf(context) === "child") {
      if (++childTurns === 1) { await release.promise; return ScriptedModel.call("send", { to: "caller", value: "Work for my owner" }) }
      assert.match(JSON.stringify(context.messages), /delivered/)
      return ScriptedModel.say("Child done")
    }
    if (systemOf(context) === "owner") {
      if (++ownerTurns === 1) return ScriptedModel.call("child", {})
      if (ownerTurns === 2) return { items: [], finishReason: "stop" }
      delivered ||= JSON.stringify(context.messages).includes("Message from another computation")
      return ScriptedModel.say("Owner handled its message")
    }
    if (++rootTurns === 1) return ScriptedModel.call("owner", {})
    if (rootTurns === 2) return { items: [], finishReason: "stop" }
    return ScriptedModel.say("Root done")
  } }
  machine = new Machine({ memory, heads: new VolatileHead(), resultBytes: 10_000, tools: [tool], model: () => model })
  await machine.start(exportBundle(memory, root), appendValue(memory, {}))
  const running = machine.run(20)
  await tick()
  assert.equal(ownerTurns, 2)
  release.resolve()
  await running
  assert.equal(delivered, true)
})


test("a root answers the computation whose message it is answering when it sends to its caller: that is the root's caller, and before any message it has none", { timeout: 5000 }, async () => {
  const memory = volatileMemory()
  const sendAddress = toolDefinitionAddress(memory, SEND_DEFINITION)
  const child = descriptor(memory, "child", [sendAddress])
  const root = descriptor(memory, "old-root", [child, sendAddress])
  let machine!: Machine
  let phase = 0, childTurns = 0, answered = false, refusal: string | undefined
  const model: Model = { generate: async context => {
    if (systemOf(context) === "child") {
      if (++childTurns === 1) return ScriptedModel.call("send", { to: "caller", value: "Please analyze and reply" })
      if (!context.messages.some(message => message.role === "user" && message.content.some(part => part.kind === "text" && part.text.startsWith("Message from another")))) return { items: [], finishReason: "yield" }
      answered = true
      return ScriptedModel.say("Answer received")
    }
    if (phase === 0) { phase++; return ScriptedModel.call("send", { to: "caller", value: "Anyone there?" }) }
    if (phase === 1) {
      phase++
      refusal = JSON.stringify(context.messages)
      return ScriptedModel.call("child", {})
    }
    if (!context.messages.some(message => message.role === "user" && message.content.some(part => part.kind === "text" && part.text.startsWith("Message from another")))) return { items: [], finishReason: "yield" }
    if (phase === 2) { phase++; return ScriptedModel.call("send", { to: "caller", value: "Verified result" }) }
    return ScriptedModel.say("Handled request")
  } }
  machine = new Machine({ memory, heads: new VolatileHead(), resultBytes: 10_000, inputTimeoutMs: 500,
    tools: [new MessageTool(async (...args) => (await machine.send(...args)))], model: () => model })
  await machine.start(exportBundle(memory, root), appendValue(memory, {}))
  await machine.run(30)
  assert.match(refusal ?? "", /no computation has messaged it/, "before any message the root has no caller, and the refusal says what send needs")
  assert.equal(answered, true, "the child that asked is answered as the root's caller")
  assert.equal(machine.status, "terminal")
  assert.equal(machine.trace().events.filter(({ event }) => event.kind === "rejection").length, 0)
})
