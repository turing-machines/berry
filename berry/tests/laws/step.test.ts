import { test } from "node:test"
import assert from "node:assert/strict"
import { setTimeout as sleepMs } from "node:timers/promises"
import type { JsonValue } from "../../core/json.ts"
import { isJsonObject } from "../../core/json.ts"
import { Block, BLOB_TYPE, MESSAGE_TYPE } from "../../core/block.ts"
import type { BlockId } from "../../core/codec.ts"
import { bindingKeyFrom, headNameFrom, refNameFrom, toolNameFrom } from "../../core/names.ts"
import { decodeMessage } from "../../core/message.ts"
import { isFault } from "../../core/fault.ts"
import { foldBindingView } from "../../core/binding-view.ts"
import type { SystoolContract } from "../../core/contracts.ts"
import { foldWindow } from "../../core/window.ts"
import type { Model, ModelConfig, ModelContext, ModelEvent } from "../../ports/model.ts"
import type { RecordStore } from "../../ports/record-store.ts"
import { MemoryBlobs } from "../../adapters/storage/memory-blobs.ts"
import { MemoryRecords } from "../../adapters/storage/memory-records.ts"
import { Head } from "../../machine/head.ts"
import { Step } from "../../machine/step.ts"
import { SystoolTable } from "../../machine/systool-table.ts"
import { SYSTOOL_HANDLERS } from "../../machine/systools.ts"
import { Carries } from "../../machine/carries.ts"
import { buildRedactor } from "../../composition/redactor.ts"

const provenance = { kind: "machine", data: null }
const msg = (payload: JsonValue, parents: readonly BlockId[] = []): Block =>
  Block.create({ type: MESSAGE_TYPE, payload, provenance, parents })

const config: ModelConfig = { model: { provider: "fake", model: "fake-1" } }

class FakeModel implements Model {
  private readonly passes: ModelEvent[][]
  onGenerate: (() => Promise<void>) | undefined

  constructor(passes: ModelEvent[][]) {
    this.passes = passes
  }

