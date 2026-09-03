import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { wireMessages } from "../adapters/chat-wire.ts"
import { FileEpochs } from "../adapters/file-storage.ts"
import { ScriptedModel } from "../adapters/scripted-model.ts"
import { VolatileHead } from "../adapters/volatile-head.ts"
import { volatileMemory } from "../adapters/volatile-storage.ts"
import { Machine } from "../machine.ts"
import { Address } from "../memory/address.ts"
import type { LogPort, ToolAnswerPort, ToolDefinition, ToolPort, ToolRequest } from "../processor/port.ts"
import type { Content } from "../memory/block.ts"
import { Block, BlockDraft, callsOf } from "../memory/block.ts"
import { Bundle } from "../memory/bundle.ts"
import { Graph } from "../memory/graph.ts"
import type { Json } from "../memory/codec.ts"
import { CanonicalCodec } from "../memory/codec.ts"
import { Tree } from "../memory/tree.ts"
import type { Context } from "../processor/compile.ts"
import { forkOf, frameOf } from "../processor/fork.ts"
import type { Model, ModelContent, ModelRequest, ModelResponse } from "../model/model.ts"
import { ProcessorFault } from "../processor/fault.ts"
import { World } from "../world/port.ts"
import type { Tool } from "../world/tool.ts"
import { Tools } from "../world/tool.ts"
import { NamespaceFixture } from "./namespace-fixture.ts"
import { Memory } from "../memory/memory.ts"

const MACHINE_LIMITS = { contextWindow: 120_000, outputWindow: 120_000, zipper: 16_000 }

class Echo implements Tool {
  readonly definition: ToolDefinition = { name: "echo", description: "Return the input.", parameters: { type: "object" } }

  invoke(args: Json): Promise<Content> {
    return Promise.resolve([{ kind: "json", value: { ok: true, args } }])
  }
}

const storeText = (value: string): Json => ({ text: value })
const storeBlock = (value: string): Json => ({ blocks: [value] })
const blocksAt = (memory: ReturnType<typeof volatileMemory>, roots: readonly Address[]): readonly Block[] =>
  new Graph(memory).closure(roots).entries.filter((entry): entry is Block => entry instanceof Block)
const childHeadOf = (block: Block): Address | undefined => {
  if (block.body.kind !== "result" || block.body.call !== undefined) return undefined
  const heads = block.body.content.flatMap((part) => part.kind === "block" ? [part.block] : [])
  return heads.length === 1 ? heads[0] : undefined
}
const returnFor = (memory: ReturnType<typeof volatileMemory>, blocks: readonly Block[], frame: Address): Block | undefined => {
  const graph = new Graph(memory)
  return blocks.find((block) => {
    const head = childHeadOf(block)
    return head !== undefined && frameOf(memory, graph, head)?.equals(frame) === true
  })
}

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

  respond(_context: Context): Promise<ModelResponse> {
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

  respond(): Promise<ModelResponse> {
    return Promise.reject(this.#error)
  }
}

class NestedGateModel implements Model {
  readonly signals: AbortSignal[] = []
  readonly entered: Promise<void>
  readonly #launched = new Set<string>()
  #enter: (() => void) | undefined
  #release: ((response: ModelResponse) => void) | undefined

  constructor() {
    this.entered = new Promise((resolve) => { this.#enter = resolve })
  }

  respond(context: Context, signal?: AbortSignal): Promise<ModelResponse> {
    if (signal !== undefined) this.signals.push(signal)
    const argument = context.argument?.text ?? "root"
    if (argument.includes("depth 2")) {
      this.#enter?.()
      return new Promise((resolve) => { this.#release = resolve })
    }
    if (!this.#launched.has(argument)) {
      this.#launched.add(argument)
      const depth = argument.includes("depth 1") ? "depth 2" : "depth 1"
      return Promise.resolve(ScriptedModel.call("call", { system: "system.md", base: "head", argument: depth }))
    }
    return Promise.resolve(ScriptedModel.say("waiting")) // the receipts pass: the launch stands, the line waits
  }

  release(): void {
    this.#release?.(ScriptedModel.say("late answer"))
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

  async respond(context: Context): Promise<ModelResponse> {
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

  respond(context: Context): Promise<ModelResponse> {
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

test("a quiescent epoch rotation starts from one independent inert namespace and forgets trace", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "berry-machine-epoch-"))
  t.after(() => rmSync(directory, { recursive: true }))
  const names = ["epoch-one", "epoch-two"]
  const epochs = new FileEpochs(directory, () => "installation", () => names.shift() ?? "epoch-extra")
  const memory = new Memory(epochs)
  const model = new ScriptedModel([ScriptedModel.say("old terminal")])
  const machine = new Machine({
    machineId: epochs.identity,
    limits: MACHINE_LIMITS,
    memory,
    model,
    tools: new Tools([]),
    head: epochs,
    epochs,
  })
  const first = NamespaceFixture.create(volatileMemory(), "old system")
  machine.start(first.export(), [{ kind: "text", text: "old task" }])
  const world = new World(machine, {})
  const old = await world.run()
  assert.equal(old.halted, true)
  const oldHead = Address.parse(old.head)

  const retained = NamespaceFixture.create(volatileMemory(), "new system", {
    "artifact.md": [{ kind: "text", text: "retained value" }],
  })
  retained.export().import(memory)
  const notifications: Address[] = []
  const release = world.subscribe((head) => notifications.push(head))
  const head = world.rotate(retained.namespace)
  release()

  assert.equal(epochs.active, "epoch-two")
  assert.equal(machine.machineId, "installation")
  assert.equal(machine.registers.head.equals(head), true)
  assert.equal(machine.quiescent, true)
  assert.equal(memory.contains(oldHead), false)
  assert.equal(memory.contains(retained.namespace), true)
  assert.match(machine.context().system.text, /new system/)
  assert.match(machine.context().system.text, /artifact\.md/)
  assert.equal(notifications.at(-1)?.equals(head), true)

  machine.stop()
  const reopened = new FileEpochs(directory, () => "must-not-replace", () => "must-not-mint")
  const restored = new Machine({ machineId: reopened.identity, limits: MACHINE_LIMITS, memory: new Memory(reopened), model: new ScriptedModel([]), tools: new Tools([]), head: reopened, epochs: reopened })
  restored.start()
  assert.equal(restored.registers.head.equals(head), true)
  assert.match(restored.context().system.text, /new system/)
})

test("epoch rotation refuses unfinished work and a namespace that reaches trace", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "berry-machine-epoch-refusal-"))
  t.after(() => rmSync(directory, { recursive: true }))
  const names = ["epoch-one", "epoch-two"]
  const epochs = new FileEpochs(directory, () => "installation", () => names.shift() ?? "epoch-extra")
  const memory = new Memory(epochs)
  const machine = new Machine({
    machineId: epochs.identity,
    limits: MACHINE_LIMITS,
    memory,
    model: new ScriptedModel([ScriptedModel.say("terminal")]),
    tools: new Tools([]),
    head: epochs,
    epochs,
  })
  machine.start(undefined, [{ kind: "text", text: "pending" }])
  machine.input([{ kind: "text", text: "pending word" }])
  const clean = new Tree().write(memory)
  assert.throws(() => machine.rotate(clean), /quiescent processor/)
  assert.equal(epochs.active, "epoch-one")

  await machine.run(1)
  const world = new World(machine, {
    sessions: {
      connect: () => undefined,
      restore: () => undefined,
      heard: () => undefined,
      shutdown: () => Promise.resolve(),
      quiet: () => false,
      views: () => [],
      route: () => undefined,
      paneByToken: () => undefined,
      paneByProcess: () => undefined,
    },
  })
  assert.throws(() => world.rotate(clean), /no live Computer sessions/)
  const traceTree = new Tree([{ label: "trace", address: machine.registers.head }]).write(memory)
  assert.throws(() => machine.rotate(traceTree), /reaches trace block/)
  assert.equal(epochs.active, "epoch-one")
  assert.equal(memory.contains(machine.registers.head), true)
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

test("a folded page's stub names the page's own source and offset, so a reread continues the very text", async () => {
  const memory = volatileMemory()
  const source = memory.append(BlockDraft.data([{ kind: "text", text: "y".repeat(3_000) }], "world"))
  const word = `#${source.digest.slice(0, 12)}`
  const model = new ScriptedModel([
    ScriptedModel.call("load", { from: word, offset: 1 }),
    ScriptedModel.call("load", { from: word, offset: 1, column: 2_500 }),
    ScriptedModel.say("done"),
  ])
  const machine = new Machine({
    machineId: "test",
    limits: { ...MACHINE_LIMITS, fold: 3_000 },
    memory,
    model,
    tools: new Tools([]),
    head: new VolatileHead(),
  })
  machine.start(undefined, [{ kind: "text", text: "read it" }, { kind: "block", block: source }])
  const result = await machine.run(3)
  assert.equal(result.halted, true)
  const last = model.contexts[2]
  assert.ok(last !== undefined)
  const pages = last.messages
    .filter((message) => message.role === "tool")
    .flatMap((message) => message.content)
    .filter((block): block is Extract<ModelContent, { type: "tool_result" }> => block.type === "tool_result")
  assert.equal(pages.length, 2)
  assert.match(pages[0]?.content ?? "", new RegExp(`^\\[folded page · \\d+ chars · load ${word} with offset 1 to reread\\]$`))
  assert.match(pages[1]?.content ?? "", new RegExp(`\\[${word}\\] `))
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
    .flatMap((message) => message.content)
    .filter((block): block is Extract<ModelContent, { type: "tool_result" }> => block.type === "tool_result")
  assert.equal(pages.length, 2)
  const stale = pages[0]?.content ?? ""
  assert.match(stale, /^\[folded page · \d+ chars · load #[0-9a-f]+ with offset 1 to reread\]$/)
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
    .flatMap((message) => message.content)
    .filter((block) => block.type === "tool_result") ?? []
  assert.ok(both.every((block) => block.type === "tool_result" && block.content.includes(loud)), "without a fold budget every page stays whole")
})

test("model terminal stops commit once and never dispatches another cycle", async () => {
  for (const terminalCase of [
    { response: { status: "incomplete", output: [{ type: "text", text: "incomplete" }], reason: "other" } as const, status: "incomplete" },
    { response: { status: "refused", output: [{ type: "text", text: "refused" }] } as const, status: "refused" },
  ] as const) {
    const memory = volatileMemory()
    const model = new ScriptedModel([
      terminalCase.response,
      ScriptedModel.say("unreachable"),
    ])
    const machine = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model, tools: new Tools([]), head: new VolatileHead() })
    machine.start(undefined, [{ kind: "text", text: "go" }])

    const result = await machine.run(2)

    assert.equal(result.halted, true)
    assert.equal(result.steps, 1)
    assert.equal(model.contexts.length, 1)
    const terminal = memory.get(result.head)
    assert.equal(terminal?.body.kind === "output" ? terminal.body.status : undefined, terminalCase.status)
  }
})

test("model usage crosses the Processor seam into the immutable output", async () => {
  const memory = volatileMemory()
  const usage = { inputTokens: 12, outputTokens: 3, totalTokens: 15, cachedInputTokens: 5, reasoningTokens: 1 }
  const model = new ScriptedModel([{ status: "completed", output: [{ type: "text", text: "done" }], usage }])
  const machine = new Machine({ machineId: "usage", limits: MACHINE_LIMITS, memory, model, tools: new Tools([]), head: new VolatileHead() })
  machine.start(undefined, [{ kind: "text", text: "go" }])

  const result = await machine.run(1)
  const output = memory.get(result.head)

  assert.equal(output?.body.kind, "output")
  assert.deepEqual(output?.body.kind === "output" ? output.body.usage : undefined, usage)
})

test("output atoms preserve model order through Memory and the next request", async () => {
  const memory = volatileMemory()
  const model = new ScriptedModel([
    {
      status: "completed",
      output: [
        { type: "text", text: "before" },
        { type: "tool_call", name: "echo", args: { value: "middle" } },
        { type: "text", text: "after" },
      ],
    },
    ScriptedModel.say("done"),
  ])
  const machine = new Machine({ machineId: "ordered-output", limits: MACHINE_LIMITS, memory, model, tools: new Tools([new Echo()]), head: new VolatileHead() })
  machine.start(undefined, [{ kind: "text", text: "go" }])

  await machine.run(2)

  const recorded = new Graph(memory).closure([machine.registers.head]).entries
    .find((entry): entry is Block => entry instanceof Block && entry.body.kind === "output" && callsOf(entry.body.items).length === 1)
  assert.ok(recorded?.body.kind === "output")
  assert.deepEqual(recorded.body.items.map((item) => item.kind), ["text", "call", "text"])
  const replayed = model.contexts[1]?.messages.find((message) => message.address.equals(recorded.address))
  assert.deepEqual(replayed?.content.map((item) => item.type), ["text", "tool_call", "text"])
})

test("a terminal output cannot smuggle an instruction", async () => {
  const memory = volatileMemory()
  const model = new ScriptedModel([{ status: "refused", output: [{ type: "tool_call", name: "store", args: storeText("must not stand") }] }])
  const machine = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model, tools: new Tools([]), head: new VolatileHead() })
  machine.start(undefined, [{ kind: "text", text: "go" }])

  await assert.rejects(machine.run(1), (error: unknown) => error instanceof ProcessorFault && error.code === "parse_failure")

  assert.equal(model.contexts.length, 1)
  const terminal = memory.get(machine.registers.head)
  assert.equal(terminal?.provenance, "processor")
  assert.equal(terminal?.body.kind === "output" ? terminal.body.status : undefined, "incomplete")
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
  assert.deepEqual(answered.map((message) => message.content.find((block) => block.type === "tool_result")?.callId.endsWith(":1") === true ? 1 : 0), [0, 1])
  const firstAnswer = answered[0]?.content.find((block) => block.type === "tool_result")
  const secondAnswer = answered[1]?.content.find((block) => block.type === "tool_result")
  assert.ok(firstAnswer?.type === "tool_result" && secondAnswer?.type === "tool_result")
  assert.match(firstAnswer.content, /"name":"one"/)
  assert.match(secondAnswer.content, /"name":"two"/)
})

test("slots land independently: a broken port answers its slot with the fault while the sibling still delivers", { timeout: 1_000 }, async () => {
  const tools = new PartialFailureTools()
  const model = new ScriptedModel([
    ScriptedModel.bundle({ tool: "fail", args: {} }, { tool: "late", args: {} }),
    ScriptedModel.say("done"),
  ])
  const machine = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory: volatileMemory(), model, tools, head: new VolatileHead() })
  machine.start(undefined, [{ kind: "text", text: "go" }])

  const running = machine.run(3)
  await tools.lateStarted
  tools.releaseLate()
  const result = await running

  assert.equal(result.halted, true)
  assert.equal(tools.committed, 1) // the sibling landed and committed — no settle failed it
  assert.equal(tools.abandoned, 0)
  const closure = new Graph(machine.memory).closure([result.head]).entries.filter((entry): entry is Block => entry instanceof Block)
  const landed = closure.filter((block) => block.body.kind === "result")
  assert.equal(landed.length, 2)
  assert.match(JSON.stringify(landed.map((block) => block.content)), /tool boundary failed/) // the broken slot answered its own fault
})

test("closed calls in one bundle fork concurrently and join by slot without hidden registers", { timeout: 1_000 }, async () => {
  const model = new ParallelFramesModel()
  const memory = volatileMemory()
  const fixture = NamespaceFixture.create(volatileMemory(), "root doctrine", { "child.md": [{ kind: "text", text: "child doctrine" }] })
  const machine = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model, tools: new Tools([]), head: new VolatileHead() })
  machine.start(fixture.export(), [{ kind: "text", text: "go" }])

  const run = await machine.run(8)

  assert.equal(run.halted, true)
  assert.equal(machine.projection().length, 1)
  assert.deepEqual([...model.arrivals].sort(), ["one", "three", "two"])
  const closure = new Graph(memory).closure([run.head]).entries.filter((entry): entry is Block => entry instanceof Block)
  const request = closure.find((block) => block.body.kind === "output" && callsOf(block.body.items).length === 3)
  assert.ok(request?.body.kind === "output")
  // the receipts: one per slot, in slot order, each naming its frame
  const receipts = closure.filter((block) => block.body.kind === "result" && block.body.call?.equals(request.address) === true)
  assert.deepEqual(receipts.map((block) => block.body.kind === "result" ? block.body.at ?? 0 : -1), [0, 1, 2])
  const frames = receipts.flatMap((block) => block.content.flatMap((part) => part.kind === "block" ? [part.block] : []))
  assert.equal(frames.length, 3)
  assert.deepEqual(frames.map((frame) => {
    const entry = memory.get(frame)
    return entry?.body.kind === "output" ? entry.body.items : undefined
  }), [
    [{ kind: "json", value: { fork: 0 } }],
    [{ kind: "json", value: { fork: 1 } }],
    [{ kind: "json", value: { fork: 2 } }],
  ])
  // Every return carries only the child head. Slot identity derives from the
  // frame on that head's primary lineage, whatever the arrival order.
  assert.deepEqual(frames.map((frame) => {
    const landed = returnFor(memory, closure, frame)
    const head = landed === undefined ? undefined : childHeadOf(landed)
    return head === undefined ? undefined : memory.get(head)?.content.find((held) => held.kind === "text")?.text
  }), ["one answer", "two answer", "three answer"])
})

