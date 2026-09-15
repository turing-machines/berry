import assert from "node:assert/strict"
import test from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { createHostYield } from "../adapters/scheduling/host-yield.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { Machine, type MachineObserver } from "../machine.ts"
import { importBundle } from "../memory/bundle.ts"
import { Address } from "../memory/address.ts"
import { Processor } from "../processor/processor.ts"
import { readContextDescriptor, routinesOf } from "../processor/context-descriptor.ts"
import type { Context, Model } from "../model.ts"
import { readEvent } from "../processor/record.ts"
import { line } from "../processor/registers.ts"
import { checkDeep } from "../scripts/deep-check.ts"
import { deepArgument, scriptedDeep } from "../scripts/deep-scripted.ts"
import { deepScenarios, prepareDeep } from "../scripts/deep-workload.ts"
import { prepareResult, resultScenarios } from "../scripts/result-workload.ts"
import { decodeJson, isJsonObject, jsonObject } from "../utils/json.ts"
import { evalValue, presentedResult, speechValue, resultMessages, pendingCalls } from "../scripts/eval-value.ts"
import { parseJson } from "../utils/parse-json.cjs"

const options = { resultBytes: 1_000_000, frameSteps: 24 }

test("a pipeline descriptor reports a missing dependency and retries only the rejected stage", async () => {
  const scenario = resultScenarios.find(scenario => scenario.name === "pipeline-perspective")!
  const memory = volatileMemory()
  const prepared = prepareDeep(memory, scenario)
  const definitions = routinesOf(memory, readContextDescriptor(memory, prepared.root)).map(address => readContextDescriptor(memory, address))
  assert.deepEqual(definitions.find(tool => tool.name === "transform")!.parameters.required, ["task", "previous"])
  assert.deepEqual(definitions.find(tool => tool.name === "audit")!.parameters.required, ["task", "previous"])
  assert.deepEqual(definitions.find(tool => tool.name === "producer_4")!.parameters.required, ["task"])
  const trace: Parameters<MachineObserver>[0][] = []
  let injected = false
  const model: Model = { generate: async context => {
    const generation = scriptedDeep(context)
    return { ...generation, items: generation.items.map(item => {
      if (injected || item.kind !== "call" || item.tool !== "transform") return item
      injected = true
      return { ...item, arguments: { task: jsonObject(item.arguments, "stage arguments").task! } }
    }) }
  } }
  const machine = new Machine({ ...options, memory, heads: new VolatileHead(), model: () => model, observe: event => trace.push(event) })
  await machine.start(prepared.bundle, prepared.argument)
  await machine.run(64)
  const report = checkDeep(memory, machine, trace, scenario)
  assert.ok(injected)
  assert.equal(report.ok, true, JSON.stringify(report.errors))
  assert.equal(report.framesByTask.transform, 2)
  assert.equal(report.framesByTask.producer_4, 1)
  assert.equal(report.framesByTask.audit, 1)
  const errors = machine.trace().events.flatMap(({ event }) => {
    if (event.kind !== "return") return []
    const value = speechValue(decodeJson(memory.get(event.value)!.data()))
    return isJsonObject(value) && value.error !== undefined ? [value.error] : []
  })
  assert.deepEqual(errors, ["missing argument: previous; retry this stage with the preceding successful result address"])
  assert.equal(report.failures.length, 0, "a descriptor's input error is its own result, not an executor fault")
})

test("result failure fixtures resume from only their Bundle and visible evidence", async () => {
  for (const scenario of resultScenarios) {
    const fixture = await prepareResult(scenario)
    const memory = volatileMemory()
    const head = importBundle(memory, fixture.bundle)
    const heads = new VolatileHead()
    heads.compareExchange(undefined, head)
    const trace = [...fixture.trace]
    const machine = new Machine({ ...options, memory, heads,
      model: (_target, state) => state.frame === undefined ? { generate: async context => scriptedDeep(context) } : fixture.child,
      observe: event => trace.push(event),
    })
    await machine.start()
    await machine.run(48)
    const report = checkDeep(memory, machine, trace, scenario)
    assert.equal(report.ok, true, scenario.name + ": " + JSON.stringify(report.errors))
    assert.equal(report.coverage?.repeatedFrames, 0)
  }
})

