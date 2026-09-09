import assert from "node:assert/strict"
import test from "node:test"
import { ScriptedModel } from "../adapters/scripted-model.ts"
import { VolatileHead } from "../adapters/volatile-head.ts"
import { volatileMemory } from "../adapters/volatile-storage.ts"
import { Machine } from "../machine.ts"
import { edgeSet } from "../memory/block.ts"
import { exportBundle } from "../memory/bundle.ts"
import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { contextDescriptorData } from "../processor/context-descriptor.ts"
import { appendValue } from "../processor/invocation.ts"
import type { Context, Model } from "../model.ts"

const descriptor = (memory: Memory, name: string, tools: readonly Address[] = []): Address => {
  const system = memory.append(new TextEncoder().encode(name), [])
  const edges = edgeSet([system, ...tools])
  return memory.append(contextDescriptorData({ name, description: name, parameters: { type: "object" } }, edges.findIndex(edge => edge.equals(system))), edges)
}

test("the last word is asked again: a rejected generation does not count against the frame's limit, so a frame whose last words were refused returns on the next ask", async () => {
  const memory = volatileMemory()
  const worker = descriptor(memory, "worker")
  const root = descriptor(memory, "root", [worker])
  let workerTurns = 0
  const workerModel: Model = { generate: async (context: Context) => {
    workerTurns += 1
    if (workerTurns === 1) return ScriptedModel.call("store", { value: "first" })
    if (workerTurns === 2) return { items: [{ kind: "call", tool: "bash", arguments: { command: "echo" } }], finishReason: "tool" }
    assert.equal(context.toolChoice, "none", "the frame's last generation accepts no call")
    return ScriptedModel.say("the worker's return")
  } }
  let rootTurns = 0
  const rootModel: Model = { generate: async (context: Context) => {
    rootTurns += 1
    if (rootTurns === 1) return ScriptedModel.call("worker", { task: "one" })
    const texts = context.messages.map((message) => message.content.map((part) => part.kind === "text" ? part.text : "").join(""))
    if (!texts.some((text) => text.includes("the worker's return"))) return { items: [], finishReason: "stop" }
    return ScriptedModel.say("done")
  } }
  const machine = new Machine({ memory, heads: new VolatileHead(), resultBytes: 10_000, frameSteps: 2, model: (target) => target.equals(worker) ? workerModel : rootModel })
  machine.start(exportBundle(memory, root), appendValue(memory, {}))
  await machine.run(12)
  assert.equal(machine.status, "terminal")
  assert.equal(workerTurns, 3, "two admitted generations, one rejected in between, then the return")
})
