import assert from "node:assert/strict"
import test from "node:test"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import type { ContextDescriptorSource } from "../compiler/source-format.ts"
import { compileSeed } from "../composition/seed.ts"
import { Machine, type MachineObserver } from "../machine.ts"
import { readContextDescriptor } from "../processor/context-descriptor.ts"
import { encodeJson } from "../utils/json.ts"
import type { Context, Model } from "../model.ts"
import { checkProcessor } from "../scripts/processor-check.ts"

const descriptor = (name: string, tools: readonly string[] = []): ContextDescriptorSource => ({
  name, tools, description: `${name} test`, parameters: { type: "object" }, body: `Execute ${name}.`,
})
const calls = (context: Context) => context.messages.flatMap((message) => message.role === "assistant" ? message.calls ?? [] : [])
const run = async (descriptors: readonly ContextDescriptorSource[], model: (name: string) => Model) => {
  const memory = volatileMemory()
  const trace: Parameters<MachineObserver>[0][] = []
  const machine = new Machine({ memory, heads: new VolatileHead(), resultBytes: 10_000,
    model: (target) => model(readContextDescriptor(memory, target).name), observe: (event) => trace.push(event),
  })
  await machine.start(compileSeed(new Map(descriptors.map((held) => [held.name, held])), "root"), memory.append(encodeJson({}), []))
  await machine.run(32)
  return { memory, machine, trace }
}

test("processor eval accepts extra reads and arbitrary final wording, but requires the stored value to be read", async () => {
  for (const variant of ["normal", "extra-read", "wrong-value", "skip-load"]) {
    const held = await run([descriptor("root", ["child"]), descriptor("child")], (name) => ({ generate: async (context) => {
      if (name === "child") return ScriptedModel.say("The child has finished.")
      const invoked = calls(context)
      if (invoked.length === 0) return ScriptedModel.call("store", { value: variant === "wrong-value" ? "goodbye" : "hello" })
      const loaded = invoked.filter((call) => call.tool === "load").length
      if (variant !== "skip-load" && loaded < (variant === "extra-read" ? 2 : 1)) {
        const stored = context.messages.find((message) => message.role === "tool")
        assert.ok(stored?.role === "tool")
        return ScriptedModel.call("load", { from: stored.address })
      }
      if (!invoked.some((call) => call.tool === "child")) return ScriptedModel.call("child", { token: "alpha" })
      return ScriptedModel.say("Storage, reading and child execution are complete.")
    } }))
    const check = () => checkProcessor(held.memory, held.machine, held.trace, { batches: [{ parent: ["root"], children: ["child"] }], roundTrip: "hello" })
    if (["normal", "extra-read"].includes(variant)) assert.doesNotThrow(check)
    else assert.throws(check, /stored value must be loaded/)
  }
})

test("processor eval accepts repeated child calls, but requires both branches and their nested completions", async () => {
  for (const variant of ["normal", "repeat", "skip-branch", "skip-nested", "failed-child", "sequential"]) {
    const held = await run([descriptor("root", ["left", "right"]), descriptor("left", ["shared"]), descriptor("right", ["shared"]), descriptor("shared")], (name) => ({ generate: async (context) => {
      if (name === "shared") {
        if (variant === "failed-child") throw new Error("child provider unavailable")
        return ScriptedModel.say("Nested work finished.")
      }
      const invoked = calls(context)
      if (name === "root") {
        if (invoked.length === 0) return variant === "skip-branch" || variant === "sequential"
          ? ScriptedModel.call("left", {})
          : ScriptedModel.bundle({ tool: "left", args: {} }, { tool: "right", args: {} })
        if (variant === "sequential" && invoked.length === 1) return ScriptedModel.call("right", {})
      } else if (!(variant === "skip-nested" && name === "right") && invoked.length < (variant === "repeat" ? 2 : 1)) {
        return ScriptedModel.call("shared", { branch: name })
      }
      return ScriptedModel.say("Done, with all available results.")
    } }))
    const check = () => checkProcessor(held.memory, held.machine, held.trace, { batches: [
      { parent: ["root"], children: ["left", "right"] },
      { parent: ["root", "left"], children: ["shared"] },
      { parent: ["root", "right"], children: ["shared"] },
    ] })
    if (["normal", "repeat"].includes(variant)) assert.doesNotThrow(check)
    else assert.throws(check, /must complete/)
  }
})