test("deep asymmetric, recursive, dependent and aliased descriptors retain the same artifact across settlement schedules", { timeout: 30_000 }, async () => {
  for (const scenario of deepScenarios) {
    let expected: string | undefined
    for (const schedule of [0, 1, 2]) {
      const memory = volatileMemory()
      const prepared = prepareDeep(memory, scenario)
      const trace: Parameters<MachineObserver>[0][] = []
      const model: Model = { generate: async (context, signal) => {
        if (schedule > 0) await delay((parseInt(context.request.slice(0, 2), 16) + schedule) % 4, undefined, { signal })
        return scriptedDeep(context)
      } }
      const machine = new Machine({ ...options, memory, heads: new VolatileHead(), model: () => model,
        ...(schedule === 0 ? {} : { yield: createHostYield() }), observe: event => trace.push(event),
      })
      await machine.start(prepared.bundle, prepared.argument)
      await machine.run(256)
      const report = checkDeep(memory, machine, trace, scenario)
      assert.equal(report.ok, true, JSON.stringify(report.errors))
      assert.equal(report.coverage?.repeatedFrames, 0)
      const returned = readEvent(memory, machine.head)
      assert.ok(returned.kind === "return")
      expected ??= returned.value.toString()
      assert.equal(returned.value.toString(), expected, "arrival order may change history, but not the ordered artifact")
      if (scenario.name === "shared-dag-five") {
        const root = jsonObject(evalValue(memory, returned.value), "root")
        const pair = jsonObject(evalValue(memory, Address.parse((root.children as string[])[0]!.slice(7))), "pair")
        const aliases = pair.children as string[]
        assert.equal(aliases.length, 2)
        assert.equal(aliases[0], aliases[1], "equal result values share their content address")
        assert.equal(memory.get(Address.parse(aliases[0]!.slice(7)))!.address.toString(), aliases[0]!.slice(7))
        assert.equal(report.framesByTask.reused_3, 3, "shared data and code do not merge invocation identities")
      }
    }
  }
})

test("cancellation at depths five, six and seven resumes from a fresh Bundle without repeating completed work", { timeout: 20_000 }, async () => {
  const scenario = deepScenarios[0]!
  for (const stopDepth of [5, 6, 7]) {
    const memory = volatileMemory()
    const prepared = prepareDeep(memory, scenario)
    const trace: Parameters<MachineObserver>[0][] = []
    const abort = new AbortController()
    let interrupted = false
    const machine = new Machine({ ...options, memory, heads: new VolatileHead(), yield: createHostYield(),
      model: (_target, registers) => ({ generate: async context => {
        const depth = line(memory, registers.head).filter(({ event }) => event.kind === "frame").length
        if (!interrupted && depth === stopDepth) { interrupted = true; abort.abort(new Error("evaluation checkpoint")); abort.signal.throwIfAborted() }
        return scriptedDeep(context)
      } }), observe: event => trace.push(event),
    })
    await machine.start(prepared.bundle, prepared.argument)
    await assert.rejects(machine.run(256, abort.signal), error => error instanceof Error && (error.message === "evaluation checkpoint" || error.name === "AbortError"))
    assert.equal(interrupted, true)
    assert.ok(!trace.some(event => event.kind === "machine.invocation.failure"), "cancellation is not a child failure result")
    const restored = volatileMemory()
    const head = importBundle(restored, machine.export())
    const heads = new VolatileHead()
    heads.compareExchange(undefined, head)
    const continuation = new Machine({ ...options, memory: restored, heads, yield: createHostYield(),
      model: () => ({ generate: async context => scriptedDeep(context) }), observe: event => trace.push(event),
    })
    await continuation.start()
    assert.deepEqual(continuation.compile(), machine.compile())
    await continuation.run(256)
    const report = checkDeep(restored, continuation, trace, scenario)
    assert.equal(report.ok, true, JSON.stringify(report.errors))
    assert.equal(report.coverage?.repeatedFrames, 0)
  }
})