test("diagnostics name every frame's drive: two children start, land their work, and complete under their own identities", async () => {
  const memory = volatileMemory()
  const fixture = NamespaceFixture.create(volatileMemory(), "root doctrine", { "child.md": [{ kind: "text", text: "child doctrine" }] })
  const log = new CaptureLog()
  const machine = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model: new LoggedForkToolsModel(), tools: new Tools([new Echo()]), head: new VolatileHead(), log })
  machine.start(fixture.export(), [{ kind: "text", text: "go" }])

  await machine.run(8)

  const named = (message: string) => log.events.filter((event) => event.message === message)
  const started = named("frame_started")
  const completed = named("frame_completed")
  assert.equal(started.length, 2)
  assert.equal(completed.length, 2)
  assert.equal(new Set(started.map((event) => (event.data as { frame: string }).frame)).size, 2)
  assert.equal(new Set(completed.map((event) => (event.data as { frame: string }).frame)).size, 2)
  assert.ok(named("join_landed").length >= 1) // the top bundle's last landing announced the join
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
  const stored = answered[0]?.content.find((block) => block.type === "tool_result")
  assert.ok(stored?.type === "tool_result")
  assert.match(stored.content, /stored #[0-9a-f]{12}/)
  assert.doesNotMatch(stored.content, /kept/)
  const echoed = answered[1]?.content.find((block) => block.type === "tool_result")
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
  const first = answered[0]?.content.find((block) => block.type === "tool_result")
  const second = answered[1]?.content.find((block) => block.type === "tool_result")
  assert.ok(first?.type === "tool_result" && second?.type === "tool_result")
  assert.equal(first.callId.endsWith(":0"), true)
  assert.match(first.content, /stored #[0-9a-f]{12}/)
  assert.equal(second.callId.endsWith(":1"), true)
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
  const declaration = memory.get(redeclared.tag)?.content.find((part) => part.kind === "json")
  assert.equal(declaration?.kind === "json" && typeof declaration.value === "object" && declaration.value !== null && !Array.isArray(declaration.value) && "base" in declaration.value, false)
  // the new namespace and system govern; the old conversation stays visible
  const context = second.context()
  assert.match(context.system.text, /new system/)
  assert.doesNotMatch(context.system.text, /old system/)
  assert.equal(context.messages.some((message) => JSON.stringify(message.content).includes("go")), true)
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
  let release: ((response: ModelResponse) => void) | undefined
  const waiting = new Promise<void>((resolve) => { entered = resolve })
  const model: Model = {
    respond: () => {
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
    respond: () => {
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
    respond: () => {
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

test("an interrupt tears nothing but a pass: concurrent slots keep landing on the lifetime and the join completes without receipts", { timeout: 2_000 }, async () => {
  const memory = volatileMemory()
  let release: (() => void) | undefined
  let entered: (() => void) | undefined
  const gate = new Promise<void>((resolve) => { entered = resolve })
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
    respond: () => {
      passes += 1
      return Promise.resolve(passes === 1 ? ScriptedModel.call("slow", {}) : ScriptedModel.say("done"))
    },
  }
  const machine = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model, tools: new Tools([slow]), head: new VolatileHead() })
  machine.start()
  const world = new World(machine, {})
  world.send([{ kind: "text", text: "go" }])
  await gate
  assert.equal(await world.interrupt(), true) // tears the resting run alone
  assert.equal(world.busy, false)
  release?.()
  for (let at = 0; at < 200 && passes < 2; at += 1) await new Promise((resolve) => setTimeout(resolve, 5))
  assert.equal(passes, 2)
  const line = world.lineage()
  assert.ok(line.some((block) => block.body.kind === "result" && JSON.stringify(block.content).includes("answered")))
  assert.doesNotMatch(JSON.stringify(line.map((block) => block.content)), /"interrupted"/)
  machine.stop()
})

test("a word over open slots is answered at once: the input lands, the pass runs, and the landings continue around it", { timeout: 2_000 }, async () => {
  const memory = volatileMemory()
  let release: (() => void) | undefined
  let entered: (() => void) | undefined
  const gate = new Promise<void>((resolve) => { entered = resolve })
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
    respond: () => {
      passes += 1
      if (passes === 1) return Promise.resolve(ScriptedModel.call("slow", {}))
      return Promise.resolve(ScriptedModel.say(passes === 2 ? "heard you" : "joined"))
    },
  }
  const machine = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model, tools: new Tools([slow]), head: new VolatileHead() })
  machine.start()
  const world = new World(machine, {})
  world.send([{ kind: "text", text: "go" }])
  await gate
  const address = world.send([{ kind: "text", text: "and save it" }])
  assert.ok(address !== undefined) // no staging: the word commits now and is answered now
  for (let at = 0; at < 200 && passes < 2; at += 1) await new Promise((resolve) => setTimeout(resolve, 5))
  assert.equal(passes, 2) // answered while the slot still runs
  release?.()
  for (let at = 0; at < 200 && passes < 3; at += 1) await new Promise((resolve) => setTimeout(resolve, 5))
  const line = world.lineage()
  const wordAt = line.findIndex((block) => block.body.kind === "input" && JSON.stringify(block.content).includes("and save it"))
  const landAt = line.findIndex((block) => block.body.kind === "result" && JSON.stringify(block.content).includes("answered"))
  assert.ok(wordAt >= 0 && landAt > wordAt) // the landing followed the word onto the one line
  machine.stop()
})

