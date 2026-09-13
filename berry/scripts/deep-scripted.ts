import { pinnedArgument } from "./eval-value.ts"
import assert from "node:assert/strict"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import type { Context, Generation } from "../model.ts"
import { isJsonObject, jsonObject, type Json } from "../utils/json.ts"
import { parseJson } from "../utils/parse-json.cjs"
import { canonicalized } from "../processor/references.ts"
import { presentedResult, resultMessages, sameReference, speechValue } from "./eval-value.ts"

export const deepArgument = (context: Context): Readonly<Record<string, Json>> => {
  const first = context.messages.find(message => message.role === "user")?.content[0]
  assert.ok(first?.kind === "text")
  const value = pinnedArgument(context)
  assert.ok(value !== undefined)
  // The window speaks short: the argument is read as the record keeps it, every spelling the window resolves whole.
  return jsonObject(parseJson(canonicalized(context.addresses, value)), "argument")
}

// A small reference program consumes only the same projected messages as an LLM.
// It has no Memory access and no mutable per-frame state to conceal restoration bugs.
export const scriptedDeep = (context: Context): Generation => {
  const args = deepArgument(context)
  const calls = context.messages.flatMap(message => message.role === "assistant" ? message.calls ?? [] : [])
  const results = resultMessages(context)
  if (calls.some(call => !results.some(result => result.call === call.id))) return { items: [], finishReason: "stop" }
  const value = (callId: string): Readonly<Record<string, Json>> => {
    const result = results.find(message => message.call === callId)
    assert.ok(result !== undefined)
    const description = presentedResult(result)
    let presented = speechValue(Object.hasOwn(description, "value") ? description.value! : description.content!)
    if (typeof presented === "string") {
      const part = result.content[0]
      assert.ok(part?.kind === "text")
      const evidence = jsonObject(parseJson(part.text), "result presentation")
      const named = presented
      const preview = Array.isArray(evidence.references) ? evidence.references.find(held => isJsonObject(held) && sameReference(context, held.address, named) && held.contentShown === true) : undefined
      if (isJsonObject(preview)) presented = speechValue(Object.hasOwn(preview, "value") ? preview.value! : preview.content!)
    }
    return jsonObject(presented, "result")
  }
  const loaded = (address: Json | undefined) => {
    const call = calls.find(call => call.tool === "load" && sameReference(context, jsonObject(call.args, "load").from, address))
    return call === undefined ? undefined : value(call.id)
  }
  const task = loaded(args.task)
  if (task === undefined) return ScriptedModel.bundle(
    { tool: "load", args: { from: args.task! } },
    ...(args.previous === undefined ? [] : [{ tool: "load", args: { from: args.previous } }]),
  )
  if (task.requiresPrevious === true && args.previous === undefined) return ScriptedModel.say(JSON.stringify({ error: "missing argument: previous; retry this stage with the preceding successful result address" }))
  const children = task.children as readonly Readonly<{ task: string; tool?: string }>[]
  const childCalls = calls.filter(call => call.tool !== "load" && call.tool !== "store" && !Object.hasOwn(value(call.id), "error"))
  const previous = args.previous === undefined ? 0 : Number(loaded(args.previous)!.total)
  if (childCalls.length < children.length) {
    const selected = task.mode === "pipeline" ? children.slice(childCalls.length, childCalls.length + 1) : children
    return ScriptedModel.bundle(...selected.map(child => {
      const preceding = childCalls.at(-1)
      const before = task.mode !== "pipeline" ? undefined : preceding === undefined ? args.previous : results.find(result => result.call === preceding.id)!.address
      const argument = { task: child.task, ...(args.self === undefined ? {} : { self: args.self }), ...(before === undefined ? {} : { previous: before }) }
      return args.self === undefined ? { tool: child.tool!, args: argument } : { tool: "call", args: { tool: args.self, argument } }
    }))
  }
  const totals = childCalls.map(call => Number(value(call.id).total))
  const total = Number(task.bias) + (task.mode === "pipeline" ? totals.at(-1) ?? previous : previous + totals.reduce((sum, value) => sum + value, 0))
  const artifact = { id: task.id!, total, children: childCalls.map(call => results.find(result => result.call === call.id)!.address), ...(args.previous === undefined ? {} : { previous: args.previous }) }
  if (task.id === "root") {
    const stored = calls.find(call => call.tool === "store")
    if (stored === undefined) return ScriptedModel.call("store", { value: artifact })
    const address = results.find(result => result.call === stored.id)!.address
    if (loaded(address) === undefined) return ScriptedModel.call("load", { from: address })
    return ScriptedModel.say(JSON.stringify(address))
  }
  return ScriptedModel.say(JSON.stringify(artifact))
}