test("a depth-seven provider failure is returned once and its parent can retry while completed siblings remain intact", { timeout: 10_000 }, async () => {
  const scenario = deepScenarios[0]!
  const memory = volatileMemory()
  const prepared = prepareDeep(memory, scenario)
  const trace: Parameters<MachineObserver>[0][] = []
  let failed = false
  const model: Model = { generate: async context => {
    const args = deepArgument(context)
    if (args.task === prepared.tasks.get("deep_leaf") && !failed) { failed = true; throw new Error("injected provider failure at depth seven") }
    if (pendingCalls(context).length > 0) return { items: [], finishReason: "stop" }
    const results = resultMessages(context)
    const failedCalls = new Set(results.filter(message => {
      const result = presentedResult(message)
      return isJsonObject(result.value) && result.value.error !== undefined
    }).map(message => message.call))
    const calls = context.messages.flatMap(message => message.role === "assistant" ? message.calls ?? [] : [])
    const last = calls.at(-1)
    if (last !== undefined && failedCalls.has(last.id)) return ScriptedModel.call(last.tool, last.args)
    const continued: Context = { ...context, messages: context.messages.flatMap(message => {
      if ("call" in message && failedCalls.has(message.call)) return []
      if (message.role === "assistant" && message.calls !== undefined) return [{ ...message, calls: message.calls.filter(call => !failedCalls.has(call.id)) }]
      return [message]
    }) }
    return scriptedDeep(continued)
  } }
  const machine = new Machine({ ...options, memory, heads: new VolatileHead(), model: () => model, observe: event => trace.push(event) })
  await machine.start(prepared.bundle, prepared.argument)
  await machine.run(256)
  const report = checkDeep(memory, machine, trace, scenario)
  assert.equal(report.ok, true, JSON.stringify(report.errors))
  assert.equal(report.failures.length, 1)
  assert.equal(report.framesByTask.deep_leaf, 2)
  assert.equal(report.framesByTask.shared, 2, "already completed shallow siblings were not invoked again")
})

test("an accurate root total cannot disguise missing calls or fabricated artifact structure", async () => {
  const scenario = deepScenarios[0]!
  const memory = volatileMemory()
  const prepared = prepareDeep(memory, scenario)
  const trace: Parameters<MachineObserver>[0][] = []
  const machine = new Machine({ ...options, memory, heads: new VolatileHead(), model: () => ({ generate: async () => ScriptedModel.say(JSON.stringify({ id: "root", total: 48, children: [] })) }), observe: event => trace.push(event) })
  await machine.start(prepared.bundle, prepared.argument)
  await machine.run(2)
  const report = checkDeep(memory, machine, trace, scenario)
  assert.equal(report.integrityOk, true, "a model shortcut does not corrupt the machine")
  assert.equal(report.answerOk, true)
  assert.equal(report.artifactOk, false)
  assert.equal(report.coverageOk, false)
  // The independent cold fold still agrees even for this incorrect descriptor.
  assert.equal(new Processor(memory, options).status(machine.head), "terminal")
})

test("a rejected mixed batch at depth six dispatches no effect and can be corrected in the same frame", { timeout: 10_000 }, async () => {
  const scenario = deepScenarios[0]!
  const memory = volatileMemory()
  const prepared = prepareDeep(memory, scenario)
  const trace: Parameters<MachineObserver>[0][] = []
  let injected = false
  const model: Model = { generate: async context => {
    if (!injected && deepArgument(context).task === prepared.tasks.get("deep_1")) {
      injected = true
      return { ...ScriptedModel.bundle(
        { tool: "store", args: { value: "rejected batch must never execute this store" } },
        { tool: "load", args: { from: `sha256:${"0".repeat(64)}` } },
      ), continuation: { data: new TextEncoder().encode("rejected provider state"), mediaType: "application/octet-stream" } }
    }
    return scriptedDeep(context)
  } }
  const machine = new Machine({ ...options, memory, heads: new VolatileHead(), model: () => model, observe: event => trace.push(event) })
  await machine.start(prepared.bundle, prepared.argument)
  await machine.run(256)
  const report = checkDeep(memory, machine, trace, scenario)
  assert.equal(report.ok, true, JSON.stringify(report.errors))
  assert.equal(report.rejections.length, 1)
  assert.equal(trace.filter(event => event.kind === "processor.output").flatMap(event => event.invocations).filter(call => call.name === "store").length, 1, "only the root's intended store executes")
  assert.equal(report.coverage?.repeatedFrames, 0)
})