test("children live on the lifetime: an interrupt leaves them driving, and only machine.stop suspends them for the record", { timeout: 1_000 }, async () => {
  const memory = volatileMemory()
  const model = new NestedGateModel()
  const machine = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model, tools: new Tools([]), head: new VolatileHead() })
  machine.start(NamespaceFixture.create(volatileMemory(), "system").export())
  const world = new World(machine, {})

  world.send([{ kind: "text", text: "descend" }])
  await model.entered
  // the run rests on the open join; the interrupt tears the rest alone
  assert.equal(await world.interrupt(), true)
  assert.equal(world.busy, false)
  assert.ok(machine.projection().length > 1) // the children still drive
  const roots = machine.projection()
  machine.stop() // the lifetime tears the drives; durable frame entries remain retryable
  model.release()
  await new Promise((resolve) => setTimeout(resolve, 0))
  // A torn drive is not a response: receipts name frames no child head returns.
  const blocks = blocksAt(memory, roots)
  const entries = blocks.filter((block) => forkOf(block) !== undefined)
  assert.ok(entries.length >= 2) // the descent forked at least twice
  assert.ok(entries.every((entry) => returnFor(memory, blocks, entry.address) === undefined))
})

test("the durable frame entry owns restart: an unreturned frame retries from its entry, and a returned frame is never re-run", { timeout: 2_000 }, async () => {
  const memory = volatileMemory()
  const head = new VolatileHead()
  const fixture = NamespaceFixture.create(volatileMemory(), "root system", { "child.md": [{ kind: "text", text: "child system" }] })

  // BOOT A: the top forks alpha and beta and speaks over the receipts;
  // alpha returns at once and its return wakes a pass, beta records one
  // step and hangs; the host dies there.
  let betaEntered: (() => void) | undefined
  const betaGate = new Promise<void>((resolve) => { betaEntered = resolve })
  let betaPasses = 0
  let topLaunched = false
  const modelA: Model = {
    respond: (context) => {
      const argument = context.argument?.text ?? ""
      if (argument.includes("alpha")) return Promise.resolve(ScriptedModel.say("alpha done"))
      if (argument.includes("beta")) {
        betaPasses += 1
        if (betaPasses === 1) return Promise.resolve(ScriptedModel.call("store", { text: "beta step one" }))
        betaEntered?.()
        betaEntered = undefined
        return new Promise(() => undefined) // the power cut lands here
      }
      if (topLaunched) return Promise.resolve(ScriptedModel.say("holding"))
      topLaunched = true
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
  // wait until alpha's return LANDED and its wake pass committed — the
  // record then holds: receipts ×2, alpha's return, the woken words
  const settled = (): boolean => {
    if (memory.get(head.read() as Address)?.body.kind !== "output") return false
    return blocksAt(memory, [head.read() as Address]).some((held) => {
      if (held.body.kind !== "result") return false
      const childHead = childHeadOf(held)
      return childHead !== undefined && frameOf(memory, new Graph(memory), childHead) !== undefined
    })
  }
  for (let at = 0; at < 200 && !settled(); at += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  machineA.stop()
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.ok(settled()) // alpha returned and the machine spoke; beta's frame entry stands unreturned

  // BOOT B over the same record: the kick re-adopts exactly the
  // receipt-named frame entry for which no child head returned. The orphan child tip has no
  // durable authority, so beta retries from its entry; alpha never re-runs.
  const bArguments: string[] = []
  let betaWindow: ModelRequest | undefined
  const modelB: Model = {
    respond: (context) => {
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

  assert.deepEqual(bArguments, ["beta task", "top"]) // alpha never re-ran; beta's return woke exactly one pass
  assert.doesNotMatch(JSON.stringify(betaWindow?.messages ?? []), /beta step one/)
  const line = worldB.lineage()
  const request = line.find((block) => block.body.kind === "output" && callsOf(block.body.items).length === 2)
  assert.ok(request)
  const receipts = line.filter((block) => block.body.kind === "result" && block.body.call?.equals(request.address) === true)
  assert.deepEqual(receipts.map((block) => block.body.kind === "result" ? block.body.at ?? 0 : -1), [0, 1])
  // both frames' returns stand on the line, each carrying its child head
  const returns = line.filter((block) => childHeadOf(block) !== undefined)
  assert.equal(returns.length, 2)
  assert.doesNotMatch(JSON.stringify(returns.map((block) => block.content)), /"interrupted"/)
  machineB.stop()
})

test("CALL is only receipt plus late return: the parent stays writable, and the child head wakes one parent step", { timeout: 2_000 }, async () => {
  const memory = volatileMemory()
  const fixture = NamespaceFixture.create(volatileMemory(), "root system", { "child.md": [{ kind: "text", text: "child system" }] })
  let releaseChild: ((response: ModelResponse) => void) | undefined
  const rootContexts: ModelRequest[] = []
  let rootPasses = 0
  const model: Model = {
    respond: (context) => {
      const argument = context.argument?.text ?? ""
      if (argument === "child") return new Promise((resolve) => { releaseChild = resolve })
      rootContexts.push(context)
      rootPasses += 1
      if (rootPasses === 1) return Promise.resolve(ScriptedModel.call("call", { system: "child.md", base: "head", argument: "child" }))
      return Promise.resolve(ScriptedModel.say(`parent step ${rootPasses}`))
    },
  }
  const machine = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model, tools: new Tools([]), head: new VolatileHead() })
  machine.start(fixture.export())
  const world = new World(machine, {})
  world.send([{ kind: "text", text: "orchestrate" }])
  for (let at = 0; at < 200 && rootPasses < 2; at += 1) await new Promise((resolve) => setTimeout(resolve, 5))
  assert.equal(rootPasses, 2) // the receipt let the parent continue before the child finished
  const line = () => world.lineage()
  const request = line().find((block) => block.body.kind === "output" && callsOf(block.body.items)[0]?.tool === "call")
  assert.ok(request !== undefined)
  const receipt = line().find((block) => block.body.kind === "result" && block.body.call?.equals(request.address) === true)
  const named = receipt?.content.find((part) => part.kind === "block")
  assert.ok(named?.kind === "block")
  const frame = named.block
  assert.equal(returnFor(memory, line(), frame), undefined)
  const receiptWire = wireMessages(rootContexts[1] as Context)
  assert.equal(receiptWire.filter((message) => message["role"] === "tool").length, 1)

  const operator = world.send([{ kind: "text", text: "operator update while the frames run" }])
  for (let at = 0; at < 200 && rootPasses < 3; at += 1) await new Promise((resolve) => setTimeout(resolve, 5))
  assert.equal(rootPasses, 3) // an ordinary word still runs the parent

  releaseChild?.(ScriptedModel.say("child output"))
  for (let at = 0; at < 200 && rootPasses < 4; at += 1) await new Promise((resolve) => setTimeout(resolve, 5))
  assert.equal(rootPasses, 4) // the late return itself woke exactly one parent step
  const returnWire = wireMessages(rootContexts[3] as Context)
  const delivered = returnWire.filter((message) => message["role"] === "user").at(-1)
  assert.match(String(delivered?.["content"]), /frame #.* returned head #.*/)
  // THE RETURN'S WORDS: the child's final words ride the return beside the handle
  assert.match(String(delivered?.["content"]), /returned head #[0-9a-f]+\nchild output/)

  const returned = returnFor(memory, line(), frame)
  assert.ok(returned?.body.kind === "result")
  assert.equal(returned.body.call, undefined)
  assert.equal(returned.parents.length, 2)
  const childHead = childHeadOf(returned)
  const value = childHead === undefined ? undefined : memory.get(childHead)
  const text = value?.content.find((part) => part.kind === "text")
  assert.equal(text?.kind === "text" ? text.text : undefined, "child output")
  const operatorAt = line().findIndex((block) => block.address.equals(operator))
  const returnAt = line().findIndex((block) => block.address.equals(returned.address))
  assert.ok(operatorAt >= 0 && returnAt > operatorAt)
  machine.stop()
})

test("THE LOADER IS A ROUTINE: a skill runs by its entry path, the Tree named in the path binds its labels beside the seed, a section calls a sibling by label, and a bare Tree as system is refused with its labels", { timeout: 4_000 }, async () => {
  const memory = volatileMemory()
  const fixture = NamespaceFixture.create(volatileMemory(), "root system", { "research.md": [{ kind: "text", text: "seed research" }] })
  const entry = memory.append(BlockDraft.data([{ kind: "text", text: "the skill's own entry: call search.md" }]))
  const section = memory.append(BlockDraft.data([{ kind: "text", text: "the search section" }]))
  const skill = new Tree([{ label: "SKILL.md", address: entry }, { label: "search.md", address: section }]).write(memory)
  const word = `#${skill.digest.slice(0, 12)}`
  const systems: string[] = []
  let skillPasses = 0
  const model: Model = {
    respond: (context) => {
      systems.push(context.system.text)
      if (context.system.text.startsWith("the skill's own entry")) {
        skillPasses += 1
        return Promise.resolve(skillPasses === 1 ? ScriptedModel.call("call", { system: "search.md", argument: "find it" }) : ScriptedModel.say("skill done"))
      }
      if (context.system.text.startsWith("the search section")) return Promise.resolve(ScriptedModel.say("found"))
      if (systems.length === 1) return Promise.resolve(ScriptedModel.call("call", { system: `${word}/SKILL.md`, argument: "run the skill" }))
      if (systems.filter((text) => text.startsWith("root system")).length === 2) return Promise.resolve(ScriptedModel.call("call", { system: `${word}/search.md`, argument: "straight to the section" }))
      return Promise.resolve(ScriptedModel.say("done"))
    },
  }
  const machine = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model, tools: new Tools([]), head: new VolatileHead() })
  machine.start(fixture.export(), [{ kind: "text", text: "go" }, { kind: "block", block: skill }])
  const run = await machine.run(12)
  assert.equal(run.halted, true)
  const skillWindow = systems.find((text) => text.startsWith("the skill's own entry"))
  assert.ok(skillWindow !== undefined, "the entry became the child's system")
  // the Tree named in the path stands bound beside the seed's routines
  assert.match(skillWindow, /\ntree #[0-9a-f]{12}\nSKILL\.md #[0-9a-f]{12} · data\nsearch\.md #[0-9a-f]{12} · data/)
  assert.match(skillWindow, /namespace entries\n[^]*research\.md #[0-9a-f]{12}/)
  // a section called by label from inside, and by path from outside
  assert.equal(systems.filter((text) => text.startsWith("the search section")).length, 2)
  machine.stop()

  // a bare Tree as the system is refused with its labels: the entry is the teaching's to name, not the compiler's
  const refusing = new ScriptedModel([ScriptedModel.call("call", { system: word, argument: "run it" }), ScriptedModel.say("saw the refusal")])
  const again = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model: refusing, tools: new Tools([]), head: new VolatileHead() })
  again.start(fixture.export(), [{ kind: "text", text: "go" }, { kind: "block", block: skill }])
  const refused = await again.run(2)
  assert.equal(refused.halted, true)
  const faults = new Graph(again.memory).closure([refused.head]).entries.filter((held): held is Block => held instanceof Block && held.body.kind === "result")
  assert.ok(faults.some((block) => /names a Tree, not a text: name its entry as #[0-9a-f]{12}\/<label> — its labels are SKILL\.md, search\.md/.test(JSON.stringify(block.content))))
})

test("THE LIVE LINE: a session the record says is alive stands beside the registers by name and command, and leaves the line at its recorded death", { timeout: 4_000 }, async () => {
  const memory = volatileMemory()
  const fixture = NamespaceFixture.create(volatileMemory(), "root system", {})
  const process = `process:${"c".repeat(64)}:0`
  const spawnLike: Tool = {
    definition: { name: "spawn", description: "launch", parameters: { type: "object" } },
    invoke: () => Promise.resolve([{ kind: "json", value: { ok: true, process, state: "running", launch: { kind: "command", command: `python3 -u app.py --port 8000 #${"d".repeat(64)} and a very long tail that the line cuts` } } }]),
  }
  const stopLike: Tool = {
    definition: { name: "stop", description: "end", parameters: { type: "object" } },
    invoke: () => Promise.resolve([{ kind: "json", value: { ok: true, process, terminal: "exit" } }]),
  }
  const systems: string[] = []
  const tails: string[] = []
  const model: Model = {
    respond: (context) => {
      systems.push(context.system.text)
      const tail = context.messages.at(-1)?.content.findLast((part) => part.type === "text" || part.type === "tool_result")
      tails.push(tail?.type === "text" ? tail.text : tail?.type === "tool_result" ? tail.content : "")
      if (systems.length === 1) return Promise.resolve(ScriptedModel.call("spawn", { command: "python3 -u app.py" }))
      if (systems.length === 2) return Promise.resolve(ScriptedModel.call("stop", { process }))
      return Promise.resolve(ScriptedModel.say("done"))
    },
  }
  const machine = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model, tools: new Tools([spawnLike, stopLike]), head: new VolatileHead() })
  machine.start(fixture.export())
  const world = new World(machine, {})
  world.send([{ kind: "text", text: "serve" }])
  for (let at = 0; at < 400 && systems.length < 3; at += 1) await new Promise((resolve) => setTimeout(resolve, 5))
  assert.equal(systems.length, 3)
  // THE STATE RIDES THE TAIL: the live line rides the newest message, never the system prefix the cache keeps
  assert.doesNotMatch(systems.join("\n"), /live sessions/)
  assert.doesNotMatch(tails[0] ?? "", /live sessions/)
  const line = (tails[1] ?? "").split("\n").find((held) => held.startsWith("[live sessions"))
  assert.equal(line, `[live sessions 1: ${process} (python3 -u app.py --port 8000 #program and a ver…)]`)
  assert.doesNotMatch(tails[2] ?? "", /live sessions/)
  machine.stop()
})

test("a frame's halt over its own forks is a wait: the child returns only after its grandchild lands, and its head contains its LAST words, never the waiting ones", { timeout: 2_000 }, async () => {
  const memory = volatileMemory()
  const fixture = NamespaceFixture.create(volatileMemory(), "root system", { "child.md": [{ kind: "text", text: "child system" }] })
  const launched = new Set<string>()
  const model: Model = {
    respond: (context) => {
      const argument = context.argument?.text ?? "root"
      if (argument.includes("depth 2")) return Promise.resolve(ScriptedModel.say("b done"))
      if (!launched.has(argument)) {
        launched.add(argument)
        const depth = argument.includes("depth 1") ? "depth 2" : "depth 1"
        return Promise.resolve(ScriptedModel.call("call", { system: "child.md", base: "head", argument: depth }))
      }
      return Promise.resolve(ScriptedModel.say(argument.includes("depth 1") ? "a done" : "top done"))
    },
  }
  const machine = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model, tools: new Tools([]), head: new VolatileHead() })
  machine.start(fixture.export(), [{ kind: "text", text: "descend" }])
  const run = await machine.run(16)
  assert.equal(run.halted, true)
  assert.equal(machine.projection().length, 1)
  const blocks = blocksAt(memory, machine.projection())
  const entries = blocks.filter((block) => forkOf(block) !== undefined)
  assert.equal(entries.length, 2)
  for (const entry of entries) {
    const landed = returnFor(memory, blocks, entry.address)
    assert.ok(landed !== undefined) // every fork returned
  }
  // the middle frame's return carries its LAST words: the waiting pass
  // ("a done" came only after the grandchild's return woke it) — the
  // waiting halt never returned the frame early
  const values = blocks.filter((block) => block.body.kind === "output" && block.provenance === "model")
    .map((block) => block.body.kind === "output" ? block.content.find((part) => part.kind === "text") : undefined)
    .flatMap((part) => part?.kind === "text" ? [part.text] : [])
  assert.ok(values.includes("a done") && values.includes("b done") && values.includes("top done"))
  const middle = entries.flatMap((entry) => {
    const returned = returnFor(memory, blocks, entry.address)
    return returned === undefined ? [] : [returned]
  })
    .flatMap((block) => block.content.flatMap((part) => part.kind === "block" ? [memory.get(part.block)] : []))
    .flatMap((value) => value?.content.find((part) => part.kind === "text")?.kind === "text" ? [value.content.find((part) => part.kind === "text")] : [])
  assert.ok(middle.some((part) => part?.kind === "text" && part.text === "a done"))
  machine.stop()
})

test("a grandchild running concurrently parks its waiting parent once, then its late return resumes that exact frame without a false watchdog", { timeout: 2_000 }, async () => {
  const memory = volatileMemory()
  const fixture = NamespaceFixture.create(volatileMemory(), "root system", { "child.md": [{ kind: "text", text: "child system" }] })
  let releaseInner: ((response: ModelResponse) => void) | undefined
  let innerEntered: (() => void) | undefined
  const entered = new Promise<void>((resolve) => { innerEntered = resolve })
  let rootPasses = 0
  let outerPasses = 0
  const model: Model = {
    respond: (context) => {
      const argument = context.argument?.text ?? ""
      if (argument === "inner") {
        innerEntered?.()
        innerEntered = undefined
        return new Promise((resolve) => { releaseInner = resolve })
      }
      if (argument === "outer") {
        outerPasses += 1
        if (outerPasses === 1) return Promise.resolve(ScriptedModel.call("call", { system: "child.md", base: "head", argument: "inner" }))
        return Promise.resolve(ScriptedModel.say(outerPasses === 2 ? "outer waiting" : "outer done"))
      }
      rootPasses += 1
      if (rootPasses === 1) return Promise.resolve(ScriptedModel.call("call", { system: "child.md", base: "head", argument: "outer" }))
      return Promise.resolve(ScriptedModel.say(rootPasses === 2 ? "root waiting" : "root joined"))
    },
  }
  const machine = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model, tools: new Tools([]), head: new VolatileHead() })
  machine.start(fixture.export())

  const running = machine.run(8)
  await entered
  for (let at = 0; at < 200 && outerPasses < 2; at += 1) await new Promise((resolve) => setTimeout(resolve, 5))
  assert.equal(outerPasses, 2)
  await new Promise<void>((resolve) => setImmediate(resolve))
  const beforeReturn = blocksAt(memory, machine.projection())
  assert.equal(beforeReturn.some((block) => block.body.kind === "output" && block.body.status === "watchdog"), false)

  releaseInner?.(ScriptedModel.say("inner done"))
  const result = await running

  assert.equal(result.halted, true)
  assert.equal(outerPasses, 3)
  assert.equal(rootPasses, 3)
  assert.equal(machine.projection().length, 1)
  const blocks = blocksAt(memory, machine.projection())
  const entries = blocks.filter((block) => forkOf(block) !== undefined)
  assert.equal(entries.length, 2)
  assert.ok(entries.every((entry) => returnFor(memory, blocks, entry.address) !== undefined))
  assert.equal(blocks.some((block) => block.body.kind === "output" && block.body.status === "watchdog"), false)
  const graph = new Graph(memory)
  const outerEntry = entries.find((entry) => {
    const lead = entry.parents[0]
    return lead !== undefined && !entries.some((other) => !other.address.equals(entry.address) && graph.reachable(lead, other.address))
  })
  assert.ok(outerEntry !== undefined)
  const outerReturn = returnFor(memory, blocks, outerEntry.address)
  const returned = outerReturn?.content.find((part) => part.kind === "block")
  const value = returned?.kind === "block" ? memory.get(returned.block) : undefined
  const words = value?.content.find((part) => part.kind === "text")
  assert.equal(words?.kind === "text" ? words.text : undefined, "outer done")
  machine.stop()
})

