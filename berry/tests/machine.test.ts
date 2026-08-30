import assert from "node:assert/strict"
import { test } from "node:test"
import { ChatWire } from "../adapters/chat-wire.ts"
import { ScriptedModel } from "../adapters/scripted-model.ts"
import { VolatileHead } from "../adapters/volatile-head.ts"
import { volatileMemory } from "../adapters/volatile-storage.ts"
import { Machine } from "../machine.ts"
import { Address } from "../memory/address.ts"
import type { LogPort, ToolAnswerPort, ToolDefinition, ToolPort, ToolRequest } from "../processor/port.ts"
import type { Completion, Content } from "../memory/block.ts"
import { Block, BlockDraft } from "../memory/block.ts"
import { Bundle } from "../memory/bundle.ts"
import { Graph } from "../memory/graph.ts"
import type { Json } from "../memory/codec.ts"
import { Tree } from "../memory/tree.ts"
import type { Context, MessageBlock } from "../processor/compile.ts"
import { CompletionView } from "../processor/completion.ts"
import type { Model } from "../model/model.ts"
import { ProcessorFault } from "../processor/processor.ts"
import { World } from "../world/port.ts"
import type { Tool } from "../world/tool.ts"
import { Tools } from "../world/tool.ts"
import { NamespaceFixture } from "./namespace-fixture.ts"

const MACHINE_LIMITS = { contextWindow: 120_000, outputWindow: 120_000, zipper: 16_000 }

class Echo implements Tool {
  readonly definition: ToolDefinition = { name: "echo", description: "Return the input.", parameters: { type: "object" } }

  invoke(args: Json): Promise<Content> {
    return Promise.resolve([{ kind: "json", value: { ok: true, args } }])
  }
}

const storeText = (value: string): Json => ({ blocks: [{ content: [{ kind: "text", text: value }] }] })
const storeBlock = (value: string): Json => ({ blocks: [{ content: [{ kind: "block", block: value }] }] })

class ParallelProbe implements Tool {
  readonly definition: ToolDefinition
  readonly #arrivals: string[]
  readonly #barrier: Promise<void>
  readonly #open: () => void

  constructor(name: string, arrivals: string[], barrier: Promise<void>, open: () => void) {
    this.definition = { name, description: `Return ${name}.`, parameters: { type: "object" } }
    this.#arrivals = arrivals
    this.#barrier = barrier
    this.#open = open
  }

  async invoke(): Promise<Content> {
    this.#arrivals.push(this.definition.name)
    if (this.#arrivals.length === 2) this.#open()
    await this.#barrier
    return [{ kind: "json", value: { ok: true, name: this.definition.name } }]
  }
}

class PartialFailureTools implements ToolPort {
  readonly definitions: readonly ToolDefinition[] = [
    { name: "fail", description: "Fail the bundle.", parameters: { type: "object" } },
    { name: "late", description: "Return after the bundle failed.", parameters: { type: "object" } },
  ]
  readonly lateStarted: Promise<void>
  abandoned = 0
  committed = 0
  #startLate: (() => void) | undefined
  #releaseLate: (() => void) | undefined

  constructor() {
    this.lateStarted = new Promise((resolve) => { this.#startLate = resolve })
  }

  answer(request: ToolRequest): Promise<ToolAnswerPort> {
    if (request.tool === "fail") return Promise.reject(new Error("tool boundary failed"))
    this.#startLate?.()
    return new Promise((resolve) => {
      this.#releaseLate = () => resolve({
        content: [{ kind: "json", value: { ok: true } }],
        commit: () => { this.committed += 1 },
        abandon: () => { this.abandoned += 1 },
      })
    })
  }

  releaseLate(): void {
    this.#releaseLate?.()
  }
}

class IgnoringModel implements Model {
  readonly entered: Promise<void>
  #enter: (() => void) | undefined
  #calls = 0

