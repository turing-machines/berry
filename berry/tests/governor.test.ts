import assert from "node:assert/strict"
import { test } from "node:test"
import { Address } from "../memory/address.ts"
import type { Context } from "../processor/compile.ts"
import type { Model, ModelMessage, ModelResponse } from "../model/model.ts"
import { EffortGovernor } from "../composition/governor.ts"

const ADDRESS = Address.parse("sha256:" + "0".repeat(64))

const recorder = (name: string, taken: string[]): Model => ({
  respond: (): Promise<ModelResponse> => {
    taken.push(name)
    return Promise.resolve({ status: "completed", output: [{ type: "text", text: name }] })
  },
})

const context = (messages: readonly ModelMessage[]): Context => ({
  system: { address: ADDRESS, text: "system" },
  messages,
  tools: [],
  addresses: new Map(),
  size: 0,
  page: 16_000,
})

const assistant = (): ModelMessage => ({ address: ADDRESS, role: "assistant", content: [{ type: "text", text: "thinking" }] })
const result = (failed: boolean): ModelMessage => ({
  address: ADDRESS,
  role: "tool",
  content: [{ type: "tool_result", callId: "1", content: "answer", ...(failed ? { error: true } : {}) }],
})

test("the governor spends full effort on the opening pass", async () => {
  const taken: string[] = []
  const governor = new EffortGovernor({ calm: recorder("calm", taken), sharp: recorder("sharp", taken) })
  await governor.respond(context([{ address: ADDRESS, role: "user", content: [{ type: "text", text: "task" }] }]))
  assert.deepEqual(taken, ["sharp"])
})

test("the governor rides the calm wire through a clean continuation", async () => {
  const taken: string[] = []
  const governor = new EffortGovernor({ calm: recorder("calm", taken), sharp: recorder("sharp", taken) })
  await governor.respond(context([assistant(), result(false)]))
  assert.deepEqual(taken, ["calm"])
})

test("the governor escalates when the newest results carry a failure", async () => {
  const taken: string[] = []
  const governor = new EffortGovernor({ calm: recorder("calm", taken), sharp: recorder("sharp", taken) })
  await governor.respond(context([assistant(), result(true)]))
  assert.deepEqual(taken, ["sharp"])
})

test("an already-answered failure does not keep the governor escalated", async () => {
  const taken: string[] = []
  const governor = new EffortGovernor({ calm: recorder("calm", taken), sharp: recorder("sharp", taken) })
  await governor.respond(context([assistant(), result(true), assistant(), result(false)]))
  assert.deepEqual(taken, ["calm"])
})