test("a grandchild return arriving during its parent's model pass lands after that cycle and cannot be lost by the wait", { timeout: 2_000 }, async () => {
  const memory = volatileMemory()
  const fixture = NamespaceFixture.create(volatileMemory(), "root system", { "child.md": [{ kind: "text", text: "child system" }] })
  let releaseInner: ((response: ModelResponse) => void) | undefined
  let releaseOuterPass: ((response: ModelResponse) => void) | undefined
  let outerPassEntered: (() => void) | undefined
  const entered = new Promise<void>((resolve) => { outerPassEntered = resolve })
  let rootPasses = 0
  let outerPasses = 0
  const model: Model = {
    respond: (context) => {
      const argument = context.argument?.text ?? ""
      if (argument === "inner") return new Promise((resolve) => { releaseInner = resolve })
      if (argument === "outer") {
        outerPasses += 1
        if (outerPasses === 1) return Promise.resolve(ScriptedModel.call("call", { system: "child.md", base: "head", argument: "inner" }))
        if (outerPasses === 2) {
          outerPassEntered?.()
          outerPassEntered = undefined
          return new Promise((resolve) => { releaseOuterPass = resolve })
        }
        return Promise.resolve(ScriptedModel.say("outer done"))
      }
      rootPasses += 1
      if (rootPasses === 1) return Promise.resolve(ScriptedModel.call("call", { system: "child.md", base: "head", argument: "outer" }))
      return Promise.resolve(ScriptedModel.say(rootPasses === 2 ? "root waiting" : "root joined"))
    },
  }
  const machine = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model, tools: new Tools([]), head: new VolatileHead() })
  machine.start(fixture.export())

  const running = machine.run(10)
  await entered
  releaseInner?.(ScriptedModel.say("inner done"))
  await new Promise<void>((resolve) => setImmediate(resolve))
  releaseOuterPass?.(ScriptedModel.say("outer waiting"))
  const result = await running

  assert.equal(result.halted, true)
  assert.equal(outerPasses, 3)
  assert.equal(rootPasses, 3)
  const graph = new Graph(memory)
  const blocks = blocksAt(memory, machine.projection())
  const entries = blocks.filter((block) => forkOf(block) !== undefined)
  const outer = entries.find((entry) => {
    const lead = entry.parents[0]
    return lead !== undefined && !entries.some((other) => !other.address.equals(entry.address) && graph.reachable(lead, other.address))
  })
  assert.ok(outer !== undefined)
  const inner = entries.find((entry) => entry.parents[0] !== undefined && graph.reachable(entry.parents[0], outer.address))
  assert.ok(inner !== undefined)
  const innerReturn = returnFor(memory, blocks, inner.address)
  const outerReturn = returnFor(memory, blocks, outer.address)
  const outerValue = outerReturn?.content.find((part) => part.kind === "block")
  assert.ok(innerReturn !== undefined && outerValue?.kind === "block")
  assert.equal(graph.reachable(outerValue.block, innerReturn.address), true)
  machine.stop()
})