  constructor() {
    this.entered = new Promise((resolve) => { this.#enter = resolve })
  }

  complete(_context: Context): Promise<Completion> {
    this.#calls += 1
    if (this.#calls === 1) {
      this.#enter?.()
      return new Promise(() => undefined)
    }
    return Promise.resolve(ScriptedModel.say("latest"))
  }
}

class FailingModel implements Model {
  readonly #error: Error

  constructor(error: Error) {
    this.#error = error
  }

  complete(): Promise<Completion> {
    return Promise.reject(this.#error)
  }
}

class NestedGateModel implements Model {
  readonly signals: AbortSignal[] = []
  readonly entered: Promise<void>
  #enter: (() => void) | undefined
  #release: ((completion: Completion) => void) | undefined

  constructor() {
    this.entered = new Promise((resolve) => { this.#enter = resolve })
  }

  complete(_context: Context, signal?: AbortSignal): Promise<Completion> {
    if (signal !== undefined) this.signals.push(signal)
    if (this.signals.length <= 2) return Promise.resolve(ScriptedModel.call("call", { system: "system.md", base: "head", argument: `depth ${this.signals.length}` }))
    this.#enter?.()
    return new Promise((resolve) => { this.#release = resolve })
  }

  release(): void {
    this.#release?.(ScriptedModel.say("late answer"))
  }
}

class NestedBundleModel implements Model {
  readonly signals: AbortSignal[] = []

  complete(_context: Context, signal?: AbortSignal): Promise<Completion> {
    if (signal !== undefined) this.signals.push(signal)
    if (this.signals.length <= 2) return Promise.resolve(ScriptedModel.call("call", { system: "system.md", base: "head", argument: `depth ${this.signals.length}` }))
    return Promise.resolve(ScriptedModel.bundle({ tool: "cooperative", args: {} }, { tool: "uncooperative", args: {} }))
  }
}

class ParallelFramesModel implements Model {
  readonly arrivals: string[] = []
  #rootPasses = 0
  readonly #barrier: Promise<void>
  #open: (() => void) | undefined

  constructor() {
    this.#barrier = new Promise((resolve) => { this.#open = resolve })
  }

  async complete(context: Context): Promise<Completion> {
    if (context.system.text.includes("child doctrine")) {
      const rendered = context.system.text
      const name = ["one", "two", "three"].find((held) => rendered.includes(held))
      assert.ok(name !== undefined)
      this.arrivals.push(name)
      if (this.arrivals.length === 3) this.#open?.()
      await this.#barrier
      return ScriptedModel.say(`${name} answer`)
    }
    this.#rootPasses += 1
    if (this.#rootPasses === 1) {
      return ScriptedModel.bundle(
        { tool: "call", args: { system: "child.md", base: "head", argument: "one" } },
        { tool: "call", args: { system: "child.md", base: "head", argument: "two" } },
        { tool: "call", args: { system: "child.md", base: "head", argument: "three" } },
      )
    }
    return ScriptedModel.say("joined")
  }
}

class LoggedForkToolsModel implements Model {
  #rootPasses = 0

  complete(context: Context): Promise<Completion> {
    if (context.system.text.includes("child doctrine")) {
      if (context.messages.some((message) => message.role === "tool")) return Promise.resolve(ScriptedModel.say("child done"))
      return Promise.resolve(ScriptedModel.call("echo", { value: "inside child" }))
    }
    this.#rootPasses += 1
    if (this.#rootPasses === 1) {
      return Promise.resolve(ScriptedModel.bundle(
        { tool: "call", args: { system: "child.md", base: "head", argument: "one" } },
        { tool: "call", args: { system: "child.md", base: "head", argument: "two" } },
      ))
    }
    return Promise.resolve(ScriptedModel.say("joined"))
  }
}

class CaptureLog implements LogPort {
  readonly events: Array<Readonly<{ level: string; message: string; data?: unknown }>> = []

  trace(message: string, data?: unknown): void { this.events.push({ level: "trace", message, data }) }
  info(message: string, data?: unknown): void { this.events.push({ level: "info", message, data }) }
  warn(message: string, data?: unknown): void { this.events.push({ level: "warn", message, data }) }
  fault(message: string, data?: unknown): void { this.events.push({ level: "fault", message, data }) }
}

class ParallelFramesGate implements Model {
  readonly signals: AbortSignal[] = []
  readonly entered: Promise<void>
  #arrived = 0
  #enter: (() => void) | undefined

  constructor() {
    this.entered = new Promise((resolve) => { this.#enter = resolve })
  }

  complete(context: Context, signal?: AbortSignal): Promise<Completion> {
    if (!context.system.text.includes("child doctrine")) {
      return Promise.resolve(ScriptedModel.bundle(
        { tool: "call", args: { system: "child.md", base: "head", argument: "one" } },
        { tool: "call", args: { system: "child.md", base: "head", argument: "two" } },
        { tool: "call", args: { system: "child.md", base: "head", argument: "three" } },
      ))
    }
    if (signal !== undefined) this.signals.push(signal)
    this.#arrived += 1
    if (this.#arrived === 3) this.#enter?.()
    return new Promise(() => undefined)
  }
}

class AbortProbe implements Tool {
  readonly definition: ToolDefinition
  readonly entered: Promise<void>
  readonly aborted: Promise<void>
  signal: AbortSignal | undefined
  readonly #cooperative: boolean
  #enter: (() => void) | undefined
  #abort: (() => void) | undefined
  #release: (() => void) | undefined

  constructor(name: string, cooperative: boolean) {
    this.definition = { name, description: "Wait until interrupted.", parameters: { type: "object" } }
    this.#cooperative = cooperative
    this.entered = new Promise((resolve) => { this.#enter = resolve })
    this.aborted = new Promise((resolve) => { this.#abort = resolve })
  }

  invoke(_args: Json, signal?: AbortSignal): Promise<Content> {
    this.signal = signal
    this.#enter?.()
    return new Promise((resolve, reject) => {
      const interrupted = (): void => {
        this.#abort?.()
        if (this.#cooperative) reject(new DOMException("probe interrupted", "AbortError"))
      }
      signal?.addEventListener("abort", interrupted, { once: true })
      if (signal?.aborted === true) interrupted()
      this.#release = () => {
        signal?.removeEventListener("abort", interrupted)
        resolve([{ kind: "json", value: { ok: true } }])
      }
    })
  }

  release(): void {
    this.#release?.()
  }
}

test("a new machine needs neither a Bundle nor system.md", () => {
  const memory = volatileMemory()
  const machine = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model: new ScriptedModel([]), tools: new Tools([]), head: new VolatileHead() })
  machine.start()
  const emptyContext = machine.context()
  assert.deepEqual(memory.get(emptyContext.system.address)?.content, [])

  const source = volatileMemory()
  const note = source.append(BlockDraft.data([{ kind: "text", text: "note" }], "world"))
  const namespace = new Tree([{ label: "note.md", address: note }]).write(source)
  const seededMemory = volatileMemory()
  const seeded = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory: seededMemory, model: new ScriptedModel([]), tools: new Tools([]), head: new VolatileHead() })
  seeded.start(Bundle.export(source, [namespace]))
  const seededContext = seeded.context()
  assert.deepEqual(seededMemory.get(seededContext.system.address)?.content, [])
  assert.match(seededContext.system.text, /note\.md/)
})

test("birth records the capabilities declaration and the window renders it; a differing assembly refuses the record", () => {
  const memory = volatileMemory()
  const head = new VolatileHead()
  const capabilities = { model: { name: "m", inputModalities: ["text", "image"] }, computer: { isolated: true } }
  const machine = new Machine({ machineId: "capable", limits: MACHINE_LIMITS, memory, model: new ScriptedModel([]), tools: new Tools([]), head, capabilities })
  const registers = machine.start()

  // the tag links the declaration as a typed edge
  const tag = memory.get(registers.tag)
  const config = tag?.content.find((part) => part.kind === "json")
  assert.ok(config?.kind === "json" && typeof config.value === "object" && config.value !== null && !Array.isArray(config.value))
  const declared = (config.value as Readonly<Record<string, unknown>>)["capabilities"]
  assert.equal(typeof declared, "string")
  assert.equal(tag?.parents.some((parent) => parent.value === declared), true)

  // the system region states what the machine can do
  const text = machine.context().system.text
  assert.match(text, /capabilities #/)
  assert.match(text, /"inputModalities":\["text","image"\]/)
  machine.stop()

  // a differing assembly cannot silently inhabit the record
  const changed = new Machine({ machineId: "capable", limits: MACHINE_LIMITS, memory, model: new ScriptedModel([]), tools: new Tools([]), head, capabilities: { model: { name: "other" } } })
  assert.throws(() => changed.start(), /assembled capabilities differ from the root system/)

  // a stored past without the role restores under any assembly
  const plainMemory = volatileMemory()
  const plainHead = new VolatileHead()
  const plain = new Machine({ machineId: "plain", limits: MACHINE_LIMITS, memory: plainMemory, model: new ScriptedModel([]), tools: new Tools([]), head: plainHead })
  plain.start()
  plain.stop()
  const upgraded = new Machine({ machineId: "plain", limits: MACHINE_LIMITS, memory: plainMemory, model: new ScriptedModel([]), tools: new Tools([]), head: plainHead, capabilities })
  upgraded.start()
})

test("Machine lifecycle stops and restores the same Processor head", () => {
  const memory = volatileMemory()
  const machine = new Machine({ machineId: "lifecycle", limits: MACHINE_LIMITS, memory, model: new ScriptedModel([]), tools: new Tools([]), head: new VolatileHead() })
  const started = machine.start().head

  machine.stop()
  assert.throws(() => machine.context(), /not running/)
  const restored = machine.start().head

  assert.equal(restored.equals(started), true)
})

test("tag is extensional while Machine identity is nominal", () => {
  const first = new Machine({ machineId: "installation-one", limits: MACHINE_LIMITS, memory: volatileMemory(), model: new ScriptedModel([]), tools: new Tools([]), head: new VolatileHead() })
  const second = new Machine({ machineId: "installation-two", limits: MACHINE_LIMITS, memory: volatileMemory(), model: new ScriptedModel([]), tools: new Tools([]), head: new VolatileHead() })
  const argued = new Machine({ machineId: "argued", limits: MACHINE_LIMITS, memory: volatileMemory(), model: new ScriptedModel([]), tools: new Tools([]), head: new VolatileHead() })
  const sameArgument = new Machine({ machineId: "same-argument", limits: MACHINE_LIMITS, memory: volatileMemory(), model: new ScriptedModel([]), tools: new Tools([]), head: new VolatileHead() })
  const otherArgument = new Machine({ machineId: "other-argument", limits: MACHINE_LIMITS, memory: volatileMemory(), model: new ScriptedModel([]), tools: new Tools([]), head: new VolatileHead() })
  first.start()
  second.start()
  argued.start(undefined, [{ kind: "text", text: "task" }])
  sameArgument.start(undefined, [{ kind: "text", text: "task" }])
  otherArgument.start(undefined, [{ kind: "text", text: "other" }])

  assert.equal(first.registers.tag.value, second.registers.tag.value)
  assert.equal(argued.registers.tag.value, sameArgument.registers.tag.value)
  assert.notEqual(first.registers.tag.value, argued.registers.tag.value)
  assert.notEqual(argued.registers.tag.value, otherArgument.registers.tag.value)
  assert.equal(first.machineId, "installation-one")
  assert.equal(second.machineId, "installation-two")
  assert.notEqual(new World(first, {}).identity, new World(second, {}).identity)
})

test("start records its argument as tag data while World input remains a message", async () => {
  const memory = volatileMemory()
  const model = new ScriptedModel([ScriptedModel.say("answer")])
  const machine = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model, tools: new Tools([]), head: new VolatileHead() })
  const namespace = NamespaceFixture.create(volatileMemory(), "first system")
  assert.equal(memory.contains(namespace.namespace), false)
  assert.equal(memory.contains(namespace.system), false)
  const registers = machine.start(namespace.export(), [{ kind: "text", text: "root task" }])
  const input = machine.input([{ kind: "text", text: "follow-up" }])
  assert.notEqual(registers.tag.value, namespace.system.value)
  assert.notEqual(registers.tag.value, namespace.namespace.value)
  assert.equal(memory.contains(namespace.namespace), true)
  assert.equal(memory.get(namespace.system)?.content[0]?.kind, "text")
  const tag = memory.get(registers.tag)
  const configuration = tag?.body.kind === "data" ? tag.body.content.find((part) => part.kind === "json") : undefined
  assert.ok(configuration?.kind === "json" && typeof configuration.value === "object" && configuration.value !== null && !Array.isArray(configuration.value))
  const configured = configuration.value as Readonly<Record<string, Json>>
  assert.deepEqual(Object.keys(configured).sort(), ["argument", "model", "namespace", "system", "tools"])
  const argument = configured["argument"]
  assert.equal(typeof argument, "string")
  const argumentBlock = typeof argument === "string" ? memory.get(Address.parse(argument)) : undefined
  assert.equal(argumentBlock?.body.kind, "data")
  assert.deepEqual(argumentBlock?.content, [{ kind: "text", text: "root task" }])
  assert.equal(memory.get(input)?.body.kind, "input")
  const result = await machine.run(1)
  assert.equal(result.halted, true)
  assert.equal(model.contexts[0]?.messages[0]?.role, "user")
  assert.match(JSON.stringify(model.contexts[0]?.messages), /follow-up/)
  assert.doesNotMatch(JSON.stringify(model.contexts[0]?.messages), /root task/)
  assert.match(model.contexts[0]?.system.text ?? "", /first system/)
  assert.match(model.contexts[0]?.system.text ?? "", /namespace entries[\s\S]*\n\n---\n\nargument #[0-9a-f]+\nroot task$/)
  assert.match(model.contexts[0]?.system.text ?? "", /namespace #[0-9a-f]+/)
  assert.match(model.contexts[0]?.system.text ?? "", /system\.md #[0-9a-f]+/)
})

test("an external tool request consumes one model step", async () => {
  const memory = volatileMemory()
  const model = new ScriptedModel([ScriptedModel.call("echo", { value: 7 }), ScriptedModel.say("done")])
  const machine = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model, tools: new Tools([new Echo()]), head: new VolatileHead() })
  const namespace = NamespaceFixture.create(volatileMemory(), "system")
  machine.start(namespace.export(), [{ kind: "text", text: "go" }])
  const result = await machine.run(2)
  assert.equal(result.steps, 2)
  assert.equal(result.halted, true)
  assert.equal(memory.get(result.head)?.body.kind, "output")
  assert.equal(model.contexts.length, 2)
})

test("CompactPolicy folds stale result pages into loadable address stubs", async () => {
  const loud = "x".repeat(3_000)
  const memory = volatileMemory()
  const model = new ScriptedModel([
    ScriptedModel.call("echo", { value: loud }),
    ScriptedModel.call("echo", { value: loud }),
    ScriptedModel.say("done"),
  ])
  const machine = new Machine({
    machineId: "test",
    limits: { ...MACHINE_LIMITS, fold: 4_000 },
    memory,
    model,
    tools: new Tools([new Echo()]),
    head: new VolatileHead(),
  })
  machine.start(undefined, [{ kind: "text", text: "go" }])
  const result = await machine.run(3)
  assert.equal(result.halted, true)
  const last = model.contexts[2]
  assert.ok(last !== undefined)
  const pages = last.messages
    .filter((message) => message.role === "tool")
    .flatMap((message) => message.blocks)
    .filter((block): block is Extract<MessageBlock, { type: "tool_result" }> => block.type === "tool_result")
  assert.equal(pages.length, 2)
  const stale = pages[0]?.content ?? ""
  assert.match(stale, /^\[folded page · \d+ chars · load #[0-9a-f]+ with offset 0 to reread\]$/)
  const spelled = /load (#[0-9a-f]+)/.exec(stale)?.[1]
  assert.ok(spelled !== undefined && last.addresses.has(spelled), "the stub's address must stay a loadable operand")
  assert.ok((pages[1]?.content ?? "").includes(loud), "the newest result stays whole")

  const control = new ScriptedModel([
    ScriptedModel.call("echo", { value: loud }),
    ScriptedModel.call("echo", { value: loud }),
    ScriptedModel.say("done"),
  ])
  const unfolded = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory: volatileMemory(), model: control, tools: new Tools([new Echo()]), head: new VolatileHead() })
  unfolded.start(undefined, [{ kind: "text", text: "go" }])
  await unfolded.run(3)
  const both = control.contexts[2]?.messages
    .filter((message) => message.role === "tool")
    .flatMap((message) => message.blocks)
    .filter((block) => block.type === "tool_result") ?? []
  assert.ok(both.every((block) => block.type === "tool_result" && block.content.includes(loud)), "without a fold budget every page stays whole")
})

test("model terminal stops commit once and never dispatches another cycle", async () => {
  for (const stop of ["trap", "watchdog", "policy"] as const) {
    const memory = volatileMemory()
    const model = new ScriptedModel([
      { stop, content: [{ kind: "text", text: stop }] },
      ScriptedModel.say("unreachable"),
    ])
    const machine = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model, tools: new Tools([]), head: new VolatileHead() })
    machine.start(undefined, [{ kind: "text", text: "go" }])

    const result = await machine.run(2)

    assert.equal(result.halted, true)
    assert.equal(result.steps, 1)
    assert.equal(model.contexts.length, 1)
    const terminal = memory.get(result.head)
    assert.equal(terminal?.body.kind === "output" ? terminal.body.completion.stop : undefined, stop)
  }
})

test("a terminal completion cannot smuggle an instruction", async () => {
  const memory = volatileMemory()
  const model = new ScriptedModel([{ stop: "policy", content: [], call: { tool: "store", args: storeText("must not stand") } }])
  const machine = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model, tools: new Tools([]), head: new VolatileHead() })
  machine.start(undefined, [{ kind: "text", text: "go" }])

  await assert.rejects(machine.run(1), (error: unknown) => error instanceof ProcessorFault && error.code === "parse_failure")

  assert.equal(model.contexts.length, 1)
  const terminal = memory.get(machine.registers.head)
  assert.equal(terminal?.provenance, "processor")
  assert.equal(terminal?.body.kind === "output" ? terminal.body.completion.stop : undefined, "trap")
})

test("outside tools in one bundle run concurrently and commit by slot", { timeout: 1_000 }, async () => {
  const arrivals: string[] = []
  let open = (): void => undefined
  const barrier = new Promise<void>((resolve) => { open = resolve })
  const tools = new Tools([
    new ParallelProbe("one", arrivals, barrier, open),
    new ParallelProbe("two", arrivals, barrier, open),
  ])
  const model = new ScriptedModel([
    ScriptedModel.bundle({ tool: "one", args: {} }, { tool: "two", args: {} }),
    ScriptedModel.say("done"),
  ])
  const memory = volatileMemory()
  const machine = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model, tools, head: new VolatileHead() })
  machine.start(undefined, [{ kind: "text", text: "go" }])

  const result = await machine.run(2)

  assert.equal(result.halted, true)
  assert.deepEqual(arrivals.sort(), ["one", "two"])
  const answered = model.contexts[1]?.messages.filter((message) => message.role === "tool") ?? []
  assert.deepEqual(answered.map((message) => message.blocks.find((block) => block.type === "tool_result")?.tool_use_id.endsWith(":1") === true ? 1 : 0), [0, 1])
  const firstAnswer = answered[0]?.blocks.find((block) => block.type === "tool_result")
  const secondAnswer = answered[1]?.blocks.find((block) => block.type === "tool_result")
  assert.ok(firstAnswer?.type === "tool_result" && secondAnswer?.type === "tool_result")
  assert.match(firstAnswer.content, /"name":"one"/)
  assert.match(secondAnswer.content, /"name":"two"/)
})

test("a late answer is abandoned after another bundle slot fails", { timeout: 1_000 }, async () => {
  const tools = new PartialFailureTools()
  const model = new ScriptedModel([
    ScriptedModel.bundle({ tool: "fail", args: {} }, { tool: "late", args: {} }),
  ])
  const machine = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory: volatileMemory(), model, tools, head: new VolatileHead() })
  machine.start(undefined, [{ kind: "text", text: "go" }])

  const running = machine.run(1)
  await tools.lateStarted
  await assert.rejects(running, (error: unknown) => error instanceof ProcessorFault && error.code === "processor_failed")
  tools.releaseLate()
  await new Promise<void>((resolve) => { setImmediate(resolve) })

  assert.equal(tools.abandoned, 1)
  assert.equal(tools.committed, 0)
})

test("closed calls in one bundle fork concurrently and join by slot without hidden registers", { timeout: 1_000 }, async () => {
  const model = new ParallelFramesModel()
  const memory = volatileMemory()
  const fixture = NamespaceFixture.create(volatileMemory(), "root doctrine", { "child.md": [{ kind: "text", text: "child doctrine" }] })
  const machine = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model, tools: new Tools([]), head: new VolatileHead() })
  machine.start(fixture.export(), [{ kind: "text", text: "go" }])

  const run = await machine.run(2)

  assert.equal(run.halted, true)
  assert.equal(machine.projection().heads.length, 1)
  assert.deepEqual(machine.projection().frames, [])
  assert.deepEqual([...model.arrivals].sort(), ["one", "three", "two"])
  const closure = new Graph(memory).closure([run.head]).entries.filter((entry): entry is Block => entry instanceof Block)
  const request = closure.find((block) => block.body.kind === "output" && block.body.completion.calls?.length === 3)
  assert.ok(request?.body.kind === "output")
  const joined = closure.filter((block) => block.body.kind === "result" && block.body.call.equals(request.address))
  assert.deepEqual(joined.map((block) => block.body.kind === "result" ? block.body.at ?? 0 : -1), [0, 1, 2])
  const values = joined.flatMap((block) => block.content.flatMap((part) => part.kind === "block" ? [part] : []))
  assert.deepEqual(values.map((part) => {
    const value = memory.get(part.block)
    return value?.content.find((held) => held.kind === "text")?.text
  }), ["one answer", "two answer", "three answer"])
})

test("diagnostics retain every nested tool bundle under its recorded fork frame", async () => {
  const memory = volatileMemory()
  const fixture = NamespaceFixture.create(volatileMemory(), "root doctrine", { "child.md": [{ kind: "text", text: "child doctrine" }] })
  const log = new CaptureLog()
  const machine = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model: new LoggedForkToolsModel(), tools: new Tools([new Echo()]), head: new VolatileHead(), log })
  machine.start(fixture.export(), [{ kind: "text", text: "go" }])