  generate(): AsyncIterable<ModelEvent> {
    const events = this.passes.shift() ?? []
    const hook = this.onGenerate
    return (async function* () {
      if (hook !== undefined) await hook()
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

const main = headNameFrom("main")

const rig = async (...passes: ModelEvent[][]) => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const root = msg({ role: "user", parts: [{ kind: "text", text: "identity" }] })
  await records.commit({ blocks: [root], applyRefs: [], headChanges: [Head.create(main, root.id)] })
  const scripted: ModelEvent[][] = passes
  const model = new FakeModel(scripted)
  const step = new Step({ records, blobs, model, config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS })
  const state = async (head = main) => {
    const s = (await records.snapshot()).head(head)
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
    const s = at.head(head)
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
  return { records, blobs, root, step, model, scripted, state, enqueueUser, trajectory }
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
  const ref = (await records.snapshot()).ref(refNameFrom("code/answer"))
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
  const { step, enqueueUser, trajectory } = await rig([call(0, "Sys_Read", { address: { block: "x" } }), end])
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
  scripted.push([call(0, "sys_run", { address: { block: root.id }, name: "workers/w1", input: { block: root.id } }), end])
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
  assert.ok(boundary?.address !== undefined && "block" in boundary.address)
  const window = foldWindow(reader, worker.tip, { block: boundary.address.block, establishedBy: boundary.result }, undefined)
  assert.deepEqual(window, []) // the creation site never enters Window
})

test("§14.4 a user-tool call missing a declared-required field settles inert with the field's own declaration", async () => {
  const descriptor = {
    description: "look things up",
    input: { type: "object", properties: { q: { type: "string", description: "the query" } }, required: ["q"] },
  }
  const { root, step, scripted, enqueueUser, trajectory } = await rig()
  // the first pass declares the tool through the real fold; the second
  // calls it with the required field forgotten
  scripted.push(
    [call(0, "sys_bind", { key: "tools/lookup", value: descriptor, address: { block: root.id } }), end],
    [call(0, "lookup", { n: 3 }), end],
  )
  await enqueueUser("bind it")
  assert.equal((await step.run(main)).kind, "settled")
  await enqueueUser("go")
  assert.equal((await step.run(main)).kind, "settled")
  const chain = await trajectory()
  const callBlock = chain.find((b) => {
    const p = b.payload as { role?: string; tool?: string }
    return p.role === "tool_call" && p.tool === "lookup"
  })
  assert.ok(callBlock !== undefined)
  const payload = callBlock.payload as { fault?: { code: string; detail: { received: string[]; missing: { [k: string]: string } } } }
  assert.equal(payload.fault?.code, "tool_input_invalid") // answered from the descriptor, no engine ran
  assert.deepEqual(payload.fault?.detail.received, ["n"]) // the machine states what arrived
  assert.equal(payload.fault?.detail.missing["q"], "string — the query") // and the forgotten field's declaration
})

test("§11.16 the composed context passes the redactor: a block a value leaked into projects its mark", async () => {
  const key = "8d0c60222647abfe1d1d5b3ce7c84cc5e6ee8a30" // the live tape's exact leak
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  // the poison stands on the trajectory already — healing must be a reading
  const root = msg({ role: "user", parts: [{ kind: "text", text: `env said: SERPER_API_KEY=${key}` }] })
  await records.commit({ blocks: [root], applyRefs: [], headChanges: [Head.create(main, root.id)] })
  const contexts: string[] = []
  const model: Model = {
    generate: (_config, context) => {
      contexts.push(JSON.stringify(context))
      return (async function* () {
        yield text("noted")
        yield end
      })()
    },
  }
  const step = new Step({
    records,
    blobs,
    model,
    config,
    table: SystoolTable.build(new Set()),
    handlers: SYSTOOL_HANDLERS,
    redact: buildRedactor({ SERPER_API_KEY: key }),
  })
  const state = (await records.snapshot()).head(main)
  assert.ok(state !== undefined)
  const input = msg({ role: "user", parts: [{ kind: "text", text: "check" }] })
  await records.commit({ blocks: [input], applyRefs: [], headChanges: [new Head(state).enqueue([input.id])] })
  const outcome = await step.run(main)
  assert.equal(outcome.kind, "settled")
  const sent = contexts[0]
  assert.ok(sent !== undefined)
  assert.ok(!sent.includes(key)) // the value never leaves for a provider again
  assert.ok(sent.includes("[SERPER_API_KEY: 40 chars redacted]")) // evidence, not absence
})

test("§16.2 the fence: an interrupt during generation makes the settlement stop silently", async () => {
  const { records, step, model, state, enqueueUser } = await rig([text("too late"), end])
  const input = await enqueueUser("hi")
  model.onGenerate = async () => {
    await records.commit({ blocks: [], applyRefs: [], headChanges: [new Head(await state()).interrupt()] })
  }
  const outcome = await step.run(main)
  assert.equal(outcome.kind, "fence-lost")
  const after = await state()
  assert.deepEqual(after.inputQueue, [input.id]) // nothing consumed
})

class SeeingModel implements Model {
  readonly contexts: ModelContext[] = []
  private readonly passes: ModelEvent[][]

  constructor(passes: ModelEvent[][]) {
    this.passes = passes
  }

  generate(_config: ModelConfig, context: ModelContext): AsyncIterable<ModelEvent> {
    this.contexts.push(context)
    const events = this.passes.shift() ?? []
    return (async function* () {
      yield* events
    })()
  }
}

test("§10.15 the carry returns while the window still ends with the exchange that minted it, and only then", async () => {
  const { records, blobs, enqueueUser } = await rig()
  const model = new SeeingModel([
    [call(0, "sys_bind", { key: "memory/x", value: 1 }), { kind: "end", carry: { reasoning: "the plan" } } as ModelEvent],
    [text("done"), end],
    [text("later"), end],
  ])
  const step = new Step({
    records,
    blobs,
    model,
    config,
    table: SystoolTable.build(new Set()),
    handlers: SYSTOOL_HANDLERS,
    carries: new Carries(),
  })
  await enqueueUser("go")
  assert.equal((await step.run(main)).kind, "settled")
  assert.equal((await step.run(main)).kind, "settled") // the continuation
  assert.deepEqual(model.contexts[1]?.carry, { reasoning: "the plan" }) // §10.15: keyed to the minted calls, returned on recomposition
  await enqueueUser("more")
  assert.equal((await step.run(main)).kind, "settled")
  assert.equal(model.contexts[2]?.carry, null) // the assistant settled; the window no longer ends with that exchange
})

test("§10.3 the blob target of the sys_read being continued materializes; history returns to the descriptor", async () => {
  const { records, blobs, enqueueUser } = await rig()
  const bytes = new TextEncoder().encode("the file's own text")
  const blob = await blobs.put(bytes)
  const descriptor = Block.create({
    type: BLOB_TYPE,
    payload: { blob, mediaType: "text/plain", size: bytes.byteLength },
    provenance: { kind: "machine", data: null },
    parents: [],
  })
  await records.commit({ blocks: [descriptor], applyRefs: [], headChanges: [] })
  const model = new SeeingModel([
    [call(0, "sys_read", { address: { block: descriptor.id } }), end],
    [text("read it"), end],
    [text("later"), end],
  ])
  const step = new Step({ records, blobs, model, config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS })
  await enqueueUser("read the file")
  assert.equal((await step.run(main)).kind, "settled")
  assert.equal((await step.run(main)).kind, "settled") // the continuation sees the bytes
  assert.ok(JSON.stringify(model.contexts[1]?.window).includes("the file's own text"))
  await enqueueUser("next")
  assert.equal((await step.run(main)).kind, "settled")
  const historic = JSON.stringify(model.contexts[2]?.window)
  assert.ok(!historic.includes("the file's own text")) // descriptor form again (§10.3)
  assert.ok(historic.includes("text/plain")) // the compact nature still names it
})

test("§17.3 a granted contract without its handler refuses composition — never a projected tool that dispatches ungranted", async () => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const { sys_read: _dropped, ...partial } = SYSTOOL_HANDLERS
  assert.throws(
    () => new Step({ records, blobs, model: new FakeModel([]), config, table: SystoolTable.build(new Set()), handlers: partial }),
    (e: unknown) => isFault(e) && e.fault.code === "systool_handler_missing",
  )
})

/** A hung SDK read: yields once, then a pending promise that rejects
 * only on the request's own abort — the exact shape of a wedged
 * provider stream. */
class HangingModel implements Model {
  generate(_config: ModelConfig, _context: ModelContext, signal: AbortSignal): AsyncIterable<ModelEvent> {
    return (async function* () {
      yield { kind: "text", delta: "alive" } as ModelEvent
      await new Promise<never>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(new Error("request aborted")), { once: true })
      })
    })()
  }
}

