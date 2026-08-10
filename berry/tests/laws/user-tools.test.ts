import { test } from "node:test"
import assert from "node:assert/strict"
import type { JsonValue } from "../../core/json.ts"
import { isJsonObject } from "../../core/json.ts"
import { Block, MESSAGE_TYPE } from "../../core/block.ts"
import type { BlockId } from "../../core/codec.ts"
import { bindingKeyFrom, headNameFrom } from "../../core/names.ts"
import { decodeMessage } from "../../core/message.ts"
import { foldBindingView } from "../../core/binding-view.ts"
import type { Model, ModelConfig, ModelEvent } from "../../ports/model.ts"
import { MemoryBlobs } from "../../adapters/storage/memory-blobs.ts"
import { MemoryRecords } from "../../adapters/storage/memory-records.ts"
import { Head } from "../../machine/head.ts"
import { Step } from "../../machine/step.ts"
import { SystoolTable } from "../../machine/systool-table.ts"
import { SYSTOOL_HANDLERS, machineBindPair } from "../../machine/systools.ts"

const provenance = { kind: "machine", data: null }
const msg = (payload: JsonValue, parents: readonly BlockId[] = []): Block =>
  Block.create({ type: MESSAGE_TYPE, payload, provenance, parents })

const config: ModelConfig = { model: { provider: "fake", model: "fake-1" } }
const main = headNameFrom("main")

class FakeModel implements Model {
  private readonly passes: ModelEvent[][]

  constructor(passes: ModelEvent[][]) {
    this.passes = passes
  }

  generate(): AsyncIterable<ModelEvent> {
    const events = this.passes.shift() ?? []
    return (async function* () {
      yield* events
    })()
  }
}

const text = (t: string): ModelEvent => ({ kind: "text", delta: t })
const call = (index: number, tool: string, input: JsonValue): ModelEvent => ({
  kind: "call",
  index,
  tool,
  inputDelta: JSON.stringify(input),
})
const end: ModelEvent = { kind: "end", carry: null }

/** Boot a machine whose main head declares tools/echo at `implementation`
 * and carries prefix/task plus memory/mark for the isolation witness. */
const rig = async (implementationPayload: JsonValue, ...passes: ModelEvent[][]) => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const root = msg({ role: "user", parts: [{ kind: "text", text: "identity" }] })
  const implementation = msg(implementationPayload)
  const task = msg({ role: "system", parts: [{ kind: "text", text: "the caller's standing task" }] })
  await records.commit({ blocks: [root, implementation, task], applyRefs: [], headChanges: [Head.create(main, root.id)] })

  const descriptor = { description: "echo the given word", input: { type: "object" } }
  let tip: BlockId = root.id
  const setup: Block[] = []
  const bind = (input: JsonValue, targets: Readonly<{ [f: string]: BlockId }>, binding: JsonValue) => {
    const pair = machineBindPair(tip, "test-setup", input, targets, binding)
    setup.push(pair.call, pair.result)
    tip = pair.tip
  }
  bind(
    { key: "tools/echo", value: descriptor, at: { block: implementation.id } },
    { at: implementation.id },
    { key: "tools/echo", value: descriptor, at: { block: implementation.id } },
  )
  bind(
    { key: "prefix/task", at: { block: task.id } },
    { at: task.id },
    { key: "prefix/task", at: { block: task.id } },
  )
  bind({ key: "memory/mark", value: "kept" }, {}, { key: "memory/mark", value: "kept" })
  const state = await records.getHead(await records.snapshot(), main)
  assert.ok(state !== undefined)
  await records.commit({ blocks: setup, applyRefs: [], headChanges: [new Head(state).advance(tip, 0)] })

  const step = new Step({ records, blobs, model: new FakeModel(passes), config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS })
  const enqueueUser = async (t: string) => {
    const block = msg({ role: "user", parts: [{ kind: "text", text: t }] })
    const s = await records.getHead(await records.snapshot(), main)
    assert.ok(s !== undefined)
    await records.commit({ blocks: [block], applyRefs: [], headChanges: [new Head(s).enqueue([block.id])] })
  }
  const calleeHead = async () => {
    const at = await records.snapshot()
    for (const head of at.headsInNameOrder()) {
      if (head.name.startsWith("call/")) return head
    }
    return undefined
  }
  const lastResult = async () => {
    const at = await records.snapshot()
    const s = await records.getHead(at, main)
    assert.ok(s !== undefined)
    const block = at.block(s.tip)
    assert.ok(block !== undefined)
    return { block, message: decodeMessage(block.payload) }
  }
  return { records, implementation, step, enqueueUser, calleeHead, lastResult }
}

const prompt = { role: "system", parts: [{ kind: "text", text: "You echo the given word back." }] }