  await machine.run(2)

  const nested = (message: string) => log.events.filter((event) => {
    if (event.message !== message || typeof event.data !== "object" || event.data === null) return false
    const data = event.data as { tools?: readonly string[]; frame?: string }
    return data.tools?.length === 1 && data.tools[0] === "echo" && typeof data.frame === "string"
  })
  const started = nested("tools_started")
  const prepared = nested("tools_prepared")
  const completed = nested("tools_completed")
  assert.equal(started.length, 2)
  assert.equal(prepared.length, 2)
  assert.equal(completed.length, 2)
  assert.equal(new Set(started.map((event) => (event.data as { frame: string }).frame)).size, 2)
  for (const event of completed) {
    const data = event.data as { head: string; base: string; frame: string }
    assert.equal(data.base, data.frame)
  }
  assert.equal(new Set(completed.map((event) => (event.data as { head: string }).head)).size, 2)
})

test("one bundle may mix a language instruction with an outside tool", async () => {
  const model = new ScriptedModel([
    ScriptedModel.bundle({ tool: "store", args: storeText("kept") }, { tool: "echo", args: { value: 7 } }),
    ScriptedModel.say("done"),
  ])
  const memory = volatileMemory()
  const machine = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model, tools: new Tools([new Echo()]), head: new VolatileHead() })
  machine.start(undefined, [{ kind: "text", text: "go" }])

  await machine.run(2)

  const answered = model.contexts[1]?.messages.filter((message) => message.role === "tool") ?? []
  assert.equal(answered.length, 2)
  const stored = answered[0]?.blocks.find((block) => block.type === "tool_result")
  assert.ok(stored?.type === "tool_result")
  assert.match(stored.content, /stored #[0-9a-f]{12}/)
  assert.doesNotMatch(stored.content, /kept/)
  const echoed = answered[1]?.blocks.find((block) => block.type === "tool_result")
  assert.ok(echoed?.type === "tool_result")
  assert.match(echoed.content, /"value":7/)
})

