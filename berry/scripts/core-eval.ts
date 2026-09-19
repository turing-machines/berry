import { systemOf, pinnedArgument } from "./eval-value.ts"
import { resultMessages, pendingCalls } from "./eval-value.ts"
import { encodeUtf8 } from "../utils/utf8.ts"
import { errorMessage } from "../utils/errors.cjs"
import { decodeJson, encodeJson } from "../utils/json.ts"
import assert from "node:assert/strict"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { Build } from "../composition/build.ts"
import { compileSeed, seedOffer } from "../composition/seed.ts"
import { readSource } from "../composition/source.ts"
import { Machine } from "../machine.ts"
import { Address } from "../memory/address.ts"
import { Block, edgeSet } from "../memory/block.ts"
import { exportBundle, importBundle } from "../memory/bundle.ts"
import { closure } from "../memory/graph.ts"
import type { Memory } from "../memory/memory.ts"
import type { Model } from "../model.ts"
import { Processor } from "../processor/processor.ts"
import { invocationAt, readEvent } from "../processor/record.ts"
import { line } from "../processor/registers.ts"
import { contextDescriptorData, readContextDescriptor, toolDefinitionAddress } from "../processor/context-descriptor.ts"
import { reference } from "../processor/references.ts"
import { ComputerTools } from "../world/computer-tools.ts"

const resultBytes = 1_000_000
const schema = Object.freeze({ type: "object" as const, additionalProperties: true })
const unit = (memory: Memory) => memory.append(encodeJson({}), [])
const descriptorSource = (name: string, body: string): string => `---
model:
  class: generation
name: ${name}
description: ${name} context
parameters:
  type: object
  additionalProperties: true
tools: []
---
${body}`

const descriptor = (
  memory: Memory,
  name: string,
  system: string,
  tools: readonly Address[] = [],
  systemEdges: readonly Address[] = [],
): Address => {
  const text = memory.append(encodeUtf8(system), systemEdges)
  const edges = edgeSet([text, ...tools])
  return memory.append(contextDescriptorData(
    { name, description: `${name} context descriptor`, parameters: schema },
    edges.findIndex((edge) => edge.equals(text)),
  ), edges)
}

const text = (context: Parameters<Model["generate"]>[0]): string => context.messages.at(-1)?.content.flatMap((part) => part.kind === "text" ? [part.text] : []).join("\n") ?? ""
const fanouts = (requests: readonly string[]): readonly number[] => {
  const counts = new Map<string, number>()
  for (const request of requests) counts.set(request, (counts.get(request) ?? 0) + 1)
  return [...counts.values()].filter((count) => count > 1).sort((left, right) => left - right)
}

type Case = Readonly<{ name: string; run(): void | Promise<void> }>

