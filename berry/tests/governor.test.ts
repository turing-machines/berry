import assert from "node:assert/strict"
import { test } from "node:test"
import { Address } from "../memory/address.ts"
import type { Completion } from "../memory/block.ts"
import type { Context, Message } from "../processor/compile.ts"
import type { Model } from "../model/model.ts"
import { EffortGovernor } from "../composition/governor.ts"

const ADDRESS = Address.parse("sha256:" + "0".repeat(64))

const recorder = (name: string, taken: string[]): Model => ({
  complete: (): Promise<Completion> => {
    taken.push(name)
    return Promise.resolve({ stop: "halt", content: [{ kind: "text", text: name }] })
  },
})

const context = (messages: readonly Message[]): Context => ({
  system: { address: ADDRESS, text: "system" },
  messages,
  tools: [],
  addresses: new Map(),
  size: 0,
  page: 16_000,
})

const assistant = (): Message => ({ address: ADDRESS, role: "assistant", blocks: [{ type: "text", text: "thinking" }] })
const result = (failed: boolean): Message => ({
  address: ADDRESS,
  role: "tool",
  blocks: [{ type: "tool_result", tool_use_id: "1", content: "answer", ...(failed ? { is_error: true } : {}) }],
})

test("the governor spends full effort on the opening pass", async () => {
  const taken: string[] = []
  const governor = new EffortGovernor({ calm: recorder("calm", taken), sharp: recorder("sharp", taken) })
  await governor.complete(context([{ address: ADDRESS, role: "user", blocks: [{ type: "text", text: "task" }] }]))
  assert.deepEqual(taken, ["sharp"])
})

test("the governor rides the calm wire through a clean continuation", async () => {
  const taken: string[] = []
  const governor = new EffortGovernor({ calm: recorder("calm", taken), sharp: recorder("sharp", taken) })
  await governor.complete(context([assistant(), result(false)]))
  assert.deepEqual(taken, ["calm"])
})

test("the governor escalates when the newest results carry a failure", async () => {
  const taken: string[] = []
  const governor = new EffortGovernor({ calm: recorder("calm", taken), sharp: recorder("sharp", taken) })
  await governor.complete(context([assistant(), result(true)]))
  assert.deepEqual(taken, ["sharp"])
})

test("an already-answered failure does not keep the governor escalated", async () => {
  const taken: string[] = []
  const governor = new EffortGovernor({ calm: recorder("calm", taken), sharp: recorder("sharp", taken) })
  await governor.complete(context([assistant(), result(true), assistant(), result(false)]))
  assert.deepEqual(taken, ["calm"])
})