test("a recorded bundle has one terminal per slot — one invalid operand cannot erase a sibling", async () => {
  const model = new ScriptedModel([
    ScriptedModel.bundle(
      { tool: "store", args: storeText("kept") },
      { tool: "store", args: storeBlock("#aaaaaaaaaaaa") },
    ),
    ScriptedModel.say("done"),
  ])
  const memory = volatileMemory()
  const machine = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model, tools: new Tools([]), head: new VolatileHead() })
  machine.start(undefined, [{ kind: "text", text: "go" }])

  const result = await machine.run(2)

  assert.equal(result.halted, true)
  const answered = model.contexts[1]?.messages.filter((message) => message.role === "tool") ?? []
  assert.equal(answered.length, 2)
  const first = answered[0]?.blocks.find((block) => block.type === "tool_result")
  const second = answered[1]?.blocks.find((block) => block.type === "tool_result")
  assert.ok(first?.type === "tool_result" && second?.type === "tool_result")
  assert.equal(first.tool_use_id.endsWith(":0"), true)
  assert.match(first.content, /stored #[0-9a-f]{12}/)
  assert.equal(second.tool_use_id.endsWith(":1"), true)
  assert.match(second.content, /address_not_found/)
})

test("a durable root restores the entire register file without hidden state", async () => {
  const memory = volatileMemory()
  const root = new VolatileHead()
  const first = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model: new ScriptedModel([ScriptedModel.say("done")]), tools: new Tools([]), head: root })
  const namespace = NamespaceFixture.create(volatileMemory(), "system")
  first.start(namespace.export(), [{ kind: "text", text: "go" }])
  await first.run(1)
  const standing = first.registers

  const second = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model: new ScriptedModel([]), tools: new Tools([]), head: root })
  // an unchanged assembly reconciles to NOTHING: the bundle rides every
  // power-on and the settled comparison appends no block
  const restored = second.start(namespace.export())
  assert.equal(restored.head.value, standing.head.value)
  assert.equal(restored.base.value, standing.base.value)
  assert.equal(restored.tag.value, standing.tag.value)
  assert.equal(restored.frame?.value, standing.frame?.value)
})

