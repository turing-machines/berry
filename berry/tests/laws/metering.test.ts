import { test } from "node:test"
import assert from "node:assert/strict"
import type { JsonValue } from "../../core/json.ts"
import { isJsonObject } from "../../core/json.ts"
import { Block, MESSAGE_TYPE } from "../../core/block.ts"
import type { BlockId } from "../../core/codec.ts"
import { headNameFrom } from "../../core/names.ts"
import { isFault } from "../../core/fault.ts"
import { decodeMessage } from "../../core/message.ts"
import type { Model, ModelConfig, ModelEvent } from "../../ports/model.ts"
import { MemoryBlobs } from "../../adapters/storage/memory-blobs.ts"
import { MemoryRecords } from "../../adapters/storage/memory-records.ts"
import { renderResult } from "../../mmi/result-render.ts"
import { Head } from "../../machine/head.ts"
import { Step } from "../../machine/step.ts"
import { SystoolTable } from "../../machine/systool-table.ts"
import { SYSTOOL_HANDLERS } from "../../machine/systools.ts"

const config: ModelConfig = { model: { provider: "fake", model: "fake-1" } }
const main = headNameFrom("main")
const provenance = { kind: "machine", data: null }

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

const call = (index: number, tool: string, input: JsonValue): ModelEvent => ({
  kind: "call",
  index,
  tool,
  inputDelta: JSON.stringify(input),
})
const end: ModelEvent = { kind: "end", carry: null }

const rig = async (passes: ModelEvent[][], passCallLimit?: number) => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const root = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "user", parts: [{ kind: "text", text: "identity" }] },
    provenance,
    parents: [],
  })
  const input = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "user", parts: [{ kind: "text", text: "go" }] },
    provenance,
    parents: [],
  })
  await records.commit({ blocks: [root, input], applyRefs: [], headChanges: [Head.create(main, root.id, [input.id])] })
  const step = new Step({
    records,
    blobs,
    model: new FakeModel(passes),
    config,
    table: SystoolTable.build(new Set()),
    handlers: SYSTOOL_HANDLERS,
    ...(passCallLimit === undefined ? {} : { passCallLimit }),
  })
  const trajectory = async () => {
    const at = await records.snapshot()
    const state = await records.getHead(at, main)
    assert.ok(state !== undefined)
    const blocks: Block[] = []
    let cursor: BlockId | undefined = state.tip
    while (cursor !== undefined) {
      const block = at.block(cursor)
      if (block === undefined) break
      blocks.unshift(block)
      cursor = block.parents[0]
    }
    return blocks
  }
  return { records, step, trajectory }
}

test("§17.5 identical consecutive calls collapse into the first carrying the count, stored on the record", async () => {
  const { step, trajectory } = await rig([
    [call(0, "sys_read", { address: { block: `sha256:${"9".repeat(64)}` } }), call(1, "sys_read", { address: { block: `sha256:${"9".repeat(64)}` } }), end],
  ])
  await step.run(main)
  const calls = (await trajectory()).map((b) => decodeMessage(b.payload)).filter((m) => m.role === "tool_call")
  assert.equal(calls.length, 1) // collapsed, not two
  assert.equal(calls[0]?.role === "tool_call" ? calls[0].repeated : 0, 2)
})

test("§17.5 the ack states the collapse — the count derives from the call at projection", () => {
  const target = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "assistant", parts: [{ kind: "text", text: "x" }] },
    provenance,
    parents: [],
  })
  const invoking = Block.create({
    type: MESSAGE_TYPE,
    payload: { role: "tool_call", tool: "sys_read", input: {}, targets: { address: target.id }, repeated: 3 },
    provenance,
    parents: [target.id],
  })
  const result = decodeMessage({ role: "tool_result", call: invoking.id, status: "ok", parts: [] })
  assert.ok(result.role === "tool_result")
  const table = new Map([[target.id, target], [invoking.id, invoking]])
  const rendered = renderResult((id) => table.get(id), result)
  assert.ok(isJsonObject(rendered))
  assert.equal(rendered["repeated"], 3)
})

test("§17.5 the codec keeps the count lawful: absent, or an integer of at least two", () => {
  const base = { role: "tool_call", tool: "sys_read", input: {}, targets: {} }
  assert.equal(decodeMessage({ ...base, repeated: 2 } as JsonValue).role, "tool_call")
  for (const bad of [1, 0, -2, 2.5, "2"]) {
    assert.throws(
      () => decodeMessage({ ...base, repeated: bad } as JsonValue),
      (e: unknown) => isFault(e) && e.fault.code === "tool_call_invalid",
    )
  }
})

test("§17.5 overflow lands as one inert record naming what it dropped, and its fault teaches", async () => {
  const { step, trajectory } = await rig(
    [
      [
        call(0, "sys_bind", { key: "memory/a", value: 1 }),
        call(1, "sys_bind", { key: "memory/b", value: 2 }),
        call(2, "sys_bind", { key: "memory/c", value: 3 }),
        end,
      ],
    ],
    1,
  )
  await step.run(main)
  const messages = (await trajectory()).map((b) => decodeMessage(b.payload))
  const calls = messages.filter((m) => m.role === "tool_call")
  assert.equal(calls.length, 2) // the bounded call and the one overflow record
  const overflow = calls[1]
  assert.ok(overflow !== undefined && overflow.role === "tool_call" && overflow.targets === null)
  assert.equal(overflow.fault.code, "pass_output_overflow")
  assert.ok(isJsonObject(overflow.fault.detail) && overflow.fault.detail["dropped"] === 2) // named, never invisible
  const results = messages.filter((m) => m.role === "tool_result")
  assert.equal(results.length, 2)
  assert.ok(results[0]?.role === "tool_result" && results[0].status === "ok") // the bounded call still ran
  assert.ok(results[1]?.role === "tool_result" && results[1].status === "fault") // the overflow settles with its teaching fault
})