test("a frame's patience wall is cumulative across concurrent tool landings instead of refreshing on every wake", { timeout: 2_000 }, async () => {
  const memory = volatileMemory()
  const fixture = NamespaceFixture.create(volatileMemory(), "root system", { "child.md": [{ kind: "text", text: "child system" }] })
  let starts = 0
  let release: (() => void) | undefined
  const gate: Tool = {
    definition: { name: "gate", description: "answer after release", parameters: { type: "object", properties: {}, additionalProperties: false } },
    invoke: () => new Promise((resolve) => {
      starts += 1
      release = () => resolve([{ kind: "json", value: { ok: true, starts } }])
    }),
  }
  let rootPasses = 0
  let outerPasses = 0
  const model: Model = {
    respond: (context) => {
      if (context.argument?.text === "outer") {
        outerPasses += 1
        return Promise.resolve(outerPasses <= 3 ? ScriptedModel.call("gate", {}) : ScriptedModel.say("unbounded"))
      }
      rootPasses += 1
      if (rootPasses === 1) return Promise.resolve(ScriptedModel.call("call", { system: "child.md", base: "head", argument: "outer" }))
      return Promise.resolve(ScriptedModel.say(rootPasses === 2 ? "root waiting" : "root joined"))
    },
  }
  const machine = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model, tools: new Tools([gate]), head: new VolatileHead() })
  machine.start(fixture.export())

  const running = machine.run(3)
  for (let expected = 1; expected <= 3; expected += 1) {
    for (let at = 0; at < 200 && starts < expected; at += 1) await new Promise((resolve) => setTimeout(resolve, 5))
    assert.equal(starts, expected)
    release?.()
  }
  const result = await running

  assert.equal(result.halted, true)
  // THE RETURN CYCLE: the wall stood after three tool cycles, its word asked
  // for the return, and the fourth output — call-free — is the frame's value
  assert.equal(outerPasses, 4)
  assert.equal(rootPasses, 3)
  const blocks = blocksAt(memory, machine.projection())
  const entry = blocks.find((block) => forkOf(block) !== undefined)
  assert.ok(entry !== undefined)
  const returned = returnFor(memory, blocks, entry.address)
  const part = returned?.content.find((held) => held.kind === "block")
  const value = part?.kind === "block" ? memory.get(part.block) : undefined
  assert.equal(value?.body.kind === "output" ? value.body.status : undefined, "completed")
  assert.deepEqual(value?.content, [{ kind: "text", text: "unbounded" }])
  const word = value === undefined ? undefined : memory.get(value.parents[0] as Address)
  assert.equal(word?.body.kind === "output" ? word.body.status : undefined, "watchdog")
  assert.deepEqual(word?.content, [{ kind: "json", value: { error: "watchdog", exhausted: "steps", spent: 3, budget: 3 } }])
  machine.stop()
})

test("landings are quiet and the LAST one wakes: results land by arrival with slot identity and no pass runs between them", { timeout: 2_000 }, async () => {
  const memory = volatileMemory()
  const releases = new Map<string, () => void>()
  const entered: string[] = []
  const probe = (name: string): Tool => ({
    definition: { name, description: "answers when released", parameters: { type: "object", properties: {}, additionalProperties: false } },
    invoke: () => new Promise((resolve) => {
      entered.push(name)
      releases.set(name, () => resolve([{ kind: "json", value: { ok: true, name } }]))
    }),
  })
  let passes = 0
  const model: Model = {
    respond: () => {
      passes += 1
      return Promise.resolve(passes === 1 ? ScriptedModel.bundle({ tool: "alpha", args: {} }, { tool: "beta", args: {} }) : ScriptedModel.say("woken"))
    },
  }
  const machine = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model, tools: new Tools([probe("alpha"), probe("beta")]), head: new VolatileHead() })
  machine.start()
  const world = new World(machine, {})
  world.send([{ kind: "text", text: "go" }])
  for (let at = 0; at < 200 && entered.length < 2; at += 1) await new Promise((resolve) => setTimeout(resolve, 5))

  releases.get("beta")?.() // the second slot answers FIRST
  for (let at = 0; at < 200 && !world.lineage().some((block) => block.body.kind === "result"); at += 1) await new Promise((resolve) => setTimeout(resolve, 5))
  assert.equal(passes, 1) // the landing was quiet: no pass ran on a half-answered bundle

  releases.get("alpha")?.() // the last landing wakes
  for (let at = 0; at < 200 && passes < 2; at += 1) await new Promise((resolve) => setTimeout(resolve, 5))
  assert.equal(passes, 2)

  const line = world.lineage()
  const landed = line.filter((block) => block.body.kind === "result")
  // arrival order on the line, slot identity on the record
  assert.deepEqual(landed.map((block) => block.body.kind === "result" ? block.body.at ?? 0 : -1), [1, 0])
  assert.match(JSON.stringify(landed[0]?.content), /beta/)
  assert.match(JSON.stringify(landed[1]?.content), /alpha/)
  machine.stop()
})

test("a request buried under an answered word rests like a trailing one: mid-join landings stay quiet and only the join wakes — never a narrated pass per landing", { timeout: 2_000 }, async () => {
  const memory = volatileMemory()
  const releases = new Map<string, () => void>()
  const entered: string[] = []
  const probe = (name: string): Tool => ({
    definition: { name, description: "answers when released", parameters: { type: "object", properties: {}, additionalProperties: false } },
    invoke: () => new Promise((resolve) => {
      entered.push(name)
      releases.set(name, () => resolve([{ kind: "json", value: { ok: true, name } }]))
    }),
  })
  let passes = 0
  const model: Model = {
    respond: () => {
      passes += 1
      if (passes === 1) return Promise.resolve(ScriptedModel.bundle({ tool: "alpha", args: {} }, { tool: "beta", args: {} }))
      return Promise.resolve(ScriptedModel.say(passes === 2 ? "heard you" : "joined"))
    },
  }
  const machine = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model, tools: new Tools([probe("alpha"), probe("beta")]), head: new VolatileHead() })
  machine.start()
  const world = new World(machine, {})
  world.send([{ kind: "text", text: "go" }])
  for (let at = 0; at < 200 && entered.length < 2; at += 1) await new Promise((resolve) => setTimeout(resolve, 5))

  world.send([{ kind: "text", text: "then save the report" }]) // the word buries the request under its answer
  for (let at = 0; at < 200 && passes < 2; at += 1) await new Promise((resolve) => setTimeout(resolve, 5))
  assert.equal(passes, 2)

  releases.get("beta")?.() // a mid-join landing under the burial
  for (let at = 0; at < 200 && !world.lineage().some((block) => block.body.kind === "result"); at += 1) await new Promise((resolve) => setTimeout(resolve, 5))
  await new Promise((resolve) => setTimeout(resolve, 25))
  assert.equal(passes, 2) // quiet: no pass narrated the arrival

  releases.get("alpha")?.() // the join wakes exactly one pass
  for (let at = 0; at < 200 && passes < 3; at += 1) await new Promise((resolve) => setTimeout(resolve, 5))
  assert.equal(passes, 3)
  const landed = world.lineage().filter((block) => block.body.kind === "result")
  assert.equal(landed.length, 2)
  machine.stop()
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
  assert.equal(terminal?.body.kind === "output" ? terminal.body.status : undefined, "incomplete")
  assert.deepEqual(terminal?.body.kind === "output" ? terminal.content : undefined, [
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
  assert.equal(terminal?.body.kind === "output" ? terminal.body.status : undefined, "incomplete")
  assert.match(JSON.stringify(terminal?.content), /context_overflow/)
})

test("an output continuation survives the record and replays on the last assistant message", async () => {
  const reasoning: Json = [{ type: "reasoning.text", text: "prior thinking", signature: "sig", format: "anthropic-claude-v1" }]
  const memory = volatileMemory()
  const model = new ScriptedModel([{ status: "completed", output: [{ type: "text", text: "done" }], continuation: reasoning }])
  const machine = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model, tools: new Tools([]), head: new VolatileHead() })
  machine.start(undefined, [{ kind: "text", text: "go" }])

  const run = await machine.run(1)

  const closure = new Graph(memory).closure([run.head]).entries.filter((entry): entry is Block => entry instanceof Block)
  const output = closure.find((block) => block.body.kind === "output")
  assert.ok(output?.body.kind === "output")
  assert.deepEqual(output.body.continuation, reasoning)
  const wire = wireMessages(machine.context())
  const assistant = wire.filter((message) => message["role"] === "assistant").at(-1)
  assert.deepEqual(assistant?.["reasoning_details"], reasoning)
})

