import assert from "node:assert/strict"
import test from "node:test"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { edgeSet } from "../memory/block.ts"
import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { contextDescriptorData } from "../processor/context-descriptor.ts"
import { appendValue } from "../processor/invocation.ts"
import { Processor } from "../processor/processor.ts"
import { readEvent } from "../processor/record.ts"

const descriptor = (memory: Memory, name: string, tools: readonly Address[] = []) => {
  const system = memory.append(Buffer.from(name), [])
  const edges = edgeSet([system, ...tools])
  return memory.append(contextDescriptorData({ name, description: name, parameters: { type: "object" } }, edges.findIndex(edge => edge.equals(system))), edges)
}

test("a computation waiting for input stays waiting through the machine's own results: the compactor's summary wakes no call, the next words do", () => {
  const memory = volatileMemory()
  const compact = descriptor(memory, "compact")
  const root = descriptor(memory, "root", [compact])
  const processor = new Processor(memory, { resultBytes: 16_000 })
  const origin = processor.origin(root, appendValue(memory, {}))
  // The machine starts the compactor on a ready line; the line goes on beside it.
  const invoked = processor.invoke(origin, compact, appendValue(memory, {}))
  assert.equal(processor.state(invoked).status, "ready")
  // A routine's invocation forks a frame and selects it: the request is the output the selection follows.
  const selection = readEvent(memory, invoked)
  const request = selection.kind === "selection" ? selection.predecessor : invoked
  // The line answers and waits for the next words.
  const waiting = processor.step(processor.state(invoked), { items: [{ kind: "text", text: "Yes, I hear you" }], finishReason: "yield" })
  assert.equal(processor.state(waiting).status, "waiting")
  assert.equal(processor.state(waiting).awaitingInput, true)
  // The compactor's summary returns: the machine's own result, no reason to step (desktop 2026-09-17: a call apologized for nothing).
  const settled = processor.result(waiting, request, 0, appendValue(memory, { summary: "the first exchange" }))
  assert.equal(processor.state(settled).awaitingInput, true, "the machine's own result wakes no waiting computation")
  assert.equal(processor.state(settled).status, "waiting")
  // The person's words do.
  const woken = processor.input(settled, [{ kind: "text", text: "Hello" }], {})
  assert.equal(processor.state(woken).status, "ready")
  // The model's own call returning is the model's reason to step, as before.
  const asked = processor.step(processor.state(woken), { items: [{ kind: "call", tool: "compact", arguments: {} }], finishReason: "tool" })
  const forked = readEvent(memory, asked)
  const answered = processor.result(asked, forked.kind === "selection" ? forked.predecessor : asked, 0, appendValue(memory, { ok: true }))
  assert.equal(processor.state(answered).status, "ready")
})
