import { test } from "node:test"
import assert from "node:assert/strict"
import type { JsonValue } from "../../core/json.ts"
import { Block, MESSAGE_TYPE } from "../../core/block.ts"
import type { BlockId } from "../../core/codec.ts"
import { bindingKeyFrom, headNameFrom, refNameFrom } from "../../core/names.ts"
import { decodeMessage } from "../../core/message.ts"
import { foldBindingView } from "../../core/binding-view.ts"
import { foldWindow } from "../../core/window.ts"
import type { Llm, LlmConfig, LlmEvent } from "../../ports/llm.ts"
import { MemoryBlobs } from "../../adapters/storage/memory-blobs.ts"
import { MemoryRecords } from "../../adapters/storage/memory-records.ts"
import { Head } from "../../machine/head.ts"
import { Step } from "../../machine/step.ts"
import { SystoolTable } from "../../machine/systool-table.ts"
import { SYSTOOL_HANDLERS } from "../../machine/systools.ts"

const provenance = { kind: "machine", data: null }
const msg = (payload: JsonValue, parents: readonly BlockId[] = []): Block =>
  Block.create({ type: MESSAGE_TYPE, payload, provenance, parents })

const config: LlmConfig = { model: { provider: "fake", model: "fake-1" } }

class FakeLlm implements Llm {
  private readonly passes: LlmEvent[][]
  onGenerate: (() => Promise<void>) | undefined

  constructor(passes: LlmEvent[][]) {
    this.passes = passes
  }

  generate(): AsyncIterable<LlmEvent> {
    const events = this.passes.shift() ?? []
    const hook = this.onGenerate
    return (async function* () {
      if (hook !== undefined) await hook()
      yield* events
    })()
  }
}

const text = (t: string): LlmEvent => ({ kind: "text", delta: t })
const call = (index: number, tool: string, input: JsonValue): LlmEvent => ({
  kind: "call",
  index,
  tool,
  inputDelta: JSON.stringify(input),
})
const end: LlmEvent = { kind: "end", carry: null }

const main = headNameFrom("main")

const rig = async (...passes: LlmEvent[][]) => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const root = msg({ role: "user", parts: [{ kind: "text", text: "identity" }] })
  await records.commit({ blocks: [root], applyRefs: [], headChanges: [Head.create(main, root.id)] })
  const scripted: LlmEvent[][] = passes
  const llm = new FakeLlm(scripted)
  const step = new Step({ records, blobs, llm, config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS })
  const state = async (head = main) => {
    const s = await records.getHead(await records.snapshot(), head)
    assert.ok(s !== undefined)
    return s
  }
  const enqueueUser = async (t: string) => {
    const block = msg({ role: "user", parts: [{ kind: "text", text: t }] })
    await records.commit({ blocks: [block], applyRefs: [], headChanges: [new Head(await state()).enqueue([block.id])] })
    return block
  }
  const trajectory = async (head = main) => {
    const at = await records.snapshot()
    const s = await records.getHead(at, head)
    assert.ok(s !== undefined)
    const chain: Block[] = []
    let cursor: BlockId | undefined = s.tip
    while (cursor !== undefined) {
      const block = at.block(cursor)
      assert.ok(block !== undefined)
      chain.unshift(block)
      cursor = block.parents[0]
    }
    return chain
  }
  return { records, blobs, root, step, llm, scripted, state, enqueueUser, trajectory }
}

test("§16.1/§7.3 a full pass: the landing wraps the input, the assistant settles, the prefix dequeues", async () => {
  const { step, state, enqueueUser, trajectory } = await rig([text("Hello there."), end])
  const input = await enqueueUser("hi")
  const outcome = await step.run(main)
  assert.equal(outcome.kind, "settled")
  const after = await state()
  assert.deepEqual(after.inputQueue, [])
  const chain = await trajectory()
  const landing = decodeMessage(chain[1]!.payload)
  assert.ok(landing.role === "user" && landing.parts[0]?.kind === "block" && landing.parts[0].block === input.id)
  const assistant = decodeMessage(chain[2]!.payload)
  assert.ok(assistant.role === "assistant" && assistant.parts[0]?.kind === "text" && assistant.parts[0].text === "Hello there.")
})

test("§10.12/§16.3 an empty pass commits nothing and leaves the input queued", async () => {
  const { step, state, enqueueUser } = await rig([end])
  const input = await enqueueUser("hi")
  const before = await state()
  const outcome = await step.run(main)
  assert.equal(outcome.kind, "empty")
  const after = await state()
  assert.equal(after.tip, before.tip)
  assert.deepEqual(after.inputQueue, [input.id])
})

test("§8.4/§5.5 sys_ref end-to-end: the omitted at names this pass's words, and the ref applies with its result", async () => {
  const { records, step, enqueueUser, trajectory } = await rig([
    text("the answer"),
    call(0, "sys_ref", { name: "code/answer" }),
    end,
  ])
  await enqueueUser("name your answer")
  const outcome = await step.run(main)
  assert.equal(outcome.kind, "settled")
  const chain = await trajectory()
  const assistant = chain.find((b) => {
    const m = decodeMessage(b.payload)
    return m.role === "assistant"
  })
  assert.ok(assistant !== undefined)
  const ref = await records.getRef(await records.snapshot(), refNameFrom("code/answer"))
  assert.equal(ref?.block, assistant.id)
})