test("a direct run superseded by a queued process word follows the queue instead of failing", { timeout: 2_000 }, async () => {
  class GateModel implements Model {
    readonly #waiting: ((response: ModelResponse) => void)[] = []
    respond(): Promise<ModelResponse> {
      return new Promise((resolve) => this.#waiting.push(resolve))
    }
    release(text: string): void {
      this.#waiting.shift()?.(ScriptedModel.say(text))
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
    respond(context: Context): Promise<ModelResponse> {
      contexts.push(context)
      if (contexts.length === 1) {
        world?.notice([{ kind: "text", text: "the monitor speaks mid-pass" }], "monitor")
        return Promise.resolve(ScriptedModel.call("echo", { value: 1 }))
      }
      return Promise.resolve(ScriptedModel.say("done"))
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

test("a crossed step-budget boundary becomes one durable monitor input before the next cycle", async () => {
  const memory = volatileMemory()
  const contexts: Context[] = []
  let passes = 0
  const model: Model = {
    respond(context: Context): Promise<ModelResponse> {
      contexts.push(context)
      passes += 1
      if (passes <= 2) return Promise.resolve(ScriptedModel.call("store", storeText(`step ${passes}`)))
      return Promise.resolve(ScriptedModel.say("done"))
    },
  }
  const machine = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model, tools: new Tools([]), head: new VolatileHead() })
  machine.start(undefined, [{ kind: "text", text: "go" }])
  const world = new World(machine, { maxSteps: 4 })

  const result = await world.run()

  assert.equal(result.halted, true)
  assert.match(JSON.stringify(contexts[2]?.messages), /2 model steps remain/)
  const lineage = world.lineage()
  const notices = lineage.filter((block) => block.body.kind === "input" && block.provenance === "monitor")
  assert.equal(notices.length, 1)
  const notice = notices[0]
  assert.ok(notice !== undefined)
  assert.deepEqual(notice.content.find((part) => part.kind === "json"), {
    kind: "json",
    value: { monitor: "steps", phase: "convergence", spent_steps: 2, remaining_steps: 2, budget_steps: 4 },
  })
  const noticeAt = lineage.findIndex((block) => block.address.equals(notice.address))
  const finalAt = lineage.findIndex((block) => block.body.kind === "output" && block.content.some((part) => part.kind === "text" && part.text === "done"))
  assert.ok(noticeAt >= 0 && noticeAt < finalAt, "the budget observation must stand before the cycle it governs")
})

test("a terminal cycle does not append a step-budget observation", async () => {
  const memory = volatileMemory()
  const machine = new Machine({
    machineId: "test",
    limits: MACHINE_LIMITS,
    memory,
    model: new ScriptedModel([ScriptedModel.say("done")]),
    tools: new Tools([]),
    head: new VolatileHead(),
  })
  machine.start(undefined, [{ kind: "text", text: "go" }])
  const world = new World(machine, { maxSteps: 2 })

  const result = await world.run()

  assert.equal(result.halted, true)
  assert.equal(
    world.lineage().filter((block) => block.body.kind === "input" && block.provenance === "monitor").length,
    0,
  )
})

test("a process notice during an active pass is staged and lands when the pass yields", { timeout: 2_000 }, async () => {
  class GateModel implements Model {
    readonly #waiting: ((response: ModelResponse) => void)[] = []
    respond(): Promise<ModelResponse> {
      return new Promise((resolve) => this.#waiting.push(resolve))
    }
    release(text: string): void {
      this.#waiting.shift()?.(ScriptedModel.say(text))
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
      quiet: () => true,
      views: () => [],
      route: () => undefined,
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

test("the operator's model selection redeclares the standing line and the selected assembly restores", async () => {
  const memory = volatileMemory()
  const root = new VolatileHead()
  const first = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model: new ScriptedModel([]), modelName: "one", tools: new Tools([]), head: root })
  const namespace = NamespaceFixture.create(volatileMemory(), "system")
  first.start(namespace.export())
  first.input([{ kind: "text", text: "go" }])
  const standing = first.registers
  // a selection lands at once on a machine between cycles — over the queued
  // word, before the pass that answers it, which then runs under the new organ
  const selected = first.select({ modelName: "two", model: new ScriptedModel([ScriptedModel.say("again")]), limits: MACHINE_LIMITS })
  // one fresh declaration on the standing line, parents[0] the prior head; the window ground survives
  assert.notEqual(selected.tag.value, standing.tag.value)
  assert.equal(selected.head.value, selected.tag.value)
  assert.equal(memory.get(selected.tag)?.parents[0]?.value, standing.head.value)
  assert.equal(selected.base.value, standing.base.value)
  const declaration = memory.get(selected.tag)?.content.find((part) => part.kind === "json")
  assert.equal(declaration?.kind === "json" && CanonicalCodec.isRecord(declaration.value) ? declaration.value["model"] : undefined, "two")
  assert.equal(first.modelName, "two")
  // the queued word is answered under the new organ
  await first.run(1)
  const context = first.context()
  assert.equal(context.messages.some((message) => JSON.stringify(message.content).includes("go")), true)
  assert.equal(context.messages.some((message) => JSON.stringify(message.content).includes("again")), true)
  first.stop()
  // a restart under the selected assembly reconciles to nothing; the former one refuses
  const restored = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model: new ScriptedModel([]), modelName: "two", tools: new Tools([]), head: root })
  assert.equal(restored.start(namespace.export()).tag.value, selected.tag.value)
  restored.stop()
  const stale = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model: new ScriptedModel([]), modelName: "one", tools: new Tools([]), head: root })
  assert.throws(() => stale.start(), /requires model two/)
})

test("the operator's reseed redeclares a running machine's line under the grown namespace, and the same seed reseeds to nothing", async () => {
  const memory = volatileMemory()
  const root = new VolatileHead()
  const machine = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model: new ScriptedModel([ScriptedModel.say("again")]), tools: new Tools([]), head: root })
  const seed = NamespaceFixture.create(volatileMemory(), "system")
  machine.start(seed.export())
  machine.input([{ kind: "text", text: "go" }])
  const standing = machine.registers
  // the seed grew: a package Tree bound under a label beside system.md
  const grown = NamespaceFixture.create(volatileMemory(), "system", { "brainstorming/SKILL.md": [{ kind: "text", text: "# brainstorming" }] })
  const reseeded = machine.reseed(grown.export())
  assert.notEqual(reseeded.tag.value, standing.tag.value)
  assert.equal(reseeded.head.value, reseeded.tag.value)
  assert.equal(memory.get(reseeded.tag)?.parents[0]?.value, standing.head.value)
  assert.equal(reseeded.base.value, standing.base.value)
  const declaration = memory.get(reseeded.tag)?.content.find((part) => part.kind === "json")
  assert.equal(declaration?.kind === "json" && CanonicalCodec.isRecord(declaration.value) ? declaration.value["namespace"] : undefined, grown.namespace.value)
  // the queued word survives and is answered under the grown namespace
  await machine.run(1)
  assert.equal(machine.context().messages.some((message) => JSON.stringify(message.content).includes("again")), true)
  // the same seed again reseeds to nothing
  assert.equal(machine.reseed(grown.export()).tag.value, reseeded.tag.value)
  machine.stop()
  // and the next power-on under that seed reconciles to nothing
  const restored = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model: new ScriptedModel([]), tools: new Tools([]), head: root })
  assert.equal(restored.start(grown.export()).tag.value, reseeded.tag.value)
  restored.stop()
})

/** A tool that answers only when released, counting its invocations. */
class GatedTool implements Tool {
  readonly definition: ToolDefinition = { name: "slow", description: "Answer when released.", parameters: { type: "object" } }
  invocations = 0
  #release: ((content: Content) => void) | undefined

  invoke(): Promise<Content> {
    this.invocations += 1
    return new Promise((resolve) => { this.#release = resolve })
  }

  release(): void {
    this.#release?.([{ kind: "json", value: { ok: true } }])
  }
}

/** A port that ignores the signal and answers only when released — the
 * late answer of a closed owner, with its commit and abandon counted. */
class LateTools implements ToolPort {
  readonly definitions: readonly ToolDefinition[] = [{ name: "late", description: "Answer late.", parameters: { type: "object" } }]
  invocations = 0
  committed = 0
  abandoned = 0
  readonly #releases: Array<() => void> = []

  answer(): Promise<ToolAnswerPort> {
    this.invocations += 1
    return new Promise((resolve) => {
      this.#releases.push(() => resolve({
        content: [{ kind: "json", value: { ok: true } }],
        commit: () => { this.committed += 1 },
        abandon: () => { this.abandoned += 1 },
      }))
    })
  }

  /** Release one invocation's answer — the newest by default. */
  release(at = this.#releases.length - 1): void {
    this.#releases[at]?.()
  }
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5))
const until = async (holds: () => boolean): Promise<void> => {
  for (let at = 0; at < 300 && !holds(); at += 1) await tick()
  assert.equal(holds(), true)
}
const entriesOf = (memory: ReturnType<typeof volatileMemory>, machine: Machine): readonly Block[] =>
  blocksAt(memory, machine.projection()).filter((block) => forkOf(block) !== undefined)

test("an open frame is a fact of the record: a machine whose window cannot compile still owes it", { timeout: 2_000 }, async () => {
  const memory = volatileMemory()
  const root = new VolatileHead()
  const fixture = NamespaceFixture.create(volatileMemory(), "root system", { "child.md": [{ kind: "text", text: "child system" }] })
  let rootPasses = 0
  const model: Model = {
    respond: (context) => {
      if ((context.argument?.text ?? "") === "child") return new Promise(() => undefined) // the child never answers: its frame stays open
      rootPasses += 1
      if (rootPasses === 1) return Promise.resolve(ScriptedModel.call("call", { system: "child.md", base: "head", argument: "child" }))
      return Promise.resolve(ScriptedModel.say("the parent halts over the open frame"))
    },
  }
  const first = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model, tools: new Tools([]), head: root })
  first.start(fixture.export())
  const running = first.run(4).catch(() => undefined) // never quiet: the child holds its frame open
  await until(() => rootPasses === 2 && first.halted)
  assert.equal(first.openWork(), true)
  first.stop()
  await running
  // power-on under a window no context can fit: the fold reads the record,
  // never a compiled window, so the open frame is still owed
  const blind = new Machine({ machineId: "test", limits: { contextWindow: 1, outputWindow: 1, zipper: 1 }, memory, model: new ScriptedModel([]), tools: new Tools([]), head: root })
  blind.start(fixture.export())
  assert.equal(blind.openWork(), true)
  assert.equal(blind.quiescent, false)
  blind.stop()
})

test("a return into a frame parked on a tool slot serves that slot no second time: one invocation, one result", { timeout: 3_000 }, async () => {
  const memory = volatileMemory()
  const fixture = NamespaceFixture.create(volatileMemory(), "root system", { "child.md": [{ kind: "text", text: "child system" }] })
  const slow = new GatedTool()
  let outerPasses = 0
  let rootPasses = 0
  const model: Model = {
    respond: (context) => {
      const argument = context.argument?.text ?? ""
      if (argument === "inner") return Promise.resolve(ScriptedModel.say("inner done"))
      if (argument === "outer") {
        outerPasses += 1
        if (outerPasses === 1) return Promise.resolve(ScriptedModel.bundle({ tool: "slow", args: {} }, { tool: "call", args: { system: "child.md", base: "head", argument: "inner" } }))
        return Promise.resolve(ScriptedModel.say("outer done"))
      }
      rootPasses += 1
      if (rootPasses === 1) return Promise.resolve(ScriptedModel.call("call", { system: "child.md", base: "head", argument: "outer" }))
      return Promise.resolve(ScriptedModel.say("root done"))
    },
  }
  const log = new CaptureLog()
  const machine = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model, tools: new Tools([slow]), head: new VolatileHead(), log })
  machine.start(fixture.export())
  const running = machine.run(8)
  const named = (message: string) => log.events.filter((event) => event.message === message)
  // the inner frame completes while outer is parked on the slow slot: its
  // return waits for the slot's landing, and the slot is served no second time
  await until(() => named("frame_completed").length === 1)
  await tick()
  assert.equal(slow.invocations, 1)
  const blocks = () => blocksAt(memory, machine.projection())
  slow.release()
  await until(() => entriesOf(memory, machine).length === 2 && entriesOf(memory, machine).every((entry) => returnFor(memory, blocks(), entry.address) !== undefined))
  assert.equal(slow.invocations, 1)
  const slowResults = blocks().filter((block) => {
    if (block.body.kind !== "result" || block.body.call === undefined) return false
    const request = memory.get(block.body.call)
    return request?.body.kind === "output" && callsOf(request.body.items)[block.body.at ?? 0]?.tool === "slow"
  })
  assert.equal(slowResults.length, 1)
  await running
  await until(() => machine.quiescent)
  machine.stop()
})

test("a frame's terminal closes its descendants: a late tool answer of a closed grandchild is abandoned, never committed or landed", { timeout: 3_000 }, async () => {
  const memory = volatileMemory()
  const fixture = NamespaceFixture.create(volatileMemory(), "root system", { "child.md": [{ kind: "text", text: "child system" }] })
  const late = new LateTools()
  let outerPasses = 0
  let rootPasses = 0
  const model: Model = {
    respond: (context) => {
      const argument = context.argument?.text ?? ""
      if (argument === "inner") return Promise.resolve(ScriptedModel.call("late", {}))
      if (argument === "outer") {
        outerPasses += 1
        if (outerPasses === 1) return Promise.resolve(ScriptedModel.call("call", { system: "child.md", base: "head", argument: "inner" }))
        return Promise.reject(new ProcessorFault("processor_failed", "the outer frame breaks over its running child"))
      }
      rootPasses += 1
      if (rootPasses === 1) return Promise.resolve(ScriptedModel.call("call", { system: "child.md", base: "head", argument: "outer" }))
      return Promise.resolve(ScriptedModel.say("root done"))
    },
  }
  const machine = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model, tools: late, head: new VolatileHead() })
  machine.start(fixture.export())
  const running = machine.run(8)
  const blocks = () => blocksAt(memory, machine.projection())
  // the outer trap returns to the root while the grandchild's tool is still out
  await until(() => late.invocations === 1)
  await until(() => outerPasses === 2)
  await until(() => entriesOf(memory, machine).some((entry) => {
    const returned = returnFor(memory, blocks(), entry.address)
    const head = returned === undefined ? undefined : childHeadOf(returned)
    const value = head === undefined ? undefined : memory.get(head)
    return value?.body.kind === "output" && value.body.status === "incomplete"
  }))
  // the closed grandchild's late answer: abandoned at the port, nothing lands
  late.release()
  await until(() => late.abandoned === 1)
  assert.equal(late.committed, 0)
  assert.equal(late.invocations, 1)
  await running
  await until(() => machine.quiescent)
  machine.stop()
})