test("a changed seed redeclares the standing line: fresh tag, the window grounded where it stood, the record continuous", async () => {
  const memory = volatileMemory()
  const root = new VolatileHead()
  const first = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model: new ScriptedModel([ScriptedModel.say("done")]), tools: new Tools([]), head: root })
  const old = NamespaceFixture.create(volatileMemory(), "old system")
  first.start(old.export())
  first.input([{ kind: "text", text: "go" }])
  await first.run(1)
  const standing = first.registers
  first.stop()

  const grown = NamespaceFixture.create(volatileMemory(), "new system")
  const second = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model: new ScriptedModel([]), tools: new Tools([]), head: root })
  const redeclared = second.start(grown.export())
  // the head IS the fresh declaration, parents[0] the prior head — one line
  assert.notEqual(redeclared.tag.value, standing.tag.value)
  assert.equal(redeclared.head.value, redeclared.tag.value)
  assert.equal(memory.get(redeclared.tag)?.parents[0]?.value, standing.head.value)
  // the window ground survives the new tag: base stands where it stood
  assert.equal(redeclared.base.value, standing.base.value)
  // the new namespace and system govern; the old conversation stays visible
  const context = second.context()
  assert.match(context.system.text, /new system/)
  assert.doesNotMatch(context.system.text, /old system/)
  assert.equal(context.messages.some((message) => JSON.stringify(message.blocks).includes("go")), true)
  second.stop()

  // reconciliation is idempotent: the same assembly appends nothing more
  const third = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model: new ScriptedModel([]), tools: new Tools([]), head: root })
  const settled = third.start(grown.export())
  assert.equal(settled.tag.value, redeclared.tag.value)
  assert.equal(settled.head.value, redeclared.head.value)
})

test("a changed tool table redeclares the same way — rebirth is not the price of a grown schema", () => {
  const memory = volatileMemory()
  const root = new VolatileHead()
  const namespace = NamespaceFixture.create(volatileMemory(), "system")
  const first = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model: new ScriptedModel([]), tools: new Tools([]), head: root })
  const born = first.start(namespace.export())
  first.stop()
  const second = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model: new ScriptedModel([]), tools: new Tools([new Echo()]), head: root })
  const redeclared = second.start(namespace.export())
  assert.notEqual(redeclared.tag.value, born.tag.value)
  assert.equal(second.context().tools.some((held) => held.name === "echo"), true)
})

test("restore refuses composition that differs from the root system", () => {
  const memory = volatileMemory()
  const root = new VolatileHead()
  const first = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model: new ScriptedModel([]), modelName: "one", tools: new Tools([]), head: root })
  const namespace = NamespaceFixture.create(volatileMemory(), "system")
  first.start(namespace.export())
  const changed = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model: new ScriptedModel([]), modelName: "two", tools: new Tools([]), head: root })
  assert.throws(() => changed.start(), /requires model one/)
})

test("new input supersedes a model that ignores cancellation", async () => {
  const memory = volatileMemory()
  const model = new IgnoringModel()
  const machine = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model, tools: new Tools([]), head: new VolatileHead() })
  const namespace = NamespaceFixture.create(volatileMemory(), "system")
  machine.start(namespace.export())
  const world = new World(machine, {})
  world.send([{ kind: "text", text: "old" }])
  await model.entered
  world.send([{ kind: "text", text: "new" }])
  for (let at = 0; at < 100 && world.busy; at += 1) await new Promise((resolve) => setTimeout(resolve, 5))
  assert.equal(world.busy, false)
  const outputs = world.lineage().filter((block) => block.body.kind === "output")
  assert.equal(outputs.length, 1)
  assert.equal(outputs[0]?.content[0]?.kind === "text" ? outputs[0].content[0].text : undefined, "latest")
})

test("a direct input supersedes a signal-less cycle without trapping the new root", async () => {
  let entered: (() => void) | undefined
  let release: ((completion: Completion) => void) | undefined
  const waiting = new Promise<void>((resolve) => { entered = resolve })
  const model: Model = {
    complete: () => {
      entered?.()
      return new Promise((resolve) => { release = resolve })
    },
  }
  const memory = volatileMemory()
  const machine = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model, tools: new Tools([]), head: new VolatileHead() })
  machine.start(undefined, [{ kind: "text", text: "old" }])

  const running = machine.run(1)
  await waiting
  const current = machine.input([{ kind: "text", text: "new" }])
  release?.(ScriptedModel.say("stale"))

  await assert.rejects(running, (error: unknown) => error instanceof DOMException && error.name === "AbortError")
  assert.equal(machine.registers.head.equals(current), true)
  assert.equal(memory.get(current)?.body.kind, "input")
  assert.equal(new Graph(memory).difference([current], []).entries.some((entry) => entry instanceof Block && entry.body.kind === "output"), false)
})

test("supersession dominates a late model fault", async () => {
  let entered: (() => void) | undefined
  let refuse: ((error: Error) => void) | undefined
  const waiting = new Promise<void>((resolve) => { entered = resolve })
  const model: Model = {
    complete: () => {
      entered?.()
      return new Promise((_resolve, reject) => { refuse = reject })
    },
  }
  const memory = volatileMemory()
  const machine = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model, tools: new Tools([]), head: new VolatileHead() })
  machine.start(undefined, [{ kind: "text", text: "old" }])

  const running = machine.run(1)
  await waiting
  const current = machine.input([{ kind: "text", text: "new" }])
  refuse?.(new Error("late refusal"))

  await assert.rejects(running, (error: unknown) => error instanceof DOMException && error.name === "AbortError")
  assert.equal(machine.registers.head.equals(current), true)
  assert.equal(memory.get(current)?.body.kind, "input")
})

test("an explicit interrupt revokes a queued run before its first cycle", async () => {
  let calls = 0
  const model: Model = {
    complete: () => {
      calls += 1
      return Promise.resolve(ScriptedModel.say("must not run"))
    },
  }
  const memory = volatileMemory()
  const machine = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model, tools: new Tools([]), head: new VolatileHead() })
  machine.start()
  const world = new World(machine, {})

  const input = world.send([{ kind: "text", text: "queued" }])
  assert.ok(input !== undefined)
  assert.equal(world.busy, true)
  assert.equal(await world.interrupt(), true)

  assert.equal(world.busy, false)
  assert.equal(world.registers.head.equals(input), true)
  assert.equal(calls, 0)
  assert.equal(world.lineage().some((block) => block.body.kind === "output"), false)
})

test("an interrupt that tears a settling bundle answers every slot in order — the record never shows an open bundle nobody serves", { timeout: 1_000 }, async () => {
  const memory = volatileMemory()
  let entered: (() => void) | undefined
  const gate = new Promise<void>((resolve) => { entered = resolve })
  const hang: Tool = {
    definition: { name: "hang", description: "waits for the abort", parameters: { type: "object", properties: {}, additionalProperties: false } },
    invoke: (_args, signal) => new Promise((_resolve, reject) => {
      entered?.()
      entered = undefined
      signal?.addEventListener("abort", () => reject(new DOMException("torn", "AbortError")), { once: true })
    }),
  }
  const model: Model = { complete: () => Promise.resolve(ScriptedModel.bundle({ tool: "hang", args: {} }, { tool: "hang", args: {} })) }
  const machine = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model, tools: new Tools([hang]), head: new VolatileHead() })
  machine.start()
  const world = new World(machine, {})

  world.send([{ kind: "text", text: "go" }])
  await gate
  const request = world.registers.head
  assert.equal(await world.interrupt(), true)

  const receipts = world.lineage().filter((block) => block.body.kind === "result" && block.body.call.equals(request))
  assert.deepEqual(receipts.map((block) => block.body.kind === "result" ? block.body.at ?? 0 : -1), [0, 1])
  for (const receipt of receipts) {
    const verdict = receipt.body.kind === "result" ? receipt.body.content.find((part) => part.kind === "json") : undefined
    assert.deepEqual(verdict?.kind === "json" ? verdict.value : undefined, {
      ok: false,
      error: { code: "interrupted", message: "the operator interrupted the machine before this slot completed; nothing of this slot committed — re-issue the call if the work is still wanted" },
    })
  }
  assert.equal(world.registers.head.equals((receipts[1] as Block).address), true)
})