test("§14.6 an inadmissible call commits with its exact fault and settles with the same fault, inert", async () => {
  const { step, enqueueUser, trajectory } = await rig([call(0, "sys_read", {}), end])
  await enqueueUser("read something")
  const outcome = await step.run(main)
  assert.equal(outcome.kind, "settled")
  const chain = await trajectory()
  const callBlock = decodeMessage(chain[chain.length - 2]!.payload)
  assert.ok(callBlock.role === "tool_call" && callBlock.targets === null && callBlock.fault.code === "address_missing")
  const result = decodeMessage(chain[chain.length - 1]!.payload)
  assert.ok(result.role === "tool_result" && result.status === "fault" && result.fault.code === "address_missing")
})

test("§14.6 an unlawful tool name settles inert with the observed name in the record — the record is the truth", async () => {
  const { step, enqueueUser, trajectory } = await rig([call(0, "Sys_Read", { at: { block: "x" } }), end])
  await enqueueUser("read it")
  const outcome = await step.run(main)
  assert.equal(outcome.kind, "settled")
  const chain = await trajectory()
  const callBlock = decodeMessage(chain[chain.length - 2]!.payload)
  assert.ok(callBlock.role === "tool_call" && callBlock.targets === null)
  assert.equal(callBlock.tool, "Sys_Read")
  assert.equal(callBlock.fault.code, "tool_name_invalid")
  const result = decodeMessage(chain[chain.length - 1]!.payload)
  assert.ok(result.role === "tool_result" && result.status === "fault" && result.fault.code === "tool_name_invalid")
})

test("§7.5 sys_send commits the source result and the target enqueue atomically", async () => {
  const { records, step, state, enqueueUser } = await rig([text("for peer"), call(0, "sys_send", { to: "peer" }), end])
  const peerRoot = msg({ role: "user", parts: [] })
  await records.commit({ blocks: [peerRoot], applyRefs: [], headChanges: [Head.create(headNameFrom("peer"), peerRoot.id)] })
  await enqueueUser("send it")
  const outcome = await step.run(main)
  assert.equal(outcome.kind, "settled")
  const peer = await state(headNameFrom("peer"))
  assert.equal(peer.inputQueue.length, 1)
  const at = await records.snapshot()
  const delivered = at.block(peer.inputQueue[0]!)
  assert.ok(delivered !== undefined)
  const message = decodeMessage(delivered.payload)
  assert.ok(message.role === "assistant")
})

test("§6.7 a self-close commits its own success there", async () => {
  const { step, state, enqueueUser, trajectory } = await rig([call(0, "sys_close", { head: "main" }), end])
  await enqueueUser("finish")
  const outcome = await step.run(main)
  assert.equal(outcome.kind, "settled")
  const after = await state()
  assert.equal(after.status, "closed")
  const chain = await trajectory()
  const last = decodeMessage(chain[chain.length - 1]!.payload)
  assert.ok(last.role === "tool_result" && last.status === "ok" && last.extension["closed"] === "main")
})

test("§13.3 sys_run branches a Head whose window is empty and whose entry stands bound", async () => {
  const { records, root, step, scripted, enqueueUser } = await rig()
  scripted.push([call(0, "sys_run", { at: { block: root.id }, name: "workers/w1", input: { block: root.id } }), end])
  await enqueueUser("spawn a worker")
  const outcome = await step.run(main)
  assert.equal(outcome.kind, "settled")
  const at = await records.snapshot()
  const worker = at.head(headNameFrom("workers/w1"))
  assert.ok(worker !== undefined && worker.status === "open")
  assert.equal(worker.inputQueue.length, 1)
  const reader = (id: BlockId) => at.block(id)
  const bindings = foldBindingView(reader, worker.tip)
  assert.ok(bindings.get(bindingKeyFrom("prefix/entry")) !== undefined)
  assert.ok(bindings.get(bindingKeyFrom("prefix/head")) !== undefined)
  const boundary = bindings.get(bindingKeyFrom("window/after"))
  assert.ok(boundary?.at !== undefined && "block" in boundary.at)
  const window = foldWindow(reader, worker.tip, { block: boundary.at.block, establishedBy: boundary.result }, undefined)
  assert.deepEqual(window, []) // the creation site never enters Window
})

test("§16.2 the fence: an interrupt during generation makes the settlement stop silently", async () => {
  const { records, step, llm, state, enqueueUser } = await rig([text("too late"), end])
  const input = await enqueueUser("hi")
  llm.onGenerate = async () => {
    await records.commit({ blocks: [], applyRefs: [], headChanges: [new Head(await state()).interrupt()] })
  }
  const outcome = await step.run(main)
  assert.equal(outcome.kind, "fence-lost")
  const after = await state()
  assert.deepEqual(after.inputQueue, [input.id]) // nothing consumed
})