const cases: readonly Case[] = [
  {
    name: "source-context-descriptor-bundle",
    run: () => {
      const memory = volatileMemory()
      const root = importBundle(memory, ((source) => compileSeed(source, "chat", seedOffer(source)))(readSource(new URL("../seed", import.meta.url).pathname)))
      assert.equal(readContextDescriptor(memory, root).name, "chat")
      assert.equal(closure(memory, root).length, 56, "nineteen descriptors and their systems plus the eighteen tool definitions the seed names")
      const processor = new Processor(memory, { resultBytes })
      assert.deepEqual(processor.compile(processor.origin(root, unit(memory))).tools.map((tool) => tool.name), ["attention", "compact-fold", "compact-summary", "language", "task", "load", "store", "history", "diff", "referrers", "call"])
    },
  },
  {
    name: "runtime-source-build-and-call",
    run: async () => {
      const memory = volatileMemory()
      const build = new Build({ sources: 8, bytes: 100_000 })
      const source = memory.append(encodeUtf8(descriptorSource("main", "DESCRIPTOR")), [])
      const root = descriptor(memory, "root", `ROOT ${reference(source)}`, [toolDefinitionAddress(memory, build.definition)], [source])
      const processor = new Processor(memory, { resultBytes, tools: [build] })
      let head = processor.origin(root, unit(memory))
      head = processor.step(processor.state(head), ScriptedModel.call("build", { sources: [reference(source)] }))
      const waiting = processor.state(head)
      const pending = waiting.status === "waiting" ? waiting.tools[0] : undefined
      assert.ok(pending !== undefined)
      const builtDescriptor = await pending.execute(memory, pending)
      assert.equal((await pending.execute(memory, pending)).toString(), builtDescriptor.toString())
      head = processor.result(head, pending.request, pending.slot, builtDescriptor)
      assert.ok(processor.compile(head).addresses.includes(builtDescriptor.toString()))
      head = processor.step(processor.state(head), ScriptedModel.call("call", { tool: reference(builtDescriptor), argument: { job: "smoke" } }))
      const running = processor.state(head)
      const child = running.children[0]?.head
      assert.ok(child !== undefined)
      assert.equal(systemOf(processor.compile(child)), "DESCRIPTOR")
      assert.equal(pinnedArgument(processor.compile(child)), '{"job":"smoke"}', "the argument is pinned in its own source boundary")
    },
  },
  {
    name: "native-tool-lowers-to-invocation",
    run: () => {
      const memory = volatileMemory()
      const child = descriptor(memory, "child", "CHILD")
      const root = descriptor(memory, "root", "ROOT", [child])
      const processor = new Processor(memory, { resultBytes })
      const origin = processor.origin(root, unit(memory))
      const caller = processor.step(processor.state(origin), ScriptedModel.call("child", { token: 7 }))
      const request = line(memory, caller).find(({ event }) => event.kind === "output")?.address
      assert.ok(request !== undefined)
      const call = invocationAt(memory, request, 0)
      assert.equal(call.tool.toString(), child.toString())
      const argument = memory.get(call.argument)
      assert.ok(argument !== undefined)
      assert.deepEqual(decodeJson(argument.data()), { token: 7 })
      assert.deepEqual(argument.edges, [])
      const context = processor.compile(caller)
      assert.deepEqual(context.messages.at(-2)?.role, "assistant")
      assert.deepEqual(context.messages.at(-1)?.role, "tool")
      assert.equal(resultMessages(context).length, 0, "the receipt is not the child's computed result")
    },
  },
  {
    name: "raw-call-lowers-to-addressed-invocation",
    run: () => {
      const memory = volatileMemory()
      const child = descriptor(memory, "child", "CHILD")
      const root = descriptor(memory, "root", `target=${reference(child)}`, [], [child])
      const processor = new Processor(memory, { resultBytes })
      const supplied = unit(memory)
      const origin = processor.origin(root, supplied)
      const context = processor.compile(origin)
      assert.ok(context.addresses.includes(child.toString()))
      assert.equal(context.tools.some((tool) => tool.name === "child"), false)
      const caller = processor.step(processor.state(origin), ScriptedModel.call("call", { tool: reference(child), argument: reference(supplied) }))
      const state = processor.state(caller)
      assert.equal(state.children.length, 1)
    },
  },
  {
    name: "nested-fanout-and-join",
    run: async () => {
      const source = volatileMemory()
      const left = descriptor(source, "left", "LEFT")
      const right = descriptor(source, "right", "RIGHT")
      const root = descriptor(source, "root", "ROOT", [left, right])
      const rootModel: Model = { generate: async context => {
        if (pendingCalls(context).length > 0) return { items: [], finishReason: "stop" }
        return resultMessages(context).length === 0
          ? ScriptedModel.bundle({ tool: "left", args: {} }, { tool: "right", args: {} })
          : ScriptedModel.say("ROOT_OK")
      } }
      const child = new ScriptedModel([ScriptedModel.say("CHILD_OK"), ScriptedModel.say("CHILD_OK")])
      const memory = volatileMemory()
      const machine = new Machine({ memory, heads: new VolatileHead(), model: (target) => target.equals(root) ? rootModel : child, resultBytes })
      await machine.start(exportBundle(source, root), unit(memory))
      const result = await machine.run(8)
      assert.equal(result.steps, 5)
      assert.equal(machine.status, "terminal")
      assert.equal(text(machine.compile()), "ROOT_OK")
    },
  },
  {
    name: "world-tool-is-not-a-model",
    run: async () => {
      const source = volatileMemory()
      const root = descriptor(source, "root", "ROOT")
      const tools = new ComputerTools({
        spawn: () => Promise.resolve({
          cwd: "/",
          write: (bytes) => Promise.resolve(bytes.length),
          close: () => Promise.resolve(),
          stop: () => Promise.resolve(),
          release: () => undefined,
          events: () => (async function* () {
            yield { kind: "stdout" as const, bytes: encodeUtf8("OK") }
            yield { kind: "exit" as const, code: 0, signal: null }
          })(),
        }),
      }, 1_024)
      const model = new ScriptedModel([ScriptedModel.call("spawn", { command: "true", waitMs: 1_000 }), ScriptedModel.say("DONE")])
      const memory = volatileMemory()
      const machine = new Machine({ memory, heads: new VolatileHead(), model: () => model, resultBytes, tools: tools.tools })
      await machine.start(exportBundle(source, root), unit(memory))
      const result = await machine.run(5)
      await tools.shutdown()
      assert.equal(readEvent(memory, result.head).kind, "return")
      assert.equal(text(machine.compile()), "DONE")
    },
  },
  {
    name: "model-is-frame-computation",
    run: async () => {
      const source = volatileMemory()
      const root = descriptor(source, "root", "ROOT")
      const memory = volatileMemory()
      const selected: string[] = []
      const machine = new Machine({
        memory,
        heads: new VolatileHead(),
        resultBytes,
        model: (target) => {
          selected.push(target.toString())
          return new ScriptedModel([ScriptedModel.say("MODEL_OK")])
        },
      })
      await machine.start(exportBundle(source, root), unit(memory))
      const result = await machine.run(2)
      assert.equal(result.steps, 1)
      assert.equal(machine.status, "terminal")
      assert.equal(text(machine.compile()), "MODEL_OK")
      assert.deepEqual(selected, [root.toString()])
    },
  },
  {
    name: "returned-value-nested-fanout-builds-dag",
    run: async () => {
      const source = volatileMemory()
      const artifacts = Object.fromEntries(["left_a", "left_b", "right_a", "right_b"].map((name) => [name, source.append(encodeUtf8(name), [])])) as Record<string, Address>
      const leftA = descriptor(source, "left_a", `RETURN ${reference(artifacts["left_a"]!)}`, [], [artifacts["left_a"]!])
      const leftB = descriptor(source, "left_b", `RETURN ${reference(artifacts["left_b"]!)}`, [], [artifacts["left_b"]!])
      const rightA = descriptor(source, "right_a", `RETURN ${reference(artifacts["right_a"]!)}`, [], [artifacts["right_a"]!])
      const rightB = descriptor(source, "right_b", `RETURN ${reference(artifacts["right_b"]!)}`, [], [artifacts["right_b"]!])
      const left = descriptor(source, "left", "LEFT", [leftA, leftB])
      const right = descriptor(source, "right", "RIGHT", [rightA, rightB])
      const root = descriptor(source, "root", "ROOT", [left, right])
      const leftAggregate = new Block(encodeJson({ label: "left", results: [reference(artifacts["left_a"]!), reference(artifacts["left_b"]!)] }), [artifacts["left_a"]!, artifacts["left_b"]!]).address
      const rightAggregate = new Block(encodeJson({ label: "right", results: [reference(artifacts["right_a"]!), reference(artifacts["right_b"]!)] }), [artifacts["right_a"]!, artifacts["right_b"]!]).address
      const finalAggregate = new Block(encodeJson({ label: "root", results: [reference(leftAggregate), reference(rightAggregate)] }), [leftAggregate, rightAggregate]).address
      const kinds: string[] = []
      const invocationNames: string[] = []
      const forks: string[] = []
      const model: Model = {
        generate: async (context) => {
          if (pendingCalls(context).length > 0) return { items: [], finishReason: "stop" }
          const results = resultMessages(context).length
          const current = systemOf(context)
          const leaf = Object.values(artifacts).find((address) => current === `RETURN ${reference(address)}`)
          if (leaf !== undefined) return ScriptedModel.say(JSON.stringify(reference(leaf)))
          if (current === "LEFT" && results === 0) return ScriptedModel.bundle({ tool: "left_a", args: {} }, { tool: "left_b", args: {} })
          if (current === "RIGHT" && results === 0) return ScriptedModel.bundle({ tool: "right_a", args: {} }, { tool: "right_b", args: {} })
          if (current === "LEFT" && results === 2) return ScriptedModel.call("store", { value: { label: "left", results: [reference(artifacts["left_a"]!), reference(artifacts["left_b"]!)] } })
          if (current === "RIGHT" && results === 2) return ScriptedModel.call("store", { value: { label: "right", results: [reference(artifacts["right_a"]!), reference(artifacts["right_b"]!)] } })
          if (current === "LEFT") return ScriptedModel.say(JSON.stringify(reference(leftAggregate)))
          if (current === "RIGHT") return ScriptedModel.say(JSON.stringify(reference(rightAggregate)))
          if (results === 0) return ScriptedModel.bundle({ tool: "left", args: {} }, { tool: "right", args: {} })
          if (results === 2) return ScriptedModel.call("store", { value: { label: "root", results: [reference(leftAggregate), reference(rightAggregate)] } })
          return ScriptedModel.say(JSON.stringify(reference(finalAggregate)))
        },
      }
      const memory = volatileMemory()
      const machine = new Machine({
        memory,
        heads: new VolatileHead(),
        resultBytes,
        model: () => model,
        observe: (event) => {
          if (event.kind === "processor.output") {
            kinds.push(...event.kinds)
            invocationNames.push(...event.invocations.map((invocation) => invocation.name))
          }
          if (event.kind === "processor.fork") forks.push(event.request)
        },
      })
      await machine.start(exportBundle(source, root), unit(memory))
      const result = await machine.run(32)
      const terminal = readEvent(memory, result.head)
      assert.deepEqual(terminal.kind === "return" ? memory.get(terminal.value)!.edges.map(String) : undefined, [finalAggregate.toString()])
      assert.deepEqual(memory.get(finalAggregate)?.edges.map(String), [leftAggregate, rightAggregate].sort((a, b) => Address.compare(a, b)).map(String))
      assert.deepEqual(memory.get(leftAggregate)?.edges.map(String), [artifacts["left_a"]!, artifacts["left_b"]!].sort((a, b) => Address.compare(a, b)).map(String))
      assert.deepEqual(memory.get(rightAggregate)?.edges.map(String), [artifacts["right_a"]!, artifacts["right_b"]!].sort((a, b) => Address.compare(a, b)).map(String))
      assert.equal(invocationNames.filter((name) => name !== "store").length, 6)
      assert.equal(invocationNames.filter((name) => name === "store").length, 3)
      const processor = new Processor(memory, { resultBytes })
      assert.equal(machine.trace().events.filter(({ address, event }) => event.kind === "return" && processor.status(address) === "terminal").length, 7)
      assert.deepEqual(fanouts(forks), [2, 2, 2])
    },
  },
  {
    name: "returned-descriptor-fanout-invokes-results",
    run: async () => {
      const source = volatileMemory()
      const sourceA = source.append(encodeUtf8(`---\nmodel:\n  class: generation\nname: main\ndescription: descriptor a\nparameters: ${JSON.stringify(schema)}\ntools: []\n---\nDESCRIPTOR_A`), [])
      const build = new Build({ sources: 8, bytes: 10000 })
      const factoryA = descriptor(source, "factory_a", `FACTORY_A ${reference(sourceA)}`, [toolDefinitionAddress(source, build.definition)], [sourceA])
      const sourceB = source.append(encodeUtf8(`---\nmodel:\n  class: generation\nname: main\ndescription: descriptor b\nparameters: ${JSON.stringify(schema)}\ntools: []\n---\nDESCRIPTOR_B`), [])
      const factoryB = descriptor(source, "factory_b", `FACTORY_B ${reference(sourceB)}`, [toolDefinitionAddress(source, build.definition)], [sourceB])
      const root = descriptor(source, "root", "ROOT", [factoryA, factoryB])
      const descriptorTextA = new Block(encodeUtf8("DESCRIPTOR_A"), []).address
      const descriptorTextB = new Block(encodeUtf8("DESCRIPTOR_B"), []).address
      const descriptorEdgesA = edgeSet([descriptorTextA])
      const descriptorEdgesB = edgeSet([descriptorTextB])
      const descriptorDataA = contextDescriptorData({ name: "main", description: "descriptor a", parameters: schema }, descriptorEdgesA.findIndex((edge) => edge.equals(descriptorTextA)))
      const descriptorDataB = contextDescriptorData({ name: "main", description: "descriptor b", parameters: schema }, descriptorEdgesB.findIndex((edge) => edge.equals(descriptorTextB)))
      const descriptorA = new Block(descriptorDataA, descriptorEdgesA).address
      const descriptorB = new Block(descriptorDataB, descriptorEdgesB).address
      const kinds: string[] = []
      const invocationNames: string[] = []
      const forks: string[] = []
      const model: Model = {
        generate: async (context) => {
          if (pendingCalls(context).length > 0) return { items: [], finishReason: "stop" }
          const results = resultMessages(context).length
          const current = systemOf(context)
          if (current === "DESCRIPTOR_A") return ScriptedModel.say("DESCRIPTOR_A_OK")
          if (current === "DESCRIPTOR_B") return ScriptedModel.say("DESCRIPTOR_B_OK")
          if (current.startsWith("FACTORY_A ") && results === 0) return ScriptedModel.call("build", { sources: [reference(sourceA)] })
          if (current.startsWith("FACTORY_B ") && results === 0) return ScriptedModel.call("build", { sources: [reference(sourceB)] })
          if (current.startsWith("FACTORY_A ")) return ScriptedModel.say(JSON.stringify(reference(descriptorA)))
          if (current.startsWith("FACTORY_B ")) return ScriptedModel.say(JSON.stringify(reference(descriptorB)))
          if (results === 0) return ScriptedModel.bundle({ tool: "factory_a", args: {} }, { tool: "factory_b", args: {} })
          if (results === 2) return ScriptedModel.bundle(
            { tool: "call", args: { tool: reference(descriptorA), argument: {} } },
            { tool: "call", args: { tool: reference(descriptorB), argument: {} } },
          )
          assert.match(context.messages.flatMap((message) => message.content).flatMap((part) => part.kind === "text" ? [part.text] : []).join("\n"), /DESCRIPTOR_A_OK/)
          assert.match(context.messages.flatMap((message) => message.content).flatMap((part) => part.kind === "text" ? [part.text] : []).join("\n"), /DESCRIPTOR_B_OK/)
          return ScriptedModel.say("FACTORY_FANOUT_OK")
        },
      }
      const memory = volatileMemory()
      const machine = new Machine({
        memory,
        heads: new VolatileHead(),
        resultBytes,
        model: () => model,
        tools: [build],
        observe: (event) => {
          if (event.kind === "processor.output") {
            kinds.push(...event.kinds)
            invocationNames.push(...event.invocations.map((invocation) => invocation.name))
          }
          if (event.kind === "processor.fork") forks.push(event.request)
        },
      })
      await machine.start(exportBundle(source, root), unit(memory))
      await machine.run(32)
      assert.equal(machine.status, "terminal")
      assert.equal(text(machine.compile()), "FACTORY_FANOUT_OK")
      assert.equal(invocationNames.filter((name) => name !== "build").length, 4)
      assert.equal(invocationNames.filter((name) => name === "build").length, 2)
      assert.deepEqual(fanouts(forks), [2, 2])
    },
  },
]

let failed = false
for (const witness of cases) {
  const started = Date.now()
  try {
    await witness.run()
    console.log(JSON.stringify({ witness: witness.name, ok: true, milliseconds: Date.now() - started }))
  } catch (error) {
    failed = true
    console.log(JSON.stringify({ witness: witness.name, ok: false, milliseconds: Date.now() - started, error: errorMessage(error) }))
  }
}
console.log(JSON.stringify({ ok: !failed, witnesses: cases.length }))
if (failed) process.exitCode = 1
