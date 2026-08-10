import { test } from "node:test"
import { setTimeout as sleepMs } from "node:timers/promises"
import assert from "node:assert/strict"
import type { JsonValue } from "../../core/json.ts"
import { isJsonObject } from "../../core/json.ts"
import { Block, MESSAGE_TYPE } from "../../core/block.ts"
import type { BlockId } from "../../core/codec.ts"
import { bindingKeyFrom, headNameFrom, mintedHeadName, toolNameFrom } from "../../core/names.ts"
import { decodeMessage } from "../../core/message.ts"
import { isFault } from "../../core/fault.ts"
import { foldBindingView } from "../../core/binding-view.ts"
import { runUserTool } from "../../machine/user-tools.ts"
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
    { key: "tools/echo", value: descriptor, address: { block: implementation.id } },
    { address: implementation.id },
    { key: "tools/echo", value: descriptor, address: { block: implementation.id } },
  )
  bind(
    { key: "prefix/task", address: { block: task.id } },
    { address: task.id },
    { key: "prefix/task", address: { block: task.id } },
  )
  bind({ key: "memory/mark", value: "kept" }, {}, { key: "memory/mark", value: "kept" })
  const state = (await records.snapshot()).head(main)
  assert.ok(state !== undefined)
  await records.commit({ blocks: setup, applyRefs: [], headChanges: [new Head(state).advance(tip, 0)] })

  const step = new Step({ records, blobs, model: new FakeModel(passes), config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS })
  const enqueueUser = async (t: string) => {
    const block = msg({ role: "user", parts: [{ kind: "text", text: t }] })
    const s = (await records.snapshot()).head(main)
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
    const s = at.head(main)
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
  assert.ok(entry?.address !== undefined && "block" in entry.address && entry.address.block === implementation.id)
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

test("§7.10 an aborted caller signal stops the callee driver before any pass, and the callee still closes", async () => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const root = msg({ role: "user", parts: [{ kind: "text", text: "identity" }] })
  const implementation = msg(prompt)
  const callBlock = msg(
    { role: "tool_call", tool: "echo", input: { word: "hi" }, targets: { implementation: implementation.id } },
    [root.id, implementation.id],
  )
  await records.commit({ blocks: [root, implementation, callBlock], applyRefs: [], headChanges: [Head.create(main, callBlock.id)] })
  const controller = new AbortController()
  controller.abort()
  let stepped = 0
  const outcome = await runUserTool({
    records,
    runStep: async () => {
      stepped += 1
      return { kind: "empty", fault: { code: "unreachable" } }
    },
    ownHead: main,
    call: callBlock,
    tool: toolNameFrom("echo"),
    implementation: implementation.id,
    input: { word: "hi" },
    callerBindings: () => new Map(),
    signal: controller.signal,
  })
  assert.equal(stepped, 0) // no pass runs past the abort — no provider spend
  assert.ok(!outcome.ok && outcome.fault.code === "call_interrupted")
  assert.ok(outcome.close !== undefined && outcome.close.status === "closed") // §14.12
})

class SeeingModel implements Model {
  readonly contexts: unknown[] = []
  private readonly passes: ModelEvent[][]

  constructor(passes: ModelEvent[][]) {
    this.passes = passes
  }

  generate(_config: ModelConfig, context: unknown): AsyncIterable<ModelEvent> {
    this.contexts.push(context)
    const events = this.passes.shift() ?? []
    return (async function* () {
      yield* events
    })()
  }
}