test("§10.11 a fired wall escapes a wedged provider stream promptly — the model call's own abort unblocks cleanup", async () => {
  const { records, blobs, enqueueUser } = await rig()
  const step = new Step({
    records,
    blobs,
    model: new HangingModel(),
    config,
    table: SystoolTable.build(new Set()),
    handlers: SYSTOOL_HANDLERS,
    walls: { silenceMs: 40, progressMs: 10_000 },
  })
  await enqueueUser("hi")
  const outcome = await Promise.race([
    step.run(main).then(
      (settled) => settled as unknown,
      (error) => error as unknown,
    ),
    sleepMs(2_000).then(() => "wedged"),
  ])
  assert.notEqual(outcome, "wedged") // the fault surfaced instead of hanging behind the dead read
  assert.ok(isFault(outcome) && outcome.fault.code === "model_timeout")
})

test("§10.11 an outer interrupt during the same hang reports interruption, never a stall", async () => {
  const { records, blobs, enqueueUser } = await rig()
  const step = new Step({
    records,
    blobs,
    model: new HangingModel(),
    config,
    table: SystoolTable.build(new Set()),
    handlers: SYSTOOL_HANDLERS,
    walls: { silenceMs: 10_000, progressMs: 10_000 },
  })
  await enqueueUser("hi")
  const controller = new AbortController()
  const running = step.run(main, controller.signal).then(
    (settled) => settled as unknown,
    (error) => error as unknown,
  )
  await sleepMs(30)
  controller.abort()
  const outcome = await Promise.race([running, sleepMs(2_000).then(() => "wedged")])
  assert.notEqual(outcome, "wedged")
  // §10.11: an outer abort is never reported as a stall — the caller
  // reads its own signal, and no wall fault rode the abort out
  assert.ok(!(isFault(outcome) && (outcome.fault.code === "model_timeout" || outcome.fault.code === "model_no_progress")))
})