test("the graph oracle accepts wrapped lists and numeric strings while retaining real edges and call provenance", { timeout: 10_000 }, async () => {
  const scenario = deepScenarios[0]!
  const memory = volatileMemory()
  const prepared = prepareDeep(memory, scenario)
  const trace: Parameters<MachineObserver>[0][] = []
  const model: Model = { generate: async context => {
    const generation = scriptedDeep(context)
    return { ...generation, items: generation.items.map(item => {
      if (item.kind !== "text" && (item.kind !== "call" || item.tool !== "store")) return item
      const held = item.kind === "text" ? parseJson(item.text) : jsonObject(item.arguments, "args").value
      if (typeof held === "string") return { kind: "text" as const, text: JSON.stringify({ artifact: held }) }
      const value = jsonObject(held, "artifact")
      const children = value.children as string[]
      const artifact = { ...value, total: String(value.total), children: { item: { item: children.length === 0 ? "" : children.length === 1 ? children[0]! : children } } }
      return item.kind === "text" ? { ...item, text: JSON.stringify(artifact) } : { ...item, arguments: { value: { record: artifact } } }
    }) }
  } }
  const machine = new Machine({ ...options, memory, heads: new VolatileHead(), model: () => model, observe: event => trace.push(event) })
  await machine.start(prepared.bundle, prepared.argument)
  await machine.run(256)
  const report = checkDeep(memory, machine, trace, scenario)
  assert.equal(report.ok, true, JSON.stringify(report.errors))
  assert.equal(report.artifactEnvelopes, 2)
})

test("parallel result permutation preserves graph correctness while list-order conformance is measured separately", async () => {
  const scenario = deepScenarios[3]!
  const memory = volatileMemory()
  const prepared = prepareDeep(memory, scenario)
  const trace: Parameters<MachineObserver>[0][] = []
  const model: Model = { generate: async context => {
    const generation = scriptedDeep(context)
    return { ...generation, items: generation.items.map(item => {
      if (item.kind !== "call" || item.tool !== "store") return item
      const value = jsonObject(jsonObject(item.arguments, "args").value, "artifact")
      return { ...item, arguments: { value: { ...value, children: [...value.children as string[]].reverse() } } }
    }) }
  } }
  const machine = new Machine({ ...options, memory, heads: new VolatileHead(), model: () => model, observe: event => trace.push(event) })
  await machine.start(prepared.bundle, prepared.argument)
  await machine.run(256)
  const report = checkDeep(memory, machine, trace, scenario)
  assert.equal(report.ok, true, JSON.stringify(report.errors))
  assert.equal(report.artifactOk, true)
  assert.equal(report.orderOk, false)
  assert.equal(report.orderDeviations.length, 2)
  assert.equal(report.coverage?.repeatedFrames, 0)
})

test("the speech oracle reads a final object directly after prose without following its child edge instead", () => {
  const result = { id: "side", total: -7, children: [] }
  assert.deepEqual(speechValue([{ text: 'The task contains {id:"side", bias:-7}. Final result.' + JSON.stringify(result) }]), result)
  assert.deepEqual(speechValue([{ text: "Result: " + JSON.stringify(result) + "\nAddress: sha256:" + "b".repeat(64) }]), result)
  assert.deepEqual(speechValue([{ text: "Total = bias(6) + child(16) = 22.\n" + JSON.stringify({ id: "deep_6", total: 22, children: ["sha256:" + "a".repeat(64)] }) }]),
    { id: "deep_6", total: 22, children: ["sha256:" + "a".repeat(64)] })
})

test("pipeline dependencies can use result messages while the final list names their handed-off artifacts", async () => {
  const scenario = deepScenarios[2]!
  const memory = volatileMemory()
  const prepared = prepareDeep(memory, scenario)
  const trace: Parameters<MachineObserver>[0][] = []
  const model: Model = { generate: async context => {
    const generation = scriptedDeep(context)
    if (deepArgument(context).task !== prepared.tasks.get("root") && generation.finishReason === "stop" && generation.items.length > 0) {
      const text = generation.items[0]
      assert.ok(text?.kind === "text")
      const value = jsonObject(parseJson(text.text), "result")
      const store = context.messages.flatMap(message => message.role === "assistant" ? message.calls ?? [] : []).find(call => call.tool === "store")
      if (store === undefined) return ScriptedModel.call("store", { value })
      const result = context.messages.find(message => message.role === "tool" && message.call === store.id)
      assert.ok(result?.role === "tool")
      return ScriptedModel.say(JSON.stringify({ ...value, address: result.address }))
    }
    return { ...generation, items: generation.items.map(item => {
      if (item.kind !== "call" || item.tool !== "store") return item
      const value = jsonObject(jsonObject(item.arguments, "args").value, "artifact")
      const children = (value.children as string[]).map(address => jsonObject(evalValue(memory, Address.parse(address.slice(7))), "child").address!)
      return { ...item, arguments: { value: { ...value, children } } }
    }) }
  } }
  const machine = new Machine({ ...options, memory, heads: new VolatileHead(), model: () => model, observe: event => trace.push(event) })
  await machine.start(prepared.bundle, prepared.argument)
  await machine.run(256)
  const report = checkDeep(memory, machine, trace, scenario)
  assert.equal(report.ok, true, JSON.stringify(report.errors))
  assert.equal(report.orderOk, true)
})

