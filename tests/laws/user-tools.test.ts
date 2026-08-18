import { test } from "node:test"
import { setTimeout as sleepMs } from "node:timers/promises"
import assert from "node:assert/strict"
import type { JsonValue } from "../../core/json.ts"
import { isJsonObject } from "../../core/json.ts"
import { BLOB_TYPE, Block, MESSAGE_TYPE } from "../../core/block.ts"
import type { BlockId } from "../../core/codec.ts"
import { mapKeyFrom, headNameFrom, mintedHeadName, toolNameFrom } from "../../core/names.ts"
import { decodeMessage } from "../../core/message.ts"
import { isFault } from "../../core/fault.ts"
import { foldMap } from "../../core/store.ts"
import { runUserTool } from "../../machine/user-tools.ts"
import { closureDelivery } from "../../machine/unfinished.ts"
import type { Model, ModelConfig, ModelEvent } from "../../ports/model.ts"
import { MemoryBlobs } from "../../adapters/storage/memory-blobs.ts"
import { MemoryRecords } from "../../adapters/storage/memory-records.ts"
import { Head } from "../../machine/head.ts"
import { Step } from "../../machine/step.ts"
import { SystoolTable } from "../../machine/systool-table.ts"
import { SYSTOOL_HANDLERS, machineStorePair } from "../../machine/systools.ts"

const provenance = { kind: "machine", data: null }
const msg = (payload: JsonValue, parents: readonly BlockId[] = []): Block =>
  Block.create({ type: MESSAGE_TYPE, payload, provenance, parents })

const config: ModelConfig = { model: { provider: "fake", model: "fake-1" } }
/** §9.2/§14.11: the callee's prompt — its `context` declaration's pins. */
const bandPinsOf = (read: (id: BlockId) => Block | undefined, store: ReturnType<typeof foldMap>): readonly BlockId[] => {
  const declared = store.get(mapKeyFrom("system"))
  if (declared === undefined) return []
  const block = read(declared.block)
  if (block === undefined) return []
  const message = decodeMessage(block.payload)
  if (message.role === "tool_call" || message.role === "tool_result") return []
  return message.parts.flatMap((part) => (part.kind === "block" ? [part.block] : []))
}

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
  tokens: 0,
})
const end: ModelEvent = { kind: "end", carry: null, usage: null }

/** Boot a machine whose main head declares tools/echo at `implementation`
 * and carries notes/task plus memory/mark for the isolation witness. */