test("a word during a settle stages instead of superseding: the tool completes, its receipt lands, and the word absorbs at the join boundary", { timeout: 1_000 }, async () => {
  const memory = volatileMemory()
  let entered: (() => void) | undefined
  const gate = new Promise<void>((resolve) => { entered = resolve })
  let release: (() => void) | undefined
  const slow: Tool = {
    definition: { name: "slow", description: "answers when released", parameters: { type: "object", properties: {}, additionalProperties: false } },
    invoke: () => new Promise((resolve) => {
      entered?.()
      entered = undefined
      release = () => resolve([{ kind: "json", value: { ok: true, answered: true } }])
    }),
  }
  let passes = 0
  const model: Model = {
    complete: () => {
      passes += 1
      return Promise.resolve(passes === 1 ? ScriptedModel.call("slow", {}) : ScriptedModel.say("done"))
    },
  }
  const machine = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model, tools: new Tools([slow]), head: new VolatileHead() })
  machine.start()
  const world = new World(machine, {})

  world.send([{ kind: "text", text: "go" }])
  await gate
  const staged = world.send([{ kind: "text", text: "and also save it" }])
  assert.equal(staged, undefined) // no model pass stands — nothing to supersede; the word waits at the door
  release?.()
  for (let at = 0; at < 100 && world.busy; at += 1) await new Promise((resolve) => setTimeout(resolve, 5))
  assert.equal(world.busy, false)
  assert.equal(passes, 2)

  const line = world.lineage()
  const receipt = line.findIndex((block) => block.body.kind === "result")
  const addendum = line.findIndex((block) => block.body.kind === "input" && JSON.stringify(block.content).includes("and also save it"))
  assert.ok(receipt >= 0 && addendum > receipt) // the settling work lived: its answer stands, the word follows the join
  assert.match(JSON.stringify(line[receipt]?.body.kind === "result" ? line[receipt]?.content : []), /answered/)
  assert.doesNotMatch(JSON.stringify(line.map((block) => block.content)), /"interrupted"/)
})

test("an explicit interrupt reaches a model through nested frames and fences its late completion", { timeout: 1_000 }, async () => {
  const memory = volatileMemory()
  const model = new NestedGateModel()
  const machine = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model, tools: new Tools([]), head: new VolatileHead() })
  machine.start(NamespaceFixture.create(volatileMemory(), "system").export())
  const world = new World(machine, {})

  world.send([{ kind: "text", text: "descend" }])
  await model.entered
  const tip = world.registers.head
  assert.equal(world.registers.frame, undefined)
  const frames = world.projection().frames
  assert.deepEqual(frames.map((frame) => frame.state), ["suspended", "current"])
  const currentFrame = frames.find((frame) => frame.state === "current")?.frame
  assert.ok(currentFrame)
  const frame = memory.get(currentFrame)
  assert.ok(frame?.body.kind === "output" && frame.body.frame !== undefined)

  assert.equal(await world.interrupt(), true)
  assert.equal(world.busy, false)
  assert.equal(model.signals.length, 3)
  assert.ok(model.signals.every((signal) => signal === model.signals[0] && signal.aborted))

  // the eviction speaks: the torn call slot is answered by a receipt, and
  // the released late completion is fenced behind it
  const receipted = world.registers.head
  const receipt = memory.get(receipted)
  assert.ok(receipt?.body.kind === "result" && receipt.body.call.equals(tip))
  assert.match(JSON.stringify(receipt.body.content), /"interrupted"/)
  model.release()
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(world.registers.head.equals(receipted), true)
})

test("an explicit interrupt fans out to every tool and an uncooperative leaf cannot hold the run", { timeout: 1_000 }, async () => {
  const memory = volatileMemory()
  const model = new NestedBundleModel()
  const cooperative = new AbortProbe("cooperative", true)
  const uncooperative = new AbortProbe("uncooperative", false)
  const machine = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model, tools: new Tools([cooperative, uncooperative]), head: new VolatileHead() })
  machine.start(NamespaceFixture.create(volatileMemory(), "system").export())
  const world = new World(machine, {})

  world.send([{ kind: "text", text: "descend" }])
  await Promise.all([cooperative.entered, uncooperative.entered])
  const tip = world.registers.head

  assert.equal(await world.interrupt(), true)
  await Promise.all([cooperative.aborted, uncooperative.aborted])
  assert.equal(world.busy, false)
  assert.ok(cooperative.signal !== undefined && cooperative.signal === uncooperative.signal)
  assert.ok(model.signals.every((signal) => signal === cooperative.signal && signal.aborted))

  // the top slot wears its interrupted receipt; the released leaf cannot
  // land a late join past it
  const receipted = world.registers.head
  const receipt = memory.get(receipted)
  assert.ok(receipt?.body.kind === "result" && receipt.body.call.equals(tip))
  assert.match(JSON.stringify(receipt.body.content), /"interrupted"/)
  uncooperative.release()
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(world.registers.head.equals(receipted), true)
})

test("an explicit interrupt revokes every parallel call branch and no late join can stand", { timeout: 1_000 }, async () => {
  const model = new ParallelFramesGate()
  const memory = volatileMemory()
  const fixture = NamespaceFixture.create(volatileMemory(), "root doctrine", { "child.md": [{ kind: "text", text: "child doctrine" }] })
  const machine = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model, tools: new Tools([]), head: new VolatileHead() })
  machine.start(fixture.export())
  const world = new World(machine, {})

  world.send([{ kind: "text", text: "fork" }])
  await model.entered
  const tip = world.registers.head

  assert.equal(await world.interrupt(), true)
  assert.equal(world.busy, false)
  assert.equal(model.signals.length, 3)
  assert.ok(model.signals.every((signal) => signal === model.signals[0] && signal.aborted))
  // every parallel branch's slot is answered by a receipt, in slot order
  const receipts = world.lineage().filter((block) => block.body.kind === "result" && block.body.call.equals(tip))
  assert.deepEqual(receipts.map((block) => block.body.kind === "result" ? block.body.at ?? 0 : -1), [0, 1, 2])
  assert.ok(receipts.every((block) => JSON.stringify(block.content).includes('"interrupted"')))
  assert.equal(world.registers.head.equals((receipts[2] as Block).address), true)
  assert.equal(machine.projection().heads.length, 1)
  assert.deepEqual(machine.projection().frames, [])
})