test("§10.15 the carry keys to the newest batch: two consecutive call-only passes each return their own carry", async () => {
  const { records, blobs, enqueueUser } = await rig()
  const model = new SeeingModel([
    [call(0, "sys_bind", { key: "memory/a", value: 1 }), { kind: "end", carry: { reasoning: "first plan" } } as ModelEvent],
    [call(0, "sys_bind", { key: "memory/b", value: 2 }), { kind: "end", carry: { reasoning: "second plan" } } as ModelEvent],
    [text("done"), end],
  ])
  const step = new Step({
    records,
    blobs,
    model,
    config,
    table: SystoolTable.build(new Set()),
    handlers: SYSTOOL_HANDLERS,
    carries: new Carries(),
  })
  await enqueueUser("go")
  assert.equal((await step.run(main)).kind, "settled")
  assert.equal((await step.run(main)).kind, "settled") // continues the first batch
  assert.equal((await step.run(main)).kind, "settled") // continues the second
  assert.deepEqual(model.contexts[1]?.carry, { reasoning: "first plan" })
  // the trailing walk stops where a result answers the previous batch —
  // the older pass's carry never returns for the newer pass
  assert.deepEqual(model.contexts[2]?.carry, { reasoning: "second plan" })
})

test("§14.7/§8.2 a failed barrier terminalizes its dependents without execution", async () => {
  const blobs = new MemoryBlobs()
  const inner = new MemoryRecords(blobs)
  let raced = false
  const records: RecordStore = {
    snapshot: () => inner.snapshot(),
    commit: async (change) => {
      // a competing instance wins the name between admission and settlement
      if (!raced && change.headChanges.some((c) => (c.name as string) === "workers/w" && c.expect === null)) {
        raced = true
        const s = (await inner.snapshot()).head(main)
        assert.ok(s !== undefined)
        await inner.commit({ blocks: [], applyRefs: [], headChanges: [Head.create(headNameFrom("workers/w"), s.tip)] })
      }
      return inner.commit(change)
    },
  }
  const root = msg({ role: "user", parts: [{ kind: "text", text: "identity" }] })
  await records.commit({ blocks: [root], applyRefs: [], headChanges: [Head.create(main, root.id)] })
  const model = new FakeModel([
    [call(0, "sys_run", { name: "workers/w", address: root.id }), call(1, "sys_send", { to: "workers/w", address: root.id }), end],
  ])
  const step = new Step({ records, blobs, model, config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS })
  const input = msg({ role: "user", parts: [{ kind: "text", text: "spawn and send" }] })
  const before = (await records.snapshot()).head(main)
  assert.ok(before !== undefined)
  await records.commit({ blocks: [input], applyRefs: [], headChanges: [new Head(before).enqueue([input.id])] })
  assert.equal((await step.run(main)).kind, "settled")
  assert.equal(raced, true)

  const at = await inner.snapshot()
  const tip = at.head(main)
  assert.ok(tip !== undefined)
  const chain: Block[] = []
  let cursor: BlockId | undefined = tip.tip
  while (cursor !== undefined) {
    const block = at.block(cursor)
    assert.ok(block !== undefined)
    chain.unshift(block)
    cursor = block.parents[0]
  }
  const runCall = chain.find((b) => {
    const m = decodeMessage(b.payload)
    return m.role === "tool_call" && (m.tool as string) === "sys_run"
  })
  assert.ok(runCall !== undefined)
  const results = chain.flatMap((b) => {
    const m = decodeMessage(b.payload)
    return m.role === "tool_result" ? [m] : []
  })
  // §14.15: the refused settlement settled as the barrier's own fault
  const runResult = results.find((r) => r.call === runCall.id)
  assert.ok(runResult !== undefined && runResult.status === "fault")
  assert.equal(runResult.status === "fault" ? runResult.fault.code : "", "head_name_reused")
  // §14.7: the dependent settled barrier_failed naming the barrier — its handler never ran
  const sendResult = results.find((r) => r.call !== runCall.id)
  assert.ok(sendResult !== undefined && sendResult.status === "fault")
  assert.ok(sendResult.status === "fault")
  assert.equal(sendResult.fault.code, "barrier_failed")
  assert.ok(isJsonObject(sendResult.fault.detail))
  assert.equal(sendResult.fault.detail["barrier"], runCall.id)
  assert.equal(sendResult.fault.detail["code"], "head_name_reused")
  const worker = at.head(headNameFrom("workers/w"))
  assert.ok(worker !== undefined)
  assert.deepEqual(worker.inputQueue, []) // no enqueue: the sys_send handler never executed
})