const rig = async (implementationPayload: JsonValue, ...passes: ModelEvent[][]) => {
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const root = msg({ role: "user", parts: [{ kind: "text", text: "identity" }] })
  const implementation = msg(implementationPayload)
  const task = msg({ role: "system", parts: [{ kind: "text", text: "the caller's standing task" }] })
  const descriptor = { description: "echo the given word", input: { type: "object" }, body: implementation.id as string }
  const descriptorBlock = msg({ role: "assistant", parts: [{ kind: "json", value: descriptor }] })
  const mark = msg({ role: "assistant", parts: [{ kind: "text", text: "kept" }] })
  await records.commit({ blocks: [root, implementation, task, descriptorBlock, mark], headChanges: [Head.create(main, root.id)] })

  let tip: BlockId = root.id
  const setup: Block[] = []
  const put = (input: JsonValue, targets: Readonly<{ [f: string]: BlockId }>, record: JsonValue) => {
    const pair = machineStorePair(tip, "test-setup", input, targets, record)
    setup.push(pair.call, pair.result)
    tip = pair.tip
  }
  put(
    { key: "tools/echo", value: descriptor },
    { block: descriptorBlock.id },
    { key: "tools/echo", block: descriptorBlock.id },
  )
  put(
    { key: "notes/task", value: task.id },
    { block: task.id },
    { key: "notes/task", block: task.id },
  )
  put({ key: "memory/mark", value: "kept" }, { block: mark.id }, { key: "memory/mark", block: mark.id })
  const state = (await records.snapshot()).head(main)
  assert.ok(state !== undefined)
  await records.commit({ blocks: setup, headChanges: [new Head(state).advance(tip, 0)] })

  const step = new Step({ records, blobs, model: new FakeModel(passes), config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS })
  const enqueueUser = async (t: string) => {
    const block = msg({ role: "user", parts: [{ kind: "text", text: t }] })
    const s = (await records.snapshot()).head(main)
    assert.ok(s !== undefined)
    await records.commit({ blocks: [block], headChanges: [new Head(s).enqueue([block.id])] })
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

test("§14.11 callee isolation: THE BIRTH IS A MAP — the callee stands on its implementation ALONE; nothing of the caller crosses the base", async () => {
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
  const store = foldMap((id) => at.block(id), callee.tip)
  const pins = bandPinsOf((id) => at.block(id), store)
  assert.ok(pins[0] === implementation.id, "the implementation IS the callee's prompt")
  assert.equal(store.get(mapKeyFrom("notes/task")), undefined, "the caller's free entries never cross — the fold stops at the birth base")
  assert.equal(store.get(mapKeyFrom("tools/echo")), undefined, "the invoked tool does not exist for the callee — no mirror clear needed: there is nothing to clear")
  assert.equal(store.get(mapKeyFrom("memory/mark")), undefined, "no caller state at all — a callee that needs data receives it in its input")
})

test("§14.11 the callee setup states the completion law at the point of use — the note names no caller, so the closure delivers nothing", async () => {
  // the live record: a callee holding every inherited tool answered its
  // research assignment with a prose plan, and the machine lawfully
  // returned the plan as the whole answer — the law that governed its
  // termination was invisible to the very head it governed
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
  const store = foldMap((id) => at.block(id), callee.tip)
  const entry = store.get(mapKeyFrom("head"))
  assert.ok(entry !== undefined, "the callee law stands where the model looks")
  const note = at.block(entry.block)
  assert.ok(note !== undefined)
  const decoded = decodeMessage(note.payload)
  assert.ok(decoded.role === "system" && decoded.parts[0]?.kind === "json" && isJsonObject(decoded.parts[0].value))
  const value = decoded.parts[0].value
  assert.ok(String(value["ending"]).includes("COMPLETE answer"))
  assert.equal(value["caller"], undefined) // §6.7: the link half stays empty by construction
  assert.equal(closureDelivery((id) => at.block(id), (n) => at.head(n), callee.name, callee.tip, store), undefined)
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
    [call(0, "sys_store", { key: "memory/note", value: 1 }), end],
    [text("noted and echoed"), end],
  )
  await enqueueUser("use echo")
  const outcome = await step.run(main)
  assert.equal(outcome.kind, "settled")
  const { message } = await lastResult()
  assert.ok(message.role === "tool_result" && message.status === "ok")
})

test("§10.12 an empty callee is a fault, and the callee still closes", async () => {
  const { step, enqueueUser, calleeHead, lastResult } = await rig(prompt, [call(0, "echo", { word: "hi" }), end], [end])
  await enqueueUser("use echo")
  const outcome = await step.run(main)
  assert.equal(outcome.kind, "settled")
  const { message } = await lastResult()
  assert.ok(message.role === "tool_result" && message.status === "fault" && message.fault.code === "callee_empty")
  const callee = await calleeHead()
  assert.ok(callee !== undefined && callee.status === "closed")
})

test("§14.4 a program implementation takes the Computer route, ungranted here — admission pins, dispatch refuses", async () => {
  const program = { role: "user", parts: [{ kind: "text", text: "#!/bin/sh\necho hi" }] }
  const { records, implementation, step, enqueueUser, lastResult } = await rig(program, [call(0, "echo", { word: "hi" }), end])
  await enqueueUser("use echo")
  const outcome = await step.run(main)
  assert.equal(outcome.kind, "settled")
  const { block, message } = await lastResult()
  assert.ok(message.role === "tool_result" && message.status === "fault" && message.fault.code === "tool_route_ungranted")
  // §14.4/§13.1: admission never routes — a blob's route is its bytes'
  // and bytes live beyond that sync boundary — so the call commits with
  // its pin and DISPATCH rechecks authority with the one reader.
  const first = block.parents[0]
  assert.ok(first !== undefined)
  const at = await records.snapshot()
  const callBlock = at.block(first)
  assert.ok(callBlock !== undefined)
  const callMessage = decodeMessage(callBlock.payload)
  assert.ok(callMessage.role === "tool_call" && callMessage.targets !== null)
  assert.equal(callMessage.targets?.["implementation"], implementation.id)
})

test("§10.6 the running head stamps its reports: a callee's words never ride the caller's channel, and its end clears it", async () => {
  // the live glass painted the callee's report as the caller's
  // streaming bubble, watched it vanish at settlement and read the
  // caller's own answer as a second print
  const { step, enqueueUser } = await rig(
    prompt,
    [call(0, "echo", { word: "hi" }), end],
    [text("the callee's own words"), end],
  )
  await enqueueUser("use echo")
  const reports: { head: string; kind: string; detail: string }[] = []
  const outcome = await step.run(main, undefined, (head, seen) => {
    reports.push({
      head: head as string,
      kind: seen.kind === "event" ? seen.event.kind : "phase",
      detail: seen.kind === "event" ? (seen.event.kind === "text" ? seen.event.delta : "") : seen.phase,
    })
  })
  assert.equal(outcome.kind, "settled")
  const calleeText = reports.filter((r) => r.kind === "text" && r.detail === "the callee's own words")
  assert.ok(calleeText.length > 0)
  assert.ok(calleeText.every((r) => r.head.startsWith("call/")), "the callee's words are stamped with the callee's name, never the caller's")
  assert.ok(!reports.some((r) => r.head === (main as string) && r.detail === "the callee's own words"))
  const last = [...reports].reverse().find((r) => r.head.startsWith("call/"))
  assert.ok(last !== undefined && last.kind === "phase" && last.detail === "idle", "the driven callee's channel states its end")
})

test("§13.1 a blob-bodied prompt tool runs the Model callee — the bytes decide, the container never does", async () => {
  // the live class: a file-authored prompt (write_file made it a blob)
  // wired as a tool body died program_not_executable on the old
  // container route; under the bytes law it is content and runs
  const blobs = new MemoryBlobs()
  const records = new MemoryRecords(blobs)
  const promptText = "You are a research agent. Answer with a short report."
  const bytes = new TextEncoder().encode(promptText)
  const blob = await blobs.put(bytes)
  const blobDescriptor = Block.create({
    type: BLOB_TYPE,
    payload: { blob, mediaType: "text/plain", size: bytes.byteLength },
    provenance,
    parents: [],
  })
  const toolValue = { description: "deep research", input: { type: "object" }, body: blobDescriptor.id as string }
  const descriptorBlock = msg({ role: "assistant", parts: [{ kind: "json", value: toolValue }] }, [blobDescriptor.id])
  const root = msg({ role: "user", parts: [{ kind: "text", text: "identity" }] })
  await records.commit({ blocks: [root, blobDescriptor, descriptorBlock], headChanges: [Head.create(main, root.id)] })
  const pair = machineStorePair(
    root.id,
    "test-setup",
    { key: "tools/researcher", value: toolValue },
    { block: descriptorBlock.id },
    { key: "tools/researcher", block: descriptorBlock.id },
  )
  const state = (await records.snapshot()).head(main)
  assert.ok(state !== undefined)
  await records.commit({ blocks: [pair.call, pair.result], headChanges: [new Head(state).advance(pair.tip, 0)] })
  const step = new Step({
    records,
    blobs,
    model: new FakeModel([
      [call(0, "researcher", { topic: "agents" }), end],
      [text("the research report"), end],
    ]),
    config,
    table: SystoolTable.build(new Set()),
    handlers: SYSTOOL_HANDLERS,
  })
  const input = msg({ role: "user", parts: [{ kind: "text", text: "research agents" }] })
  const before = (await records.snapshot()).head(main)
  assert.ok(before !== undefined)
  await records.commit({ blocks: [input], headChanges: [new Head(before).enqueue([input.id])] })
  assert.equal((await step.run(main)).kind, "settled")
  const at = await records.snapshot()
  const tip = at.head(main)
  assert.ok(tip !== undefined)
  const result = decodeMessage(at.block(tip.tip)!.payload)
  assert.ok(result.role === "tool_result" && result.status === "ok", "the prompt ran as a callee instead of faulting program_not_executable")
  const parts = result.extension["parts"]
  assert.ok(Array.isArray(parts) && isJsonObject(parts[0]) && typeof parts[0]["block"] === "string")
  const calleeTip = decodeMessage(at.block(parts[0]["block"] as BlockId)!.payload)
  assert.ok(calleeTip.role === "assistant" && calleeTip.parts[0]?.kind === "text" && calleeTip.parts[0].text === "the research report")
  // the callee stood on the blob as its entry — the §9 prompt road
  const callee = at.headsInNameOrder().find((h) => h.name.startsWith("call/"))
  assert.ok(callee !== undefined)
  const calleeStore = foldMap((id) => at.block(id), callee.tip)
  assert.equal(bandPinsOf((id) => at.block(id), calleeStore)[0], blobDescriptor.id)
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
  await records.commit({ blocks: [root, implementation, callBlock], headChanges: [Head.create(main, callBlock.id)] })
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
    callerMap: () => new Map(),
    read: () => undefined,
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
  await records.commit({ blocks: [input], headChanges: [new Head(s).enqueue([input.id])] })
  assert.equal((await step.run(main)).kind, "settled")
  const context = model.contexts[0] as { tools: readonly { name: string }[]; system: readonly unknown[] }
  assert.ok(!context.tools.some((t) => t.name === "echo")) // the ungranted route is omitted (§14.4)
  const system = JSON.stringify(context.system)
  assert.ok(system.includes("tool_route_ungranted")) // the notice names the omission and its hint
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
  await records.commit({ blocks: [input], headChanges: [new Head(s).enqueue([input.id])] })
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

test("§14.8 a serial: true declaration is a barrier of one — consecutive calls to that tool never overlap", async () => {
  const { records, implementation } = await rig(prompt)
  // Supersede tools/echo with a serial declaration through the ordinary
  // store gesture — the same road a live model would take.
  const serialDescriptor: JsonValue = { description: "echo, order-observed", input: { type: "object" }, serial: true, body: implementation.id as string }
  const descriptorBlock = msg({ role: "assistant", parts: [{ kind: "json", value: serialDescriptor }] })
  const s0 = (await records.snapshot()).head(main)
  assert.ok(s0 !== undefined)
  const pair = machineStorePair(s0.tip, "test-serial", { key: "tools/echo", value: serialDescriptor }, { block: descriptorBlock.id }, { key: "tools/echo", block: descriptorBlock.id })
  await records.commit({ blocks: [descriptorBlock, pair.call, pair.result], headChanges: [new Head(s0).advance(pair.tip, 0)] })

  // The same race the fan-out witness PROVES for a parallel tool — a
  // serial declaration must make it unrepresentable: the second callee's
  // pass may begin only after the first one released.
  class SerialModel implements Model {
    private first = true
    started = 0
    overlapped = false
    private firstDone = false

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
        if (self.started === 1) {
          await sleepMs(150) // a window any concurrent second callee would enter
          self.firstDone = true
        } else if (!self.firstDone) {
          self.overlapped = true
        }
        yield text("done")
        yield end
      })()
    }
  }
  const model = new SerialModel()
  const blobs = new MemoryBlobs()
  const step = new Step({ records, blobs, model, config, table: SystoolTable.build(new Set()), handlers: SYSTOOL_HANDLERS })
  const s = (await records.snapshot()).head(main)
  assert.ok(s !== undefined)
  const input = msg({ role: "user", parts: [{ kind: "text", text: "use echo twice, in order" }] })
  await records.commit({ blocks: [input], headChanges: [new Head(s).enqueue([input.id])] })
  const outcome = await step.run(main)
  assert.equal(outcome.kind, "settled")
  assert.equal(model.started, 2) // both calls ran
  assert.equal(model.overlapped, false) // strictly one at a time, in emission order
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

test("§14.11 the callee stands on its implementation alone — a same-output barrier store stays the caller's, and the prompt is a birth statement", async () => {
  const { records, step, enqueueUser, calleeHead } = await rig(
    prompt,
    [call(0, "sys_store", { key: "notes/x", value: "standing line" }), call(1, "echo", { word: "hi" }), end],
    [text("echo: hi"), end],
  )
  await enqueueUser("store then call")
  assert.equal((await step.run(main)).kind, "settled")
  const callee = await calleeHead()
  assert.ok(callee !== undefined)
  const at = await records.snapshot()
  const store = foldMap((id) => at.block(id), callee.tip)
  // the branch bases at the call: a same-output barrier's store lands
  // on the caller's continuation, invisible to the callee's fold --
  // and the PROMPT is a birth statement regardless (§13.3): the
  // implementation is the callee's complete standing prompt.
  assert.equal(store.get(mapKeyFrom("notes/x")), undefined)
  const pins = bandPinsOf((id) => at.block(id), store)
  assert.equal(pins.length, 2, "prompt = [implementation, law note] and nothing else")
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
  await records.commit({ blocks: [root, implementation, callBlock], headChanges: [Head.create(main, callBlock.id)] })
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
      await records.commit({ blocks: [answer], headChanges: [new Head(s).advance(answer.id, 1, [], true)] })
      return { kind: "settled", tip: answer.id, calls: 0, continuation: false }
    },
    ownHead: main,
    call: callBlock,
    tool: toolNameFrom("echo"),
    implementation: implementation.id,
    input: { word: "hi" },
    callerMap: () => new Map(),
    read: () => undefined,
    signal: controller.signal,
  })
  await assert.rejects(outcome, (e: unknown) => isFault(e) && e.fault.code === "head_closed")
})
