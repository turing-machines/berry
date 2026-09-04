import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { HostComputer } from "../adapters/host-computer.ts"
import { ModelExecutor } from "../adapters/model-executor.ts"
import { ScriptedModel } from "../adapters/scripted-model.ts"
import { VolatileHead } from "../adapters/volatile-head.ts"
import { volatileMemory } from "../adapters/volatile-storage.ts"
import { Build } from "../composition/build.ts"
import { compileSeed } from "../composition/seed.ts"
import { readSource } from "../composition/source.ts"
import { Machine } from "../machine.ts"
import { Address } from "../memory/address.ts"
import { Block, edgeSet } from "../memory/block.ts"
import { exportBundle, importBundle } from "../memory/bundle.ts"
import { closure } from "../memory/graph.ts"
import type { Memory } from "../memory/memory.ts"
import type { Model } from "../processor/model.ts"
import { Processor } from "../processor/processor.ts"
import { invocationAt, readEvent } from "../processor/record.ts"
import { line } from "../processor/registers.ts"
import { contextDescriptorData, readContextDescriptor } from "../processor/context-descriptor.ts"
import { executorData } from "../processor/executor.ts"
import { encodeHex } from "../processor/hex.ts"
import { decodeJson, encodeJson } from "../processor/json.ts"
import { ComputerTools } from "../world/computer-tools.ts"
import { BashExecutor } from "../world/bash-executor.ts"