test("§10.3 a text attachment materializes for the pass answering it — a text-only model reads the file", async () => {
  const { records, blobs } = await rig()
  const bytes = new TextEncoder().encode("the attached file's own text")
  const blob = await blobs.put(bytes)
  const descriptor = Block.create({
    type: BLOB_TYPE,
    payload: { blob, mediaType: "text/plain", size: bytes.byteLength },
    provenance: { kind: "adapter", data: { via: "http", name: "notes.txt" } },
    parents: [],
  })
  const message = msg(
    { role: "user", parts: [{ kind: "text", text: "summarize the file" }, { kind: "block", block: descriptor.id }] },
    [descriptor.id],
  )
  await records.commit({ blocks: [descriptor, message], applyRefs: [], headChanges: [] })
  const model = new SeeingModel([[text("read it"), end]]) // no modalities declared: a text-only model
  const step = new Step({ records, blobs, model, config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS })
  const s = (await records.snapshot()).head(main)
  assert.ok(s !== undefined)
  await records.commit({ blocks: [], applyRefs: [], headChanges: [new Head(s).enqueue([message.id])] })
  assert.equal((await step.run(main)).kind, "settled")
  const composed = JSON.stringify(model.contexts[0])
  assert.ok(composed.includes("the attached file's own text")) // §10.3: UTF-8 blob content is text, modalities notwithstanding
  assert.ok(composed.includes("notes.txt")) // beside the compact reference, never replacing it
})

test("§17.3 a granted contract without its admitter refuses composition — never a tool whose every call settles tool_unknown", () => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const phantom: SystoolContract = { name: toolNameFrom("sys_phantom"), description: "", input: {}, pins: [], success: "ok", requires: null }
  const table = {
    contracts: () => [...SystoolTable.build(new Set()).contracts(), phantom],
  } as unknown as SystoolTable
  const handlers = { ...SYSTOOL_HANDLERS, sys_phantom: SYSTOOL_HANDLERS["sys_read"]! }
  assert.throws(
    () => new Step({ records, blobs, model: new FakeModel([]), config, table, handlers }),
    (e: unknown) => isFault(e) && e.fault.code === "systool_admitter_missing",
  )
})