test("a correct sum and real descendant edge cannot disguise a skipped immediate child", async () => {
  const scenario = deepScenarios[1]!
  const memory = volatileMemory()
  const prepared = prepareDeep(memory, scenario)
  const trace: Parameters<MachineObserver>[0][] = []
  const model: Model = { generate: async context => {
    const generation = scriptedDeep(context)
    if (deepArgument(context).task !== prepared.tasks.get("recursive_3") || generation.finishReason !== "stop" || generation.items.length === 0) return generation
    const text = generation.items[0]
    assert.ok(text?.kind === "text")
    const value = jsonObject(parseJson(text.text), "result")
    const child = jsonObject(evalValue(memory, Address.parse((value.children as string[])[0]!.slice(7))), "child")
    return ScriptedModel.say(JSON.stringify({ ...value, children: child.children }))
  } }
  const machine = new Machine({ ...options, memory, heads: new VolatileHead(), model: () => model, observe: event => trace.push(event) })
  await machine.start(prepared.bundle, prepared.argument)
  await machine.run(256)
  const report = checkDeep(memory, machine, trace, scenario)
  assert.equal(report.integrityOk, true)
  assert.equal(report.answerOk, true)
  assert.equal(report.artifactOk, false)
  assert.match(report.errors.artifact!, /matching child invocation/)
})

test("fresh machines resume partial joins, selected deep returns and pending memory effects solely from the published head", { timeout: 15_000 }, async () => {
  const scenario = deepScenarios[0]!
  const memory = volatileMemory()
  const prepared = prepareDeep(memory, scenario)
  const checkpoints = new Map<string, Uint8Array>()
  let deepReturn = false
  let storeRequested = false
  const machine = new Machine({ ...options, memory, heads: new VolatileHead(), model: () => ({ generate: async context => scriptedDeep(context) }),
    yield: createHostYield(), observe: event => {
      if (event.kind === "processor.return" && line(memory, Address.parse(event.address)).filter(({ event }) => event.kind === "frame").length === 7) deepReturn = true
      if (event.kind === "processor.output" && event.invocations.some(call => call.name === "store")) storeRequested = true
      if (event.kind !== "machine.head") return
      const take = (name: string): void => { if (!checkpoints.has(name)) checkpoints.set(name, machine.export()) }
      if (event.transition === "result" && !storeRequested) take("partial join")
      if (event.transition === "selection" && deepReturn) take("deep return before join")
      if (event.transition === "step" && storeRequested) take("store before execution")
      if (event.transition === "result" && storeRequested) take("store result before load")
    },
  })
  await machine.start(prepared.bundle, prepared.argument)
  await machine.run(256)
  assert.equal(checkpoints.size, 4)
  const baseline = readEvent(memory, machine.head)
  assert.ok(baseline.kind === "return")
  for (const [name, bundle] of checkpoints) {
    const restored = volatileMemory()
    const head = importBundle(restored, bundle)
    const heads = new VolatileHead()
    heads.compareExchange(undefined, head)
    const trace: Parameters<MachineObserver>[0][] = []
    const continuation = new Machine({ ...options, memory: restored, heads, model: () => ({ generate: async context => scriptedDeep(context) }), observe: event => trace.push(event) })
    await continuation.start()
    await continuation.run(256)
    const report = checkDeep(restored, continuation, trace, scenario)
    assert.equal(report.ok, true, name + ": " + JSON.stringify(report.errors))
    assert.equal(report.coverage?.repeatedFrames, 0, name)
    const returned = readEvent(restored, continuation.head)
    assert.ok(returned.kind === "return")
    assert.equal(returned.value.toString(), baseline.value.toString(), name)
  }
})