/** A model that enters on its first call and answers only when released. */
class GatedModel implements Model {
  readonly entered: Promise<void>
  #enter: (() => void) | undefined
  #release: ((response: ModelResponse) => void) | undefined

  constructor() {
    this.entered = new Promise((resolve) => { this.#enter = resolve })
  }

  respond(): Promise<ModelResponse> {
    this.#enter?.()
    return new Promise((resolve) => { this.#release = resolve })
  }

  release(text: string): void {
    this.#release?.(ScriptedModel.say(text))
  }
}

test("a model selection during a pass lands at the boundary: the pass finishes under its organ, the next pass runs under the new one", { timeout: 3_000 }, async () => {
  const memory = volatileMemory()
  const fixture = NamespaceFixture.create(volatileMemory(), "system")
  const old = new GatedModel()
  const machine = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model: old, modelName: "old", tools: new Tools([]), head: new VolatileHead() })
  machine.start(fixture.export())
  const world = new World(machine, {})
  world.send([{ kind: "text", text: "first" }])
  await old.entered
  world.select({ modelName: "new", model: new ScriptedModel([ScriptedModel.say("new organ")]), limits: MACHINE_LIMITS })
  assert.equal(machine.modelName, "old") // staged: the pass in flight keeps its organ
  old.release("old organ")
  await until(() => !world.busy && machine.modelName === "new")
  const words = () => world.lineage().flatMap((block) => (block.body.kind === "output" ? block.content : [])).flatMap((part) => (part.kind === "text" ? [part.text] : []))
  assert.deepEqual(words(), ["old organ"])
  // the declaration stands right above the old organ's answer
  const oldAnswer = world.lineage().findLast((block) => block.body.kind === "output")
  assert.equal(memory.get(machine.registers.tag)?.parents[0]?.value, oldAnswer?.address.value)
  world.send([{ kind: "text", text: "second" }])
  await until(() => !world.busy)
  assert.deepEqual(words(), ["old organ", "new organ"])
  machine.stop()
})

test("a top-line answer arriving after stop is abandoned: the durable head stands, and a new lifetime serves the slot under its own owner", { timeout: 3_000 }, async () => {
  const memory = volatileMemory()
  const root = new VolatileHead()
  const fixture = NamespaceFixture.create(volatileMemory(), "system")
  const late = new LateTools()
  const model = new ScriptedModel([ScriptedModel.call("late", {}), ScriptedModel.say("answered")])
  const machine = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model, tools: late, head: root })
  machine.start(fixture.export())
  machine.input([{ kind: "text", text: "go" }])
  const first = machine.run(4).catch(() => undefined)
  await until(() => late.invocations === 1)
  machine.stop()
  await first
  const standing = root.read()
  assert.ok(standing !== undefined)
  // the old lifetime's answer: no owner holds the slot any more
  late.release(0)
  await until(() => late.abandoned === 1)
  assert.equal(late.committed, 0)
  assert.equal(root.read()?.value, standing.value)
  // a new lifetime revives the durable slot under its own owner, and the
  // old answer, released only now, still cannot land
  machine.start()
  const second = machine.run(4)
  await until(() => late.invocations === 2)
  late.release(1)
  const result = await second
  assert.equal(result.halted, true)
  assert.equal(late.committed, 1)
  assert.equal(late.abandoned, 1)
  const answers = blocksAt(memory, machine.projection()).filter((block) => block.body.kind === "result" && block.body.call !== undefined)
  assert.equal(answers.length, 1)
  machine.stop()
})

test("an answer served under the old lifetime cannot land in the slot a new lifetime serves", { timeout: 3_000 }, async () => {
  const memory = volatileMemory()
  const root = new VolatileHead()
  const fixture = NamespaceFixture.create(volatileMemory(), "system")
  const late = new LateTools()
  const model = new ScriptedModel([ScriptedModel.call("late", {}), ScriptedModel.say("answered")])
  const machine = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model, tools: late, head: root })
  machine.start(fixture.export())
  machine.input([{ kind: "text", text: "go" }])
  const first = machine.run(4).catch(() => undefined)
  await until(() => late.invocations === 1)
  machine.stop()
  await first
  machine.start()
  const second = machine.run(4)
  await until(() => late.invocations === 2)
  late.release(0) // the old lifetime's answer arrives while the new one serves the same slot
  await until(() => late.abandoned === 1)
  assert.equal(late.committed, 0)
  late.release(1)
  const result = await second
  assert.equal(result.halted, true)
  assert.equal(late.committed, 1)
  const answers = blocksAt(memory, machine.projection()).filter((block) => block.body.kind === "result" && block.body.call !== undefined)
  assert.equal(answers.length, 1)
  machine.stop()
})

/** One probe tool: records its start and end, optionally holds until released. */
const probeTool = (name: string, order: string[], resource?: string, gate?: Promise<void>): Tool => ({
  definition: { name, description: `Return ${name}.`, parameters: { type: "object" }, ...(resource === undefined ? {} : { resource }) },
  invoke: async () => {
    order.push(`${name}:start`)
    if (gate !== undefined) await gate
    order.push(`${name}:end`)
    return [{ kind: "json", value: { ok: true, name } }]
  },
})

test("THE RESOURCE ORDER: acts on one resource in one bundle run as written, each after the one before answered, while a sibling naming none overlaps", { timeout: 2_000 }, async () => {
  const order: string[] = []
  let release: (() => void) | undefined
  const held = new Promise<void>((resolve) => { release = resolve })
  const tools = new Tools([probeTool("write", order, "computer", held), probeTool("read", order, "computer"), probeTool("search", order)])
  const model = new ScriptedModel([
    ScriptedModel.bundle({ tool: "write", args: {} }, { tool: "read", args: {} }, { tool: "search", args: {} }),
    ScriptedModel.say("done"),
  ])
  const machine = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory: volatileMemory(), model, tools, head: new VolatileHead() })
  machine.start(undefined, [{ kind: "text", text: "go" }])
  const running = machine.run(2)
  await until(() => order.includes("write:start") && order.includes("search:end"))
  // the second act on the resource waits for the first to answer; the one naming none already ran
  assert.equal(order.includes("read:start"), false)
  release?.()
  const result = await running
  assert.equal(result.halted, true)
  assert.deepEqual(order.filter((held) => !held.startsWith("search")), ["write:start", "write:end", "read:start", "read:end"])
})

class StandingCallModel implements Model {
  readonly childPasses: string[] = []
  #rootPasses = 0

  respond(context: Context): Promise<ModelResponse> {
    if (context.system.text.includes("child system")) {
      this.childPasses.push(context.system.text)
      return Promise.resolve(ScriptedModel.say("child done"))
    }
    this.#rootPasses += 1
    if (this.#rootPasses === 1) {
      return Promise.resolve(ScriptedModel.bundle(
        { tool: "call", args: { system: "child.md", base: "head", argument: "the one task" } },
        { tool: "call", args: { system: "child.md", base: "head", argument: "the one task" } },
      ))
    }
    return Promise.resolve(ScriptedModel.say("joined"))
  }
}

test("THE STANDING CALL: the same call while its frame lives answers the standing receipt, and no twin frame forks", { timeout: 2_000 }, async () => {
  const model = new StandingCallModel()
  const memory = volatileMemory()
  const fixture = NamespaceFixture.create(volatileMemory(), "root system", { "child.md": [{ kind: "text", text: "child system" }] })
  const machine = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model, tools: new Tools([]), head: new VolatileHead() })
  machine.start(fixture.export(), [{ kind: "text", text: "go" }])
  const run = await machine.run(8)
  assert.equal(run.halted, true)
  assert.equal(model.childPasses.length, 1)
  const closure = new Graph(memory).closure([run.head]).entries.filter((entry): entry is Block => entry instanceof Block)
  assert.equal(closure.filter((block) => forkOf(block) !== undefined).length, 1)
  const receipts = closure.filter((block) => block.body.kind === "result" && block.content.some((part) => part.kind === "text" && part.text.includes("this call already stands as frame")))
  assert.equal(receipts.length, 1)
  const twin = receipts[0]
  assert.ok(twin !== undefined)
  const frame = closure.find((block) => forkOf(block) !== undefined)
  assert.ok(frame !== undefined)
  // the standing receipt names the very frame the first call forked
  assert.ok(twin.content.some((part) => part.kind === "block" && part.block.equals(frame.address)))
})

class BudgetedCallModel implements Model {
  readonly toolCounts: number[] = []
  readonly rootSystems: string[] = []
  readonly rootTails: string[] = []
  readonly wallWords: string[] = []
  readonly #speaks: boolean
  #rootPasses = 0

  constructor(speaks = false) {
    this.#speaks = speaks
  }