test("§14.11 the callee completes on its first call-free assistant pass, and the result merges its tip", async () => {
  const { step, enqueueUser, calleeHead, lastResult } = await rig(
    prompt,
    [call(0, "echo", { word: "hi" }), end],
    [text("echo: hi"), end],
  )
  await enqueueUser("use echo")
  const outcome = await step.run(main)
  assert.equal(outcome.kind, "settled")
  const { block, message } = await lastResult()
  assert.ok(message.role === "tool_result" && message.status === "ok")
  const parts = message.extension["parts"]
  assert.ok(Array.isArray(parts) && isJsonObject(parts[0]) && typeof parts[0]["block"] === "string")
  const pinned = parts[0]["block"] as string
  assert.equal(block.parents[1], pinned) // the callee tip as second parent — the only merge in the machine
  const callee = await calleeHead()
  assert.ok(callee !== undefined)
  assert.equal(callee.status, "closed") // §14.12: closed atomically with the caller's terminal result
  assert.equal(callee.tip, pinned)
})

test("§14.11 callee isolation: prefix/* and the invoked tool clear; non-Prefix state remains", async () => {
  const { records, implementation, step, enqueueUser, calleeHead } = await rig(
    prompt,
    [call(0, "echo", { word: "hi" }), end],
    [text("echo: hi"), end],
  )
  await enqueueUser("use echo")
  await step.run(main)
  const callee = await calleeHead()
  assert.ok(callee !== undefined)
  const at = await records.snapshot()
  const bindings = foldBindingView((id) => at.block(id), callee.tip)
  const entry = bindings.get(bindingKeyFrom("prefix/entry"))
  assert.ok(entry?.at !== undefined && "block" in entry.at && entry.at.block === implementation.id)
  assert.equal(bindings.get(bindingKeyFrom("prefix/task")), undefined) // inherited prefix cleared
  assert.equal(bindings.get(bindingKeyFrom("tools/echo")), undefined) // the invoked tool cleared
  assert.equal(bindings.get(bindingKeyFrom("memory/mark"))?.value, "kept") // non-Prefix state remains
})

test("§14.11 the input lands as one user message with one JSON part", async () => {
  const { records, step, enqueueUser, calleeHead } = await rig(
    prompt,
    [call(0, "echo", { word: "hi" }), end],
    [text("echo: hi"), end],
  )
  await enqueueUser("use echo")
  await step.run(main)
  const callee = await calleeHead()
  assert.ok(callee !== undefined)
  const at = await records.snapshot()
  let landedInput: JsonValue | undefined
  let cursor: BlockId | undefined = callee.tip
  while (cursor !== undefined) {
    const block = at.block(cursor)
    assert.ok(block !== undefined)
    const message = decodeMessage(block.payload)
    if (message.role === "user" && message.parts[0]?.kind === "block") {
      const wrapped = at.block(message.parts[0].block)
      assert.ok(wrapped !== undefined)
      const inner = decodeMessage(wrapped.payload)
      if (inner.role === "user" && inner.parts.length === 1 && inner.parts[0]?.kind === "json") {
        landedInput = inner.parts[0].value
      }
    }
    cursor = block.parents[0]
  }
  assert.deepEqual(landedInput, { word: "hi" })
})

test("§14.11 a callee may call systools across passes before completing", async () => {
  const { step, enqueueUser, lastResult } = await rig(
    prompt,
    [call(0, "echo", { word: "hi" }), end],
    [call(0, "sys_bind", { key: "memory/note", value: 1 }), end],
    [text("noted and echoed"), end],
  )
  await enqueueUser("use echo")
  const outcome = await step.run(main)
  assert.equal(outcome.kind, "settled")
  const { message } = await lastResult()
  assert.ok(message.role === "tool_result" && message.status === "ok")
})

test("§10.12 a quiescent callee is a fault, and the callee still closes", async () => {
  const { step, enqueueUser, calleeHead, lastResult } = await rig(prompt, [call(0, "echo", { word: "hi" }), end], [end])
  await enqueueUser("use echo")
  const outcome = await step.run(main)
  assert.equal(outcome.kind, "settled")
  const { message } = await lastResult()
  assert.ok(message.role === "tool_result" && message.status === "fault" && message.fault.code === "callee_quiescent")
  const callee = await calleeHead()
  assert.ok(callee !== undefined && callee.status === "closed")
})

test("§14.4 a program implementation takes the Computer route, ungranted here — the call is inert", async () => {
  const program = { role: "user", parts: [{ kind: "text", text: "#!/bin/sh\necho hi" }] }
  const { records, step, enqueueUser, lastResult } = await rig(program, [call(0, "echo", { word: "hi" }), end])
  await enqueueUser("use echo")
  const outcome = await step.run(main)
  assert.equal(outcome.kind, "settled")
  const { block, message } = await lastResult()
  assert.ok(message.role === "tool_result" && message.status === "fault" && message.fault.code === "tool_route_ungranted")
  // §14.6: an inadmissible call commits with targets: null and stays inert
  // forever — the refusal is admission's, not a settled dispatch fault.
  const first = block.parents[0]
  assert.ok(first !== undefined)
  const at = await records.snapshot()
  const callBlock = at.block(first)
  assert.ok(callBlock !== undefined)
  const callMessage = decodeMessage(callBlock.payload)
  assert.ok(callMessage.role === "tool_call" && callMessage.targets === null)
})
