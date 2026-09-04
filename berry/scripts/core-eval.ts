import assert from "node:assert/strict"
import { CommandModel } from "../adapters/command-model.ts"
import { ScriptedModel } from "../adapters/scripted-model.ts"
import { VolatileHead } from "../adapters/volatile-head.ts"
import { volatileMemory } from "../adapters/volatile-storage.ts"
import { compileSeed } from "../composition/seed.ts"
import { readSource } from "../composition/source.ts"
import { Machine } from "../machine.ts"
import type { Address } from "../memory/address.ts"
import { edgeSet } from "../memory/block.ts"
import { exportBundle, importBundle } from "../memory/bundle.ts"
import { closure } from "../memory/graph.ts"
import type { Memory } from "../memory/memory.ts"
import type { Model } from "../processor/model.ts"
import { Processor } from "../processor/processor.ts"
import { instructionAt, readEvent } from "../processor/record.ts"
import { line } from "../processor/registers.ts"
import { contextDescriptorData, readContextDescriptor } from "../processor/context-descriptor.ts"

const encoder = new TextEncoder()
const schema = Object.freeze({ type: "object" as const, additionalProperties: true })

const descriptor = (
  memory: Memory,
  name: string,
  system: string,
  tools: readonly Address[] = [],
  systemEdges: readonly Address[] = [],
): Address => {
  const text = memory.append(encoder.encode(system), systemEdges)
  const edges = edgeSet([text, ...tools])
  return memory.append(contextDescriptorData({ name, description: `${name} context descriptor`, parameters: schema }, edges.findIndex((edge) => edge.equals(text))), edges)
}

const text = (context: Parameters<Model["generate"]>[0]): string => context.messages.at(-1)?.content.flatMap((part) => part.kind === "text" ? [part.text] : []).join("\n") ?? ""

type Case = Readonly<{ name: string; run(): void | Promise<void> }>

const cases: readonly Case[] = [
  {
    name: "source-context-descriptor-bundle",
    run: () => {
      const compiled = compileSeed(readSource(new URL("../seed", import.meta.url).pathname), "shell")
      const memory = volatileMemory()
      const root = importBundle(memory, compiled.bundle)
      assert.equal(readContextDescriptor(memory, root).name, "shell")
      assert.equal(closure(memory, root).length, 20)
      assert.deepEqual(new Processor(memory).compile(new Processor(memory).origin(root)).tools.map((tool) => tool.name), ["command", "workflow", "load", "store", "call"])
    },
  },
  {
    name: "native-tool-lowers-to-call",
    run: () => {
      const memory = volatileMemory()
      const child = descriptor(memory, "child", "CHILD")
      const root = descriptor(memory, "root", "ROOT", [child])
      const processor = new Processor(memory)
      const origin = processor.origin(root)
      const caller = processor.step(processor.state(origin), ScriptedModel.call("child", { token: 7 }))
      const request = line(memory, caller).find(({ event }) => event.kind === "output")?.address
      assert.ok(request !== undefined)
      const call = instructionAt(memory, request, 0)
      assert.equal(call.kind, "call")
      assert.equal(call.kind === "call" ? call.target.toString() : "", child.toString())
      assert.deepEqual(call.kind === "call" ? call.argument : undefined, { token: 7 })
      assert.deepEqual(processor.compile(caller).messages.at(-1)?.role, "assistant")
    },
  },
  {
    name: "raw-call-remains-addressed-instruction",
    run: () => {
      const memory = volatileMemory()
      const child = descriptor(memory, "child", "CHILD")
      const root = descriptor(memory, "root", `target=${child}`, [], [child])
      const processor = new Processor(memory)
      const origin = processor.origin(root)
      const context = processor.compile(origin)
      assert.ok(context.addresses.includes(child.toString()))
      assert.equal(context.tools.some((tool) => tool.name === "child"), false)
      const caller = processor.step(processor.state(origin), ScriptedModel.call("call", { target: child.toString() }))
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
      const machine = new Machine({ memory: volatileMemory(), heads: new VolatileHead(), selectModel: (target) => target.equals(root) ? rootModel : child })
      machine.start(exportBundle(source, root))
      const result = await machine.run(8)
      assert.equal(result.steps, 4)
      assert.equal(machine.terminal, true)
      assert.equal(text(machine.compile()), "ROOT_OK")
    },
  },
  {
    name: "context-descriptor-selected-host-capability",
    run: async () => {
      const source = volatileMemory()
      const command = descriptor(source, "command", "COMMAND")
      const root = descriptor(source, "root", "ROOT", [command])
      const capability = new CommandModel({
        computer: {
          spawn: () => Promise.resolve({
            stop: () => Promise.resolve(),
            events: () => (async function* () {
              yield { kind: "stdout" as const, bytes: encoder.encode("OK") }
              yield { kind: "exit" as const, code: 0, signal: null }
            })(),
          }),
        },
        timeoutMs: 1_000,
        maxOutputBytes: 1_024,
      })
      const model = new ScriptedModel([ScriptedModel.call("command", { command: "true" }), ScriptedModel.say("DONE")])
      const memory = volatileMemory()
      const machine = new Machine({ memory, heads: new VolatileHead(), selectModel: (target) => target.equals(command) ? capability : model })
      machine.start(exportBundle(source, root))
      const result = await machine.run(5)
      assert.equal(readEvent(memory, result.head).kind, "output")
      assert.equal(text(machine.compile()), "DONE")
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