const encoder = new TextEncoder()
const schema = Object.freeze({ type: "object" as const, additionalProperties: true })
const unit = (memory: Memory) => memory.append(encodeJson({}), [])
const programSource = (name: string, body: string): string => `---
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
  entry: string,
  tools: readonly Address[] = [],
  entryEdges: readonly Address[] = [],
  executorName = "model",
): Address => {
  const executor = memory.append(executorData(executorName), [])
  const text = memory.append(encoder.encode(entry), entryEdges)
  const edges = edgeSet([executor, text, ...tools])
  return memory.append(contextDescriptorData(
    { name, description: `${name} context descriptor`, parameters: schema },
    edges.findIndex((edge) => edge.equals(executor)),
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
      const root = importBundle(memory, compileSeed(readSource(new URL("../seed", import.meta.url).pathname), "shell"))
      assert.equal(readContextDescriptor(memory, root).name, "shell")
      assert.equal(closure(memory, root).length, 21)
      assert.deepEqual(new Processor(memory).compile(new Processor(memory).origin(root, unit(memory))).tools.map((tool) => tool.name), ["language", "workflow", "load", "store", "call"])
    },
  },
  {
    name: "runtime-source-build-and-call",
    run: async () => {
      const memory = volatileMemory()
      const build = new Build({ sources: 8, bytes: 100_000 })
      const source = memory.append(encoder.encode(programSource("program", "PROGRAM")), [])
      const root = descriptor(memory, "root", `ROOT ${source}`, [], [source])
      const processor = new Processor(memory, [build])
      let head = processor.origin(root, unit(memory))
      head = processor.step(processor.state(head), ScriptedModel.call("build", { root: source.toString(), sources: [] }))
      const waiting = processor.state(head)
      const pending = waiting.status === "waiting" ? waiting.tools[0] : undefined
      assert.ok(pending !== undefined)
      const program = await pending.execute(memory, pending)
      assert.equal((await pending.execute(memory, pending)).toString(), program.toString())
      head = processor.resolve(head, pending.request, pending.slot, program)
      assert.ok(processor.compile(head).addresses.includes(program.toString()))
      head = processor.step(processor.state(head), ScriptedModel.call("call", { tool: program.toString(), argument: processor.compile(head).argument }))
      const running = processor.state(head)
      const child = running.status === "waiting" ? running.children[0]?.head : undefined
      assert.ok(child !== undefined)
      assert.equal(processor.compile(child).entry, "PROGRAM")
    },
  },
  {
    name: "native-tool-lowers-to-invocation",
    run: () => {
      const memory = volatileMemory()
      const child = descriptor(memory, "child", "CHILD")
      const root = descriptor(memory, "root", "ROOT", [child])
      const processor = new Processor(memory)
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
      assert.deepEqual(processor.compile(caller).messages.at(-1)?.role, "assistant")
    },
  },
  {
    name: "raw-call-lowers-to-addressed-invocation",
    run: () => {
      const memory = volatileMemory()
      const child = descriptor(memory, "child", "CHILD")
      const root = descriptor(memory, "root", `target=${child}`, [], [child])
      const processor = new Processor(memory)
      const origin = processor.origin(root, unit(memory))
      const context = processor.compile(origin)
      assert.ok(context.addresses.includes(child.toString()))
      assert.equal(context.tools.some((tool) => tool.name === "child"), false)
      const caller = processor.step(processor.state(origin), ScriptedModel.call("call", { tool: child.toString(), argument: context.argument }))
      const state = processor.state(caller)
      assert.equal(state.status === "waiting" ? state.children.length : 0, 1)
    },
  },
  {
    name: "nested-fanout-and-join",
    run: async () => {
      const source = volatileMemory()
      const left = descriptor(source, "left", "LEFT")
      const right = descriptor(source, "right", "RIGHT")
      const root = descriptor(source, "root", "ROOT", [left, right])
      const rootModel = new ScriptedModel([
        ScriptedModel.bundle({ tool: "left", args: {} }, { tool: "right", args: {} }),
        ScriptedModel.say("ROOT_OK"),
      ])
      const child = new ScriptedModel([ScriptedModel.say("CHILD_OK"), ScriptedModel.say("CHILD_OK")])
      const memory = volatileMemory()
      const machine = new Machine({ memory, heads: new VolatileHead(), executors: [new ModelExecutor((target) => target.equals(root) ? rootModel : child)] })
      machine.start(exportBundle(source, root), unit(memory))
      const result = await machine.run(8)
      assert.equal(result.steps, 4)
      assert.equal(machine.terminal, true)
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
          write: (bytes) => Promise.resolve(bytes.length),
          close: () => Promise.resolve(),
          stop: () => Promise.resolve(),
          events: () => (async function* () {
            yield { kind: "stdout" as const, bytes: encoder.encode("OK") }
            yield { kind: "exit" as const, code: 0, signal: null }
          })(),
        }),
      }, 1_024)
      const model = new ScriptedModel([ScriptedModel.call("spawn", { command: "true", waitMs: 1_000 }), ScriptedModel.say("DONE")])
      const memory = volatileMemory()
      const machine = new Machine({ memory, heads: new VolatileHead(), executors: [new ModelExecutor(() => model)], tools: tools.tools })
      machine.start(exportBundle(source, root), unit(memory))
      const result = await machine.run(5)
      await tools.shutdown()
      assert.equal(readEvent(memory, result.head).kind, "output")
      assert.equal(text(machine.compile()), "DONE")
    },
  },
  {
    name: "bash-entry-runs-as-root-computation",
    run: async () => {
      const workspace = mkdtempSync(join(tmpdir(), "berry-entry-eval-"))
      try {
        const source = volatileMemory()
        const root = descriptor(source, "root", "input=$(cat)\nprintf 'CODE:%s:%s' \"$BERRY_ARGUMENT\" \"$input\"", [], [], "bash")
        const memory = volatileMemory()
        const argument = memory.append(encodeJson({ token: "alpha" }), [])
        const executors: string[] = []
        const machine = new Machine({
          memory,
          heads: new VolatileHead(),
          executors: [new BashExecutor(memory, new HostComputer({ root: workspace, environment: {}, isolated: false }), 5_000, 4_096)],
          observe: (event) => { if (event.kind === "machine.executor") executors.push(event.executor) },
        })
        machine.start(exportBundle(source, root), argument)
        const result = await machine.run(2)
        assert.equal(result.steps, 1)
        assert.equal(machine.terminal, true)
        assert.equal(text(machine.compile()), `CODE:${argument}:{"token":"alpha"}`)
        assert.deepEqual(executors, [memory.append(executorData("bash"), []).toString()])
      } finally {
        rmSync(workspace, { recursive: true, force: true })
      }
    },
  },
  {
    name: "reference-nested-fanout-builds-dag",
    run: async () => {
      const source = volatileMemory()
      const artifacts = Object.fromEntries(["left_a", "left_b", "right_a", "right_b"].map((name) => [name, source.append(encoder.encode(name), [])])) as Record<string, Address>
      const leftA = descriptor(source, "left_a", `RETURN ${artifacts["left_a"]}`, [], [artifacts["left_a"]!])
      const leftB = descriptor(source, "left_b", `RETURN ${artifacts["left_b"]}`, [], [artifacts["left_b"]!])
      const rightA = descriptor(source, "right_a", `RETURN ${artifacts["right_a"]}`, [], [artifacts["right_a"]!])
      const rightB = descriptor(source, "right_b", `RETURN ${artifacts["right_b"]}`, [], [artifacts["right_b"]!])
      const left = descriptor(source, "left", "LEFT", [leftA, leftB])
      const right = descriptor(source, "right", "RIGHT", [rightA, rightB])
      const root = descriptor(source, "root", "ROOT", [left, right])
      const leftAggregate = new Block(encoder.encode("left"), [artifacts["left_a"]!, artifacts["left_b"]!]).address
      const rightAggregate = new Block(encoder.encode("right"), [artifacts["right_a"]!, artifacts["right_b"]!]).address
      const finalAggregate = new Block(encoder.encode("root"), [leftAggregate, rightAggregate]).address
      const kinds: string[] = []
      const invocationNames: string[] = []
      const forks: string[] = []
      const model: Model = {
        generate: async (context) => {
          const results = context.messages.filter((message) => message.role === "tool").length
          const leaf = Object.values(artifacts).find((address) => context.entry === `RETURN ${address}`)
          if (leaf !== undefined) return { items: [{ kind: "reference", address: leaf.toString() }], finishReason: "stop" }
          if (context.entry === "LEFT" && results === 0) return ScriptedModel.bundle({ tool: "left_a", args: {} }, { tool: "left_b", args: {} })
          if (context.entry === "RIGHT" && results === 0) return ScriptedModel.bundle({ tool: "right_a", args: {} }, { tool: "right_b", args: {} })
          if (context.entry === "LEFT" && results === 2) return ScriptedModel.call("store", { data: encodeHex(encoder.encode("left")), edges: [artifacts["left_a"]!.toString(), artifacts["left_b"]!.toString()] })
          if (context.entry === "RIGHT" && results === 2) return ScriptedModel.call("store", { data: encodeHex(encoder.encode("right")), edges: [artifacts["right_a"]!.toString(), artifacts["right_b"]!.toString()] })
          if (context.entry === "LEFT") return { items: [{ kind: "reference", address: leftAggregate.toString() }], finishReason: "stop" }
          if (context.entry === "RIGHT") return { items: [{ kind: "reference", address: rightAggregate.toString() }], finishReason: "stop" }
          if (results === 0) return ScriptedModel.bundle({ tool: "left", args: {} }, { tool: "right", args: {} })
          if (results === 2) return ScriptedModel.call("store", { data: encodeHex(encoder.encode("root")), edges: [leftAggregate.toString(), rightAggregate.toString()] })
          return { items: [{ kind: "reference", address: finalAggregate.toString() }], finishReason: "stop" }
        },
      }
      const memory = volatileMemory()
      const machine = new Machine({
        memory,
        heads: new VolatileHead(),
        executors: [new ModelExecutor(() => model)],
        observe: (event) => {
          if (event.kind === "processor.output") {
            kinds.push(...event.kinds)
            invocationNames.push(...event.invocations.map((invocation) => invocation.name))
          }
          if (event.kind === "processor.fork") forks.push(event.request)
        },
      })
      machine.start(exportBundle(source, root), unit(memory))
      const result = await machine.run(32)
      const terminal = readEvent(memory, result.head)
      assert.equal(terminal.kind === "output" && terminal.items[0]?.kind === "reference" ? terminal.items[0].address.toString() : undefined, finalAggregate.toString())
      assert.deepEqual(memory.get(finalAggregate)?.edges.map(String), [leftAggregate, rightAggregate].sort((a, b) => Address.compare(a, b)).map(String))
      assert.deepEqual(memory.get(leftAggregate)?.edges.map(String), [artifacts["left_a"]!, artifacts["left_b"]!].sort((a, b) => Address.compare(a, b)).map(String))
      assert.deepEqual(memory.get(rightAggregate)?.edges.map(String), [artifacts["right_a"]!, artifacts["right_b"]!].sort((a, b) => Address.compare(a, b)).map(String))
      assert.equal(kinds.filter((kind) => kind === "reference").length, 7)
      assert.equal(invocationNames.filter((name) => name !== "store").length, 6)
      assert.equal(invocationNames.filter((name) => name === "store").length, 3)
      assert.deepEqual(fanouts(forks), [2, 2, 2])
    },
  },
  {
    name: "reference-factory-fanout-invokes-returned-programs",
    run: async () => {
      const source = volatileMemory()
      const executor = source.append(executorData("model"), [])
      const factoryA = descriptor(source, "factory_a", `FACTORY_A ${executor}`, [], [executor])
      const factoryB = descriptor(source, "factory_b", `FACTORY_B ${executor}`, [], [executor])
      const root = descriptor(source, "root", "ROOT", [factoryA, factoryB])
      const programTextA = new Block(encoder.encode("PROGRAM_A"), []).address
      const programTextB = new Block(encoder.encode("PROGRAM_B"), []).address
      const programEdgesA = edgeSet([executor, programTextA])
      const programEdgesB = edgeSet([executor, programTextB])
      const programDataA = contextDescriptorData({ name: "program_a", description: "program a", parameters: schema }, programEdgesA.findIndex((edge) => edge.equals(executor)), programEdgesA.findIndex((edge) => edge.equals(programTextA)))
      const programDataB = contextDescriptorData({ name: "program_b", description: "program b", parameters: schema }, programEdgesB.findIndex((edge) => edge.equals(executor)), programEdgesB.findIndex((edge) => edge.equals(programTextB)))
      const programA = new Block(programDataA, programEdgesA).address
      const programB = new Block(programDataB, programEdgesB).address
      const kinds: string[] = []
      const invocationNames: string[] = []
      const forks: string[] = []
      const model: Model = {
        generate: async (context) => {
          const results = context.messages.filter((message) => message.role === "tool").length
          if (context.entry === "PROGRAM_A") return ScriptedModel.say("PROGRAM_A_OK")
          if (context.entry === "PROGRAM_B") return ScriptedModel.say("PROGRAM_B_OK")
          if (context.entry.startsWith("FACTORY_A") && results === 0) return ScriptedModel.call("store", { data: encodeHex(encoder.encode("PROGRAM_A")), edges: [] })
          if (context.entry.startsWith("FACTORY_B") && results === 0) return ScriptedModel.call("store", { data: encodeHex(encoder.encode("PROGRAM_B")), edges: [] })
          if (context.entry.startsWith("FACTORY_A") && results === 1) return ScriptedModel.call("store", { data: encodeHex(programDataA), edges: programEdgesA.map(String) })
          if (context.entry.startsWith("FACTORY_B") && results === 1) return ScriptedModel.call("store", { data: encodeHex(programDataB), edges: programEdgesB.map(String) })
          if (context.entry.startsWith("FACTORY_A")) return { items: [{ kind: "reference", address: programA.toString() }], finishReason: "stop" }
          if (context.entry.startsWith("FACTORY_B")) return { items: [{ kind: "reference", address: programB.toString() }], finishReason: "stop" }
          if (results === 0) return ScriptedModel.bundle({ tool: "factory_a", args: {} }, { tool: "factory_b", args: {} })
          if (results === 2) return ScriptedModel.bundle(
            { tool: "call", args: { tool: programA.toString(), argument: context.argument } },
            { tool: "call", args: { tool: programB.toString(), argument: context.argument } },
          )
          assert.match(context.messages.flatMap((message) => message.content).flatMap((part) => part.kind === "text" ? [part.text] : []).join("\n"), /PROGRAM_A_OK/)
          assert.match(context.messages.flatMap((message) => message.content).flatMap((part) => part.kind === "text" ? [part.text] : []).join("\n"), /PROGRAM_B_OK/)
          return ScriptedModel.say("FACTORY_FANOUT_OK")
        },
      }
      const memory = volatileMemory()
      const machine = new Machine({
        memory,
        heads: new VolatileHead(),
        executors: [new ModelExecutor(() => model)],
        observe: (event) => {
          if (event.kind === "processor.output") {
            kinds.push(...event.kinds)
            invocationNames.push(...event.invocations.map((invocation) => invocation.name))
          }
          if (event.kind === "processor.fork") forks.push(event.request)
        },
      })
      machine.start(exportBundle(source, root), unit(memory))
      await machine.run(32)
      assert.equal(machine.terminal, true)
      assert.equal(text(machine.compile()), "FACTORY_FANOUT_OK")
      assert.equal(kinds.filter((kind) => kind === "reference").length, 2)
      assert.equal(invocationNames.filter((name) => name !== "store").length, 4)
      assert.equal(invocationNames.filter((name) => name === "store").length, 4)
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
    console.log(JSON.stringify({ witness: witness.name, ok: false, milliseconds: Date.now() - started, error: error instanceof Error ? error.message : String(error) }))
  }
}
console.log(JSON.stringify({ ok: !failed, witnesses: cases.length }))
if (failed) process.exitCode = 1