test("§14.4 a computer-routed declaration never projects without the capability — the notice teaches instead of a dead tool", async () => {
  const program = { role: "user", parts: [{ kind: "text", text: "#!/bin/sh\necho hi" }] }
  const { records } = await rig(program)
  const blobs = new MemoryBlobs()
  const model = new SeeingModel([[text("noted"), end]])
  const step = new Step({ records, blobs, model, config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS })
  const s = (await records.snapshot()).head(main)
  assert.ok(s !== undefined)
  const input = msg({ role: "user", parts: [{ kind: "text", text: "go" }] })
  await records.commit({ blocks: [input], applyRefs: [], headChanges: [new Head(s).enqueue([input.id])] })
  assert.equal((await step.run(main)).kind, "settled")
  const context = model.contexts[0] as { tools: readonly { name: string }[]; system: readonly unknown[] }
  assert.ok(!context.tools.some((t) => t.name === "echo")) // the ungranted route is omitted (§14.4)
  const system = JSON.stringify(context.system)
  assert.ok(system.includes("tool_route_ungranted")) // the notice names the omission and its mend
})

test("§14.8 consecutive user tools fan out: the callees run concurrently, results settle in emission order", async () => {
  const { records, step: unused, ...rest } = await rig(prompt)
  void unused
  void rest
  class FanModel implements Model {
    private first = true
    started = 0
    overlapped = false
    private release: (() => void) | undefined

    generate(): AsyncIterable<ModelEvent> {
      if (this.first) {
        this.first = false
        return (async function* () {
          yield call(0, "echo", { word: "a" })
          yield call(1, "echo", { word: "b" })
          yield end
        })()
      }
      const self = this
      return (async function* () {
        self.started += 1
        if (self.started >= 2) {
          self.overlapped = true
          self.release?.()
        } else {
          await Promise.race([
            new Promise<void>((resolve) => {
              self.release = resolve
            }),
            sleepMs(2000), // a regression fails in bounded time instead of hanging
          ])
        }
        yield text("done")
        yield end
      })()
    }
  }
  const model = new FanModel()
  const blobs = new MemoryBlobs()
  const step = new Step({ records, blobs, model, config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS })
  const s = (await records.snapshot()).head(main)
  assert.ok(s !== undefined)
  const input = msg({ role: "user", parts: [{ kind: "text", text: "use echo twice" }] })
  await records.commit({ blocks: [input], applyRefs: [], headChanges: [new Head(s).enqueue([input.id])] })
  const outcome = await step.run(main)
  assert.equal(outcome.kind, "settled")
  assert.equal(model.overlapped, true) // the second callee began while the first still waited
  // results land in original call order, never completion order (§14.8)
  const at = await records.snapshot()
  const after = at.head(main)
  assert.ok(after !== undefined)
  const calls: string[] = []
  const results: string[] = []
  let cursor: BlockId | undefined = after.tip
  while (cursor !== undefined) {
    const block = at.block(cursor)
    assert.ok(block !== undefined)
    const message = decodeMessage(block.payload)
    if (message.role === "tool_call") calls.unshift(block.id)
    if (message.role === "tool_result") {
      results.unshift(message.call)
      assert.equal(message.status, "ok")
    }
    cursor = block.parents[0]
  }
  assert.deepEqual(results, calls)
})

test("§13.2 a broken fence in the implementation faults the call — never guessed into the Model route", async () => {
  const broken = { role: "user", parts: [{ kind: "text", text: "prose\n```\n#!/bin/sh\necho hi" }] } // opened, never closed
  const { step, enqueueUser, calleeHead, lastResult } = await rig(broken, [call(0, "echo", { word: "hi" }), end])
  await enqueueUser("use echo")
  const outcome = await step.run(main)
  assert.equal(outcome.kind, "settled")
  const { message } = await lastResult()
  assert.ok(message.role === "tool_result" && message.status === "fault")
  assert.equal(message.fault.code, "program_fence_unterminated")
  assert.equal(await calleeHead(), undefined) // no callee branched — the route was never guessed
})

/** A model port whose scripted pass can be a wire blip instead of events. */
class BlippingModel implements Model {
  private readonly passes: (ModelEvent[] | "wire-error")[]

  constructor(passes: (ModelEvent[] | "wire-error")[]) {
    this.passes = passes
  }

  generate(): AsyncIterable<ModelEvent> {
    const pass = this.passes.shift() ?? []
    return (async function* () {
      if (pass === "wire-error") throw new Error("connection reset")
      yield* pass
    })()
  }
}