  respond(context: Context): Promise<ModelResponse> {
    if (context.system.text.includes("child system")) {
      this.toolCounts.push(context.tools.length)
      const last = context.messages.at(-1)
      const said = last?.role === "user" && last.content[0]?.type === "text" ? last.content[0].text : ""
      if (said.startsWith("[the steps wall stood")) this.wallWords.push(said)
      // the child never finishes on its own: every cycle asks another read —
      // unless it speaks at the wall, when the return cycle asks
      if (context.tools.length === 0 && this.#speaks) return Promise.resolve(ScriptedModel.say("the report"))
      return Promise.resolve(ScriptedModel.call("load", { from: "head" }))
    }
    this.#rootPasses += 1
    this.rootSystems.push(context.system.text)
    const tail = context.messages.at(-1)?.content.findLast((part) => part.type === "text" || part.type === "tool_result")
    this.rootTails.push(tail?.type === "text" ? tail.text : tail?.type === "tool_result" ? tail.content : "")
    if (this.#rootPasses === 1) return Promise.resolve(ScriptedModel.call("call", { system: "child.md", base: "head", argument: "count to the wall" }))
    return Promise.resolve(ScriptedModel.say("joined"))
  }
}

test("a child runs under the run's step budget, never one of its own: a child that never halts is exhausted there, the wall's word asks for the return, and the parent's ledger states it", { timeout: 2_000 }, async () => {
  const model = new BudgetedCallModel()
  const memory = volatileMemory()
  const fixture = NamespaceFixture.create(volatileMemory(), "root system", { "child.md": [{ kind: "text", text: "child system" }] })
  const machine = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model, tools: new Tools([]), head: new VolatileHead() })
  machine.start(fixture.export(), [{ kind: "text", text: "go" }])
  const run = await machine.run(12)
  assert.equal(run.halted, true)
  // THE RETURN CYCLE: tool cycles up to the run's own budget, then the wall's word and one tool-less cycle whose output would return
  const counts = model.toolCounts
  assert.ok(counts.length >= 3, `cycles: ${counts.join(" ")}`)
  assert.ok(counts.slice(0, -1).every((count) => count > 0))
  assert.equal(counts.at(-1), 0)
  assert.equal(model.wallWords.length, 1)
  assert.match(model.wallWords[0] ?? "", /^\[the steps wall stood — (\d+) of \1\. No tool answers now: this output returns to the caller as this frame's head\. Write the deliverable as these words/)
  // no operand of the call names a budget: the register line carries no cycle gauge
  assert.doesNotMatch(model.rootSystems.join("\n"), /cycles \d+ of/)
  const closure = new Graph(memory).closure([run.head]).entries.filter((entry): entry is Block => entry instanceof Block)
  assert.ok(closure.some((block) => JSON.stringify(block.content).includes('"exhausted":"steps"')))
  // the call on the return cycle is refused by name, and the wall stands again as the terminal
  assert.ok(closure.some((block) => JSON.stringify(block.content).includes("no tool answers this output: the wall stood and these words return as the frame's head — the call to load is refused")))
  assert.equal(closure.filter((block) => block.body.kind === "output" && block.body.status === "watchdog").length, 2)
  // THE FRAME LEDGER: the parent's window states its child's standing by the record, on the tail, never in the system prefix
  assert.match(model.rootTails.at(-1) ?? "", /\n\n\[frames 1 called · 1 exhausted \(#[0-9a-f]{12}\)\]$/)
  assert.doesNotMatch(model.rootSystems.join("\n"), /frames \d+ called/)
  assert.doesNotMatch(model.rootTails[0] ?? "", /frames /)
})

test("THE RETURN CYCLE: a child that speaks when the wall's word asks returns those words as its head, and the parent reads them in the return", { timeout: 2_000 }, async () => {
  const model = new BudgetedCallModel(true)
  const memory = volatileMemory()
  const fixture = NamespaceFixture.create(volatileMemory(), "root system", { "child.md": [{ kind: "text", text: "child system" }] })
  const machine = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model, tools: new Tools([]), head: new VolatileHead() })
  machine.start(fixture.export(), [{ kind: "text", text: "go" }])
  const run = await machine.run(12)
  assert.equal(run.halted, true)
  assert.ok(model.toolCounts.length >= 3)
  assert.equal(model.toolCounts.at(-1), 0)
  const closure = new Graph(memory).closure([run.head]).entries.filter((entry): entry is Block => entry instanceof Block)
  assert.equal(closure.filter((block) => block.body.kind === "output" && block.body.status === "watchdog").length, 1)
  assert.match(model.rootTails.at(-1) ?? "", /\n\n\[frames 1 called · 1 returned \(#[0-9a-f]{12}\)\]$/)
  const spoken = machine.context().messages.flatMap((message) => message.role === "tool" && message.content[0]?.type === "tool_result" ? [String(message.content[0].content)] : [])
  assert.ok(spoken.some((text) => /^frame #[0-9a-f]{12} returned head #[0-9a-f]{12}\nthe report$/.test(text)), spoken.join("\n---\n"))
})

test("THE FRAME IS A FUTURE: a frame entry loaded in flight reads as in flight with the wait, and after the return it reads as the returned head", { timeout: 2_000 }, async () => {
  const memory = volatileMemory()
  const fixture = NamespaceFixture.create(volatileMemory(), "root system", { "child.md": [{ kind: "text", text: "child system" }] })
  let starts = 0
  let release: (() => void) | undefined
  const gate: Tool = {
    definition: { name: "gate", description: "answer after release", parameters: { type: "object", properties: {}, additionalProperties: false } },
    invoke: () => new Promise((resolve) => {
      starts += 1
      release = () => resolve([{ kind: "json", value: { ok: true } }])
    }),
  }
  let childPasses = 0
  let rootPasses = 0
  let frame = ""
  const rootSystems: string[] = []
  const rootMessages: string[] = []
  const model: Model = {
    respond: (context) => {
      if (context.system.text.includes("child system")) {
        childPasses += 1
        return Promise.resolve(childPasses === 1 ? ScriptedModel.call("gate", {}) : ScriptedModel.say("child words"))
      }
      rootPasses += 1
      rootSystems.push(context.system.text)
      const spoken = JSON.stringify(context.messages)
      rootMessages.push(spoken)
      frame = /frame (#[0-9a-f]{12}) called/.exec(spoken)?.[1] ?? frame
      if (rootPasses === 1) return Promise.resolve(ScriptedModel.call("call", { system: "child.md", base: "head", argument: "wait for the gate" }))
      if (rootPasses === 2 || rootPasses === 4) return Promise.resolve(ScriptedModel.call("load", { from: frame }))
      return Promise.resolve(ScriptedModel.say(rootPasses === 3 ? "waiting" : "done"))
    },
  }
  const machine = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model, tools: new Tools([gate]), head: new VolatileHead() })
  machine.start(fixture.export(), [{ kind: "text", text: "go" }])
  const running = machine.run(8)
  await until(() => starts === 1 && rootPasses === 3)
  release?.()
  const run = await running
  assert.equal(run.halted, true)
  assert.equal(rootPasses, 5)
  // THE CALL RECEIPT STATES THE WAIT, and the ledger states the flight with the wait
  assert.match(rootMessages[1] ?? "", /frame #[0-9a-f]{12} called — in flight until its return lands on this line as `frame … returned head …` and wakes this frame; a call-free output waits for it/)
  assert.match(rootMessages[2] ?? "", /\[frames 1 called · 1 in flight \(#[0-9a-f]{12}\) — each return lands on this line as a result and wakes this frame; a call-free output waits for it\]/)
  assert.doesNotMatch(rootSystems.join("\n"), /frames \d+ called/)
  assert.match(rootMessages[4] ?? "", /\[frames 1 called · 1 returned \(#[0-9a-f]{12}\)\]/)
  assert.doesNotMatch(rootMessages[4] ?? "", /\[frames 1 called · 1 in flight/)
  const closure = new Graph(memory).closure([run.head]).entries.filter((entry): entry is Block => entry instanceof Block)
  const receipts = closure.filter((block) => block.body.kind === "result" && JSON.stringify(block.content).includes('"frame":"#'))
  assert.equal(receipts.length, 2)
  // in flight: the state and the wait, and no block to chase
  const flight = receipts.find((block) => JSON.stringify(block.content).includes('"state":"in flight"'))
  assert.ok(flight !== undefined)
  assert.equal(flight.content.some((part) => part.kind === "block"), false)
  assert.match(JSON.stringify(flight.content), /is in flight: its value is its return, which lands on this line as `frame #[0-9a-f]{12} returned head …` and wakes this frame — nothing to read yet; a call-free output waits for it/)
  // returned: the frame's value is the returned head, read as any value
  const landed = receipts.find((block) => JSON.stringify(block.content).includes('"returned":"#'))
  assert.ok(landed !== undefined)
  const head = landed.content.find((part) => part.kind === "block")
  const value = head?.kind === "block" ? memory.get(head.block) : undefined
  assert.deepEqual(value?.content, [{ kind: "text", text: "child words" }])
  machine.stop()
})

test("THE FOREIGN KEY IS NOT THE REFUSAL: a store spelled with path stands by its words, and the receipt names the key and the road it meant", { timeout: 2_000 }, async () => {
  const model = new ScriptedModel([
    ScriptedModel.call("store", { path: "workspace/report.md", text: "the report" }),
    ScriptedModel.say("done"),
  ])
  const memory = volatileMemory()
  const machine = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model, tools: new Tools([]), head: new VolatileHead() })
  machine.start(undefined, [{ kind: "text", text: "go" }])
  const run = await machine.run(4)
  assert.equal(run.halted, true)
  const closure = new Graph(memory).closure([run.head]).entries.filter((entry): entry is Block => entry instanceof Block)
  const receipt = closure.find((block) => block.body.kind === "result" && block.content.some((part) => part.kind === "text" && part.text.includes("is not a store argument")))
  assert.ok(receipt !== undefined)
  const note = receipt.content.find((part) => part.kind === "text")
  assert.equal(note?.kind === "text" ? note.text : "", '["path" is not a store argument and was not taken — store writes one block by text, json, tree, sequence or blocks; a workspace file stands by write_file {path, from: this address}]\n')
  const stood = receipt.content.find((part) => part.kind === "block")
  const block = stood?.kind === "block" ? memory.get(stood.block) : undefined
  assert.deepEqual(block?.content, [{ kind: "text", text: "the report" }])
})

test("THE STORE RECEIPT STATES WHAT STOOD: an echo of visible words names their address, and a draft that already stands appends nothing", { timeout: 2_000 }, async () => {
  const model = new ScriptedModel([
    ScriptedModel.call("store", { text: "go" }),
    ScriptedModel.call("store", { text: "go" }),
    ScriptedModel.call("store", { text: "a fact nobody spoke" }),
    ScriptedModel.say("done"),
  ])
  const memory = volatileMemory()
  const machine = new Machine({ machineId: "test", limits: MACHINE_LIMITS, memory, model, tools: new Tools([]), head: new VolatileHead() })
  machine.start(undefined, [{ kind: "text", text: "go" }])
  const run = await machine.run(6)
  assert.equal(run.halted, true)
  const closure = new Graph(memory).closure([run.head]).entries.filter((entry): entry is Block => entry instanceof Block)
  const receipts = closure.filter((block) => block.body.kind === "result").map((block) => block.content.flatMap((part) => part.kind === "text" ? [part.text] : []).join(""))
  assert.equal(receipts.filter((text) => /these words already stand at #[0-9a-f]+; that address already serves as an operand/.test(text)).length, 1)
  assert.equal(receipts.filter((text) => /already stood as #[0-9a-f]+: nothing new was appended/.test(text)).length, 1)
  // a new fact carries no note
  assert.equal(receipts.filter((text) => text === "").length >= 1, true)
})

test("the progress monitor hears halting wakes: the same answer on every wake is named as no progress, and the watchdog's terminal reads as the machine's word", async () => {
  const memory = volatileMemory()
  const fixture = NamespaceFixture.create(volatileMemory(), "system")
  const model = new ScriptedModel(Array.from({ length: 8 }, () => ScriptedModel.say("alive")))
  const machine = new Machine({ machineId: "wakes", limits: MACHINE_LIMITS, memory, model, tools: new Tools([]), head: new VolatileHead() })
  machine.start(fixture.export(), [{ kind: "text", text: "go" }])
  const world = new World(machine, {})
  await world.run()
  for (let wake = 0; wake < 3; wake += 1) {
    world.input([{ kind: "text", text: "tick" }], "process")
    await world.run()
  }
  const monitor = world.lineage().filter((block) => block.provenance === "monitor")
  assert.ok(monitor.some((block) => block.content.some((part) => part.kind === "text" && part.text.includes("No progress"))))
  // the wall: after the sixth identical answer the run ends on the watchdog, whose face in the window is a user-side statement
  for (let wake = 0; wake < 4; wake += 1) {
    world.input([{ kind: "text", text: "tick" }], "process")
    await world.run()
  }
  const watchdog = world.lineage().find((block) => block.body.kind === "output" && block.body.status === "watchdog")
  assert.ok(watchdog !== undefined)
  const rendered = machine.context().messages.find((message) => message.address?.equals(watchdog.address))
  assert.equal(rendered?.role, "user")
  assert.match(rendered?.content[0]?.type === "text" ? rendered.content[0].text : "", /^\[watchdog: the progress wall stood — 6 of 6 — and this pass ended/)
})