test("the record owns a frame's life: a power cut mid-settle revives children from their recorded tips, and a returned child joins without a pass", { timeout: 2_000 }, async () => {
  const memory = volatileMemory()
  const head = new VolatileHead()
  const fixture = NamespaceFixture.create(volatileMemory(), "root system", { "child.md": [{ kind: "text", text: "child system" }] })

  // BOOT A: the top forks alpha and beta; alpha returns at once, beta
  // records one step and hangs; the host dies without a receipt.
  let betaEntered: (() => void) | undefined
  const betaGate = new Promise<void>((resolve) => { betaEntered = resolve })
  let betaPasses = 0
  const modelA: Model = {
    complete: (context) => {
      const argument = context.argument?.text ?? ""
      if (argument.includes("alpha")) return Promise.resolve(ScriptedModel.say("alpha done"))
      if (argument.includes("beta")) {
        betaPasses += 1
        if (betaPasses === 1) return Promise.resolve(ScriptedModel.call("store", { blocks: [{ content: [{ kind: "text", text: "beta step one" }] }] }))
        betaEntered?.()
        betaEntered = undefined
        return new Promise(() => undefined) // the power cut lands here
      }
      return Promise.resolve(ScriptedModel.bundle(
        { tool: "call", args: { system: "child.md", base: "head", argument: "alpha task" } },
        { tool: "call", args: { system: "child.md", base: "head", argument: "beta task" } },
      ))
    },
  }
  const machineA = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model: modelA, tools: new Tools([]), head })
  machineA.start(fixture.export())
  const worldA = new World(machineA, {})
  worldA.send([{ kind: "text", text: "orchestrate" }])
  await betaGate
  for (let at = 0; at < 200 && !machineA.projection().frames.some((frame) => frame.state === "returned"); at += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  machineA.stop()
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(memory.get(head.read() as Address)?.body.kind, "output") // the open bundle stands, unburied and unreceipted

  // BOOT B over the same record: the kick revives the settle — alpha's
  // recorded return joins with no pass, beta resumes from its recorded tip.
  const bArguments: string[] = []
  let betaWindow: Context | undefined
  const modelB: Model = {
    complete: (context) => {
      const argument = context.argument?.text ?? ""
      bArguments.push(argument === "" ? "top" : argument)
      if (argument.includes("beta")) {
        betaWindow = context
        return Promise.resolve(ScriptedModel.say("beta done"))
      }
      return Promise.resolve(ScriptedModel.say("joined"))
    },
  }
  const machineB = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model: modelB, tools: new Tools([]), head })
  machineB.start()
  const worldB = new World(machineB, {})
  for (let at = 0; at < 200 && worldB.busy; at += 1) await new Promise((resolve) => setTimeout(resolve, 5))
  assert.equal(worldB.busy, false)

  assert.deepEqual(bArguments, ["beta task", "top"]) // alpha never re-ran; beta got exactly one finishing pass
  assert.match(JSON.stringify(betaWindow?.messages ?? []), /beta step one/) // beta resumed ON its recorded work, not from zero
  const line = worldB.lineage()
  const request = line.find((block) => block.body.kind === "output" && new CompletionView(block.body.completion).calls.length === 2)
  assert.ok(request)
  const joins = line.filter((block) => block.body.kind === "result" && block.body.call.equals(request.address))
  assert.deepEqual(joins.map((block) => block.body.kind === "result" ? block.body.at ?? 0 : -1), [0, 1])
  assert.doesNotMatch(JSON.stringify(joins.map((block) => block.content)), /"interrupted"/)
  machineB.stop()
})

test("a future call answers its slot with the frame's name, the machine goes idle while the child computes, and the return arrives as one waking word", { timeout: 2_000 }, async () => {
  const memory = volatileMemory()
  const head = new VolatileHead()
  const fixture = NamespaceFixture.create(volatileMemory(), "root system", { "child.md": [{ kind: "text", text: "child system" }] })
  let releaseChild: (() => void) | undefined
  let topPasses = 0
  const model: Model = {
    complete: (context) => {
      const argument = context.argument?.text ?? ""
      if (argument.includes("side")) {
        return new Promise((resolve) => { releaseChild = () => resolve(ScriptedModel.say("side quest done")) })
      }
      topPasses += 1
      if (topPasses === 1) return Promise.resolve(ScriptedModel.call("call", { system: "child.md", base: "head", argument: "side task", future: true }))
      return Promise.resolve(ScriptedModel.say(topPasses === 2 ? "continuing" : "absorbed the return"))
    },
  }
  const machine = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model, tools: new Tools([]), head })
  machine.start(fixture.export())
  const world = new World(machine, {})
  world.send([{ kind: "text", text: "go" }])
  for (let at = 0; at < 200 && (world.busy || releaseChild === undefined); at += 1) await new Promise((resolve) => setTimeout(resolve, 5))

  // THE NON-BLOCKING PROOF: the machine is idle, the receipt stands, and
  // the detached child still computes
  assert.equal(world.busy, false)
  assert.equal(topPasses, 2)
  const receipt = world.lineage().find((block) => block.body.kind === "result" && JSON.stringify(block.content).includes('"frame"'))
  assert.ok(receipt)
  assert.ok(machine.projection().frames.some((frame) => frame.state === "current"))

  releaseChild?.()
  for (let at = 0; at < 200 && topPasses < 3; at += 1) await new Promise((resolve) => setTimeout(resolve, 5))
  for (let at = 0; at < 200 && world.busy; at += 1) await new Promise((resolve) => setTimeout(resolve, 5))
  assert.equal(topPasses, 3)
  const word = world.lineage().find((block) => block.body.kind === "input" && block.provenance === "processor" && JSON.stringify(block.content).includes('"returned"'))
  assert.ok(word) // the return word rides the line with its typed edges
  assert.ok(word.content.filter((part) => part.kind === "block").length >= 2)
  machine.stop()
})

test("the record owns a future's life: a power cut revives the detached child, its return delivers exactly once, and a later boot delivers nothing twice", { timeout: 3_000 }, async () => {
  const memory = volatileMemory()
  const head = new VolatileHead()
  const fixture = NamespaceFixture.create(volatileMemory(), "root system", { "child.md": [{ kind: "text", text: "child system" }] })

  // BOOT A: the future is forked, the child records one step and hangs,
  // the machine answers the operator and goes idle; the host dies.
  let childEntered: (() => void) | undefined
  const childGate = new Promise<void>((resolve) => { childEntered = resolve })
  let childPasses = 0
  const modelA: Model = {
    complete: (context) => {
      const argument = context.argument?.text ?? ""
      if (argument.includes("side")) {
        childPasses += 1
        if (childPasses === 1) return Promise.resolve(ScriptedModel.call("store", { blocks: [{ content: [{ kind: "text", text: "child step one" }] }] }))
        childEntered?.()
        childEntered = undefined
        return new Promise(() => undefined) // the power cut lands here
      }
      return Promise.resolve(childPasses === 0 && context.messages.length < 4
        ? ScriptedModel.call("call", { system: "child.md", base: "head", argument: "side task", future: true })
        : ScriptedModel.say("noted"))
    },
  }
  const machineA = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model: modelA, tools: new Tools([]), head })
  machineA.start(fixture.export())
  const worldA = new World(machineA, {})
  worldA.send([{ kind: "text", text: "go" }])
  await childGate
  machineA.stop()
  await new Promise((resolve) => setTimeout(resolve, 0))

  // BOOT B: the revival fold finds the living future, resumes it ON its
  // recorded step, and the return word lands and wakes the machine.
  let betaWindow: Context | undefined
  let bTopPasses = 0
  const modelB: Model = {
    complete: (context) => {
      const argument = context.argument?.text ?? ""
      if (argument.includes("side")) {
        betaWindow = context
        return Promise.resolve(ScriptedModel.say("revived and done"))
      }
      bTopPasses += 1
      return Promise.resolve(ScriptedModel.say("noted the return"))
    },
  }
  const machineB = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model: modelB, tools: new Tools([]), head })
  machineB.start()
  const worldB = new World(machineB, {})
  for (let at = 0; at < 300 && (bTopPasses < 1 || worldB.busy); at += 1) await new Promise((resolve) => setTimeout(resolve, 5))
  assert.equal(worldB.busy, false)
  assert.match(JSON.stringify(betaWindow?.messages ?? []), /child step one/) // resumed on its record, not from zero
  const words = worldB.lineage().filter((block) => block.body.kind === "input" && block.provenance === "processor" && JSON.stringify(block.content).includes('"returned"'))
  assert.equal(words.length, 1)
  machineB.stop()

  // BOOT C: everything returned and delivered — the fold delivers nothing
  // twice and asks the model nothing.
  let cPasses = 0
  const modelC: Model = { complete: () => { cPasses += 1; return Promise.resolve(ScriptedModel.say("must not run")) } }
  const machineC = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model: modelC, tools: new Tools([]), head })
  machineC.start()
  const worldC = new World(machineC, {})
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.equal(cPasses, 0)
  assert.equal(worldC.busy, false)
  const again = worldC.lineage().filter((block) => block.body.kind === "input" && block.provenance === "processor" && JSON.stringify(block.content).includes('"returned"'))
  assert.equal(again.length, 1)
  machineC.stop()
})