test("§10.13 one wire blip never fails a callee: the driver retries the pass on the wire class", async () => {
  const { records, enqueueUser, lastResult } = await rig(prompt)
  const model = new BlippingModel([
    [call(0, "echo", { word: "hi" }), end], // the caller's pass
    "wire-error", // the callee's first pass dies on the wire
    [text("echo: hi"), end], // the retry succeeds
  ])
  const step = new Step({
    records,
    blobs: new MemoryBlobs(),
    model,
    config,
    table: SystoolTable.build(new Set()),
    handlers: SYSTOOL_HANDLERS,
  })
  await enqueueUser("use echo")
  const outcome = await step.run(main)
  assert.equal(outcome.kind, "settled")
  const { message } = await lastResult()
  assert.ok(message.role === "tool_result" && message.status === "ok") // the blip cost a retry, never the callee's work
})

test("§14.11 a prefix bound by an earlier barrier of the same output clears for the callee too", async () => {
  const { records, step, enqueueUser, calleeHead } = await rig(
    prompt,
    [call(0, "sys_bind", { key: "prefix/x", value: "standing line" }), call(1, "echo", { word: "hi" }), end],
    [text("echo: hi"), end],
  )
  await enqueueUser("bind then call")
  assert.equal((await step.run(main)).kind, "settled")
  const callee = await calleeHead()
  assert.ok(callee !== undefined)
  const at = await records.snapshot()
  const bindings = foldBindingView((id) => at.block(id), callee.tip)
  assert.equal(bindings.get(bindingKeyFrom("prefix/x")), undefined) // §14.11: the implementation is the complete standing prompt
  // the clears derive from the LIVE view at dispatch: the branch setup
  // carries an explicit null-clear for the key the same output just bound
  let cleared = false
  let cursor: BlockId | undefined = callee.tip
  while (cursor !== undefined) {
    const block = at.block(cursor)
    assert.ok(block !== undefined)
    const message = decodeMessage(block.payload)
    if (
      message.role === "tool_call" &&
      (message.tool as string) === "sys_bind" &&
      isJsonObject(message.input) &&
      message.input["key"] === "prefix/x" &&
      message.input["value"] === null
    ) {
      cleared = true
    }
    cursor = block.parents[0]
  }
  assert.equal(cleared, true)
})

test("§6.6 a CLOSED callee faults head_closed through the user-tools door — never head_unknown", async () => {
  // the drift: the callee-close door once reported a closed head as
  // unknown, sending the reader to hunt a name that stood in plain sight
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const root = msg({ role: "user", parts: [{ kind: "text", text: "identity" }] })
  const implementation = msg(prompt)
  const callBlock = msg(
    { role: "tool_call", tool: "echo", input: { word: "hi" }, targets: { implementation: implementation.id } },
    [root.id, implementation.id],
  )
  await records.commit({ blocks: [root, implementation, callBlock], applyRefs: [], headChanges: [Head.create(main, callBlock.id)] })
  const controller = new AbortController()
  const calleeName = mintedHeadName("call", callBlock.id)
  const outcome = runUserTool({
    records,
    // the callee's only pass completes with a bare assistant tip, but a
    // competitor closed the callee head between the pass and the close
    runStep: async () => {
      const at = await records.snapshot()
      const s = at.head(calleeName)
      assert.ok(s !== undefined)
      const answer = msg({ role: "assistant", parts: [{ kind: "text", text: "done" }] }, [s.tip])
      await records.commit({ blocks: [answer], applyRefs: [], headChanges: [new Head(s).advance(answer.id, 1, [], true)] })
      return { kind: "settled", tip: answer.id, calls: 0, continuation: false }
    },
    ownHead: main,
    call: callBlock,
    tool: toolNameFrom("echo"),
    implementation: implementation.id,
    input: { word: "hi" },
    callerBindings: () => new Map(),
    signal: controller.signal,
  })
  await assert.rejects(outcome, (e: unknown) => isFault(e) && e.fault.code === "head_closed")
})
