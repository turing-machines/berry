import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { Machine, type MachineObserver } from "../machine.ts"
import type { Context, Generation, Model } from "../model.ts"
import { jsonObject } from "../utils/json.ts"
import { deepArgument, scriptedDeep } from "./deep-scripted.ts"
import { prepareDeep, type DeepScenario } from "./deep-workload.ts"
import { presentedResult, resultMessages, pendingCalls, sameReference, speechValue } from "./eval-value.ts"

export const resultScenarios: readonly DeepScenario[] = [
  { name: "handoff-read", dynamic: false, plan: { id: "root", bias: -3, children: [{ id: "B", bias: 14, children: [] }] } },
  { name: "child-perspective", dynamic: false, plan: { id: "root", bias: -3, children: [{ id: "B", bias: 2, children: [{ id: "C", bias: 22, children: [] }] }] } },
  { name: "loaded-child", dynamic: false, plan: { id: "root", bias: -3, children: [{ id: "B", bias: 2, children: [{ id: "C", bias: 22, children: [] }] }] } },
  { name: "completed-batch", dynamic: true, plan: { id: "root", bias: 1, children: [{ id: "pair", bias: 12, children: [] }, { id: "other", bias: 4, children: [] }] } },
  { name: "pipeline-perspective", dynamic: false, plan: { id: "root", bias: 4, mode: "pipeline", children: [
    { id: "producer_4", bias: 4, children: [{ id: "producer_3", bias: 11, children: [] }] },
    { id: "transform", bias: 20, children: [] }, { id: "audit", bias: 2, children: [] },
  ] } },
]

/** Deterministic children recreate observed handoffs; only the resumed parent is under evaluation. */
export const prepareResult = async (scenario: DeepScenario) => {
  const memory = volatileMemory()
  const prepared = prepareDeep(memory, scenario)
  const rootTask = prepared.tasks.get("root")!
  const generate = (context: Context): Generation => {
    const generation = scriptedDeep(context)
    const argument = deepArgument(context)
    if (generation.finishReason !== "stop" || generation.items.length === 0 || argument.task === rootTask) return generation
    const id = [...prepared.tasks].find(([, address]) => address === argument.task)?.[0]
    const first = generation.items[0]
    if (first?.kind !== "text") throw new Error("fixture result is not text")
    const value = jsonObject(speechValue(first.text), "fixture result")
    if (scenario.name === "handoff-read" || scenario.name === "completed-batch" || scenario.name === "loaded-child") {
      const stored = context.messages.flatMap(message => message.role === "assistant" ? message.calls ?? [] : []).find(call => call.tool === "store")
      const children = value.children as readonly string[]
      if (stored === undefined) return ScriptedModel.call("store", { value: scenario.name === "loaded-child"
        ? { ...value, total: String(value.total), children: children.length === 1 ? { item: children[0]! } : children } : value })
      const message = context.messages.find(message => message.role === "tool" && message.call === stored.id)
      if (message?.role !== "tool") throw new Error("fixture store has no result")
      return ScriptedModel.say(`Artifact verified.\n\n${message.address}`)
    }
    if (id === "B" || id === "producer_4") {
      const child = resultMessages(context).findLast(message => message.role === "user")
      if (child === undefined) throw new Error("fixture child has no result")
      const result = presentedResult(child)
      const childValue = jsonObject(speechValue(result.value ?? result.content!), "fixture child result")
      return ScriptedModel.say(`My child returned total ${childValue.total} at ${child.address}.\n\nMy own task is ${id}, with total ${value.total}. My result object is:\n\n${first.text}`)
    }
    return generation
  }
  const pause = new Error("result fixture ready for parent continuation")
  const trace: Parameters<MachineObserver>[0][] = []
  const fixture: Model = { generate: async context => {
    if (deepArgument(context).task === rootTask) {
      const calls = context.messages.flatMap(message => message.role === "assistant" ? message.calls ?? [] : []).filter(call => call.tool !== "load" && call.tool !== "store")
      const child = resultMessages(context).find(message => calls.some(call => call.id === message.call))
      if (child !== undefined && pendingCalls(context).length === 0) {
        if (scenario.name === "loaded-child") {
          const address = speechValue(presentedResult(child).content!)
          if (typeof address !== "string") throw new Error("loaded-child fixture did not hand off an artifact")
          const reads = context.messages.flatMap(message => message.role === "assistant" ? message.calls ?? [] : [])
          if (!reads.some(call => call.tool === "load" && sameReference(context, jsonObject(call.args, "load").from, address))) return ScriptedModel.call("load", { from: address })
        }
        throw pause
      }
    }
    return generate(context)
  } }
  const machine = new Machine({ memory, heads: new VolatileHead(), resultBytes: 1_000_000, model: () => fixture, observe: event => trace.push(event) })
  await machine.start(prepared.bundle, prepared.argument)
  try { await machine.run(64) } catch (error) {
    if (!(error instanceof Error) || error.cause !== pause) throw error
  }
  if (machine.status !== "ready") throw new Error("result fixture did not pause at a ready parent")
  return { bundle: machine.export(), trace, child: { generate: async (context: Context) => generate(context) } satisfies Model }
}