test("a model refusal becomes one durable trap before World goes idle", async () => {
  const memory = volatileMemory()
  const machine = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model: new FailingModel(new Error("private wire cause")), tools: new Tools([]), head: new VolatileHead() })
  machine.start()
  const faults: unknown[] = []
  const world = new World(machine, { fault: (error) => faults.push(error) })

  world.send([{ kind: "text", text: "continue" }])
  for (let at = 0; at < 100 && world.busy; at += 1) await new Promise((resolve) => setTimeout(resolve, 5))

  assert.equal(world.busy, false)
  assert.equal(faults.length, 1)
  assert.equal(faults[0] instanceof ProcessorFault ? faults[0].code : undefined, "infer_failed")
  const terminal = memory.get(world.registers.head)
  assert.equal(terminal?.provenance, "processor")
  assert.equal(terminal?.body.kind === "output" ? terminal.body.completion.stop : undefined, "trap")
  assert.deepEqual(terminal?.body.kind === "output" ? terminal.body.completion.content : undefined, [
    { kind: "json", value: { ok: false, error: { code: "infer_failed", message: "the model did not complete the cycle" } } },
  ])
  assert.doesNotMatch(JSON.stringify(terminal), /private wire cause/)
})

test("a typed Model fault keeps its code in the durable trap", async () => {
  const memory = volatileMemory()
  const fault = new ProcessorFault("context_overflow", "the provider refused the compiled window")
  const machine = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model: new FailingModel(fault), tools: new Tools([]), head: new VolatileHead() })
  machine.start(undefined, [{ kind: "text", text: "continue" }])

  await assert.rejects(machine.run(1), (error: unknown) => error === fault)

  const terminal = memory.get(machine.registers.head)
  assert.equal(terminal?.body.kind === "output" ? terminal.body.completion.stop : undefined, "trap")
  assert.match(JSON.stringify(terminal?.content), /context_overflow/)
})

test("a completion's reasoning survives the record and replays on the last assistant message", async () => {
  const reasoning: Json = [{ type: "reasoning.text", text: "prior thinking", signature: "sig", format: "anthropic-claude-v1" }]
  const memory = volatileMemory()
  const model = new ScriptedModel([{ stop: "halt", content: [{ kind: "text", text: "done" }], reasoning }])
  const machine = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model, tools: new Tools([]), head: new VolatileHead() })
  machine.start(undefined, [{ kind: "text", text: "go" }])

  const run = await machine.run(1)

  const closure = new Graph(memory).closure([run.head]).entries.filter((entry): entry is Block => entry instanceof Block)
  const output = closure.find((block) => block.body.kind === "output")
  assert.ok(output?.body.kind === "output")
  assert.deepEqual(output.body.completion.reasoning, reasoning)
  const wire = ChatWire.messages(machine.context())
  const assistant = wire.filter((message) => message["role"] === "assistant").at(-1)
  assert.deepEqual(assistant?.["reasoning_details"], reasoning)
})

test("a direct run superseded by a queued process word follows the queue instead of failing", { timeout: 2_000 }, async () => {
  class GateModel implements Model {
    readonly #waiting: ((completion: Completion) => void)[] = []
    complete(): Promise<Completion> {
      return new Promise((resolve) => this.#waiting.push(resolve))
    }
    release(text: string): void {
      this.#waiting.shift()?.({ stop: "halt", content: [{ kind: "text", text }] })
    }
    get pending(): number {
      return this.#waiting.length
    }
  }
  const model = new GateModel()
  const memory = volatileMemory()
  const machine = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model, tools: new Tools([]), head: new VolatileHead() })
  machine.start(undefined, [{ kind: "text", text: "go" }])
  const world = new World(machine, { maxSteps: 5 })

  const direct = world.run()
  while (model.pending === 0) await new Promise<void>((resolve) => setImmediate(resolve))
  world.send([{ kind: "text", text: "a process word arrives" }], "process")
  while (model.pending < 2) await new Promise<void>((resolve) => setImmediate(resolve))
  model.release("first answer")
  model.release("final answer")

  const result = await direct
  assert.equal(result.halted, true)
  assert.equal(typeof result.head, "string")
})

test("a staged word is absorbed at the running pass's next cycle boundary", async () => {
  const memory = volatileMemory()
  const contexts: Context[] = []
  let world: World | undefined
  const model: Model = {
    complete(context: Context): Promise<Completion> {
      contexts.push(context)
      if (contexts.length === 1) {
        world?.notice([{ kind: "text", text: "the monitor speaks mid-pass" }], "monitor")
        return Promise.resolve({ stop: "halt", content: [], call: { tool: "echo", args: { value: 1 } } })
      }
      return Promise.resolve({ stop: "halt", content: [{ kind: "text", text: "done" }] })
    },
  }
  const machine = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model, tools: new Tools([new Echo()]), head: new VolatileHead() })
  machine.start(undefined, [{ kind: "text", text: "go" }])
  world = new World(machine, { maxSteps: 5 })
  const result = await world.run()
  assert.equal(result.halted, true)
  const second = contexts[1]
  assert.ok(second !== undefined)
  assert.ok(
    JSON.stringify(second.messages).includes("the monitor speaks mid-pass"),
    "the staged monitor word must compile into the very next cycle, not wait for the pass to yield",
  )
})

test("a process notice during an active pass is staged and lands when the pass yields", { timeout: 2_000 }, async () => {
  class GateModel implements Model {
    readonly #waiting: ((completion: Completion) => void)[] = []
    complete(): Promise<Completion> {
      return new Promise((resolve) => this.#waiting.push(resolve))
    }
    release(text: string): void {
      this.#waiting.shift()?.({ stop: "halt", content: [{ kind: "text", text }] })
    }
    get pending(): number {
      return this.#waiting.length
    }
  }
  const tick = (): Promise<void> => new Promise<void>((resolve) => setImmediate(resolve))
  const model = new GateModel()
  const memory = volatileMemory()
  const machine = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model, tools: new Tools([]), head: new VolatileHead() })
  machine.start(undefined, [{ kind: "text", text: "go" }])
  let deliver: ((notice: { content: Content; wake: boolean }) => void) | undefined
  const world = new World(machine, {
    maxSteps: 5,
    sessions: {
      connect: (handed) => { deliver = handed },
      restore: () => undefined,
      heard: () => undefined,
      shutdown: () => Promise.resolve(),
      views: () => [],
      paneByToken: () => undefined,
      paneByProcess: () => undefined,
    },
  })

  const settle = async (want: number): Promise<void> => {
    while (model.pending < want) await tick()
  }
  const direct = world.run()
  await settle(1)
  deliver?.({ content: [{ kind: "text", text: "the process speaks mid-pass" }], wake: true })
  await tick()
  await tick()
  assert.equal(model.pending, 1) // the pass in flight was not withdrawn
  model.release("first answer")
  await settle(1) // the staged word wakes the next pass
  model.release("second answer")
  const result = await direct
  assert.equal(result.halted, true)
  const lineage = world.lineage()
  const staged = lineage.filter((block) => block.body.kind === "input" && block.provenance === "process")
  assert.equal(staged.length, 1)
})
