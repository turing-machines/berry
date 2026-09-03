import test from "node:test"
import assert from "node:assert/strict"
import type { Model, ModelResponse } from "../model/model.ts"
import { volatileMemory } from "../adapters/volatile-storage.ts"
import type { Context, Registers } from "../processor/compile.ts"
import { ContextCompiler } from "../processor/compile.ts"
import { Lineage } from "../processor/lineage.ts"
import { Resolver } from "../processor/resolver.ts"
import { assertArguments } from "../processor/schema.ts"
import { Processor as CoreProcessor } from "../processor/processor.ts"
import type { StepResult } from "../processor/processor.ts"
import type { ToolRequest } from "../processor/port.ts"
import { Address } from "../memory/address.ts"
import type { Content, Output } from "../memory/block.ts"
import { Block, BlockDraft, callsOf, valueContent } from "../memory/block.ts"
import type { Json } from "../memory/codec.ts"
import { CanonicalCodec } from "../memory/codec.ts"
import { Graph } from "../memory/graph.ts"
import { Memory } from "../memory/memory.ts"
import { Payload } from "../memory/payload.ts"
import { Sequence } from "../memory/sequence.ts"
import { Tree } from "../memory/tree.ts"
import { Tools } from "../world/tool.ts"
import type { Tool } from "../world/tool.ts"
import { NamespaceFixture } from "./namespace-fixture.ts"

class TableModel implements Model {
  readonly seen: Context[] = []
  readonly #table: (context: Context, at: number) => ModelResponse

  constructor(table: (context: Context, at: number) => ModelResponse) {
    this.#table = table
  }

  respond(context: Context): Promise<ModelResponse> {
    this.seen.push(context)
    return Promise.resolve(this.#table(context, this.seen.length - 1))
  }
}

const text = (value: string): Content => [{ kind: "text", text: value }]
const halt = (value = "done"): ModelResponse => ({ status: "completed", output: [{ type: "text", text: value }] })
const instruction = (tool: string, args: Json, words = "working state"): ModelResponse => ({
  status: "completed",
  output: [...(words === "" ? [] : [{ type: "text" as const, text: words }]), { type: "tool_call", name: tool, args }],
})
const recordedHalt = (value = "done"): Output => ({ status: "completed", items: text(value) })
const recordedInstruction = (tool: string, args: Json, words = "working state"): Output => ({
  status: "completed",
  items: [...text(words), { kind: "call", tool, args }],
})
const storeContent = (content: Json): Json => ({ blocks: [{ content }] })
const storeText = (value: string): Json => storeContent([{ kind: "text", text: value }])
const load = (...from: readonly string[]): Json => ({ from })
const PROCESSOR_LIMITS = { contextWindow: 120_000, outputWindow: 120_000, zipper: 16_000 }
const requestOf = (memory: Memory, block: Block | undefined): Block | undefined =>
  block?.body.kind === "result" && block.body.call !== undefined ? memory.get(block.body.call) : undefined

class TestHead {
  #head: Address | undefined

  read(): Address | undefined {
    return this.#head
  }

  write(head: Address): void {
    this.#head = head
  }
}

class Processor {
  readonly #processor: CoreProcessor

  constructor(options: Readonly<{ limits: typeof PROCESSOR_LIMITS; memory: Memory; model: Model; head: Address; tools?: Tools }>) {
    this.#processor = new CoreProcessor({ limits: options.limits, memory: options.memory, model: options.model, tools: options.tools ?? new Tools([]), head: new TestHead() })
    this.#processor.start(options.head)
  }

  get registers(): Registers {
    return this.#processor.registers
  }

  get halted(): boolean {
    return this.#processor.halted
  }

  snapshot(): Address {
    return this.#processor.snapshot()
  }

  context(): Context {
    return this.#processor.context()
  }

  async step(signal?: AbortSignal): Promise<StepResult> {
    return this.#processor.step(signal)
  }

  async run(options: Readonly<{ maxSteps: number; signal?: AbortSignal }>): Promise<Readonly<{ head: Address; halted: boolean; steps: number }>> {
    return this.#processor.run(options.maxSteps, options.signal)
  }
}

const boot = (tools: readonly Context["tools"][number][] = []) => {
  const memory = volatileMemory()
  const namespace = NamespaceFixture.create(memory, "machine doctrine", { "child.md": text("child doctrine") })
  const childSystem = namespace.entries["child.md"] as NonNullable<(typeof namespace.entries)[string]>
  const genesis = namespace.tag(tools)
  const input = memory.append(BlockDraft.input(text("hello"), genesis))
  return { memory, childSystem, genesis, input }
}

const forkRequest = (memory: Memory, request: ToolRequest): Address => {
  const output = memory.get(request.output)
  assert.ok(output?.body.kind === "output")
  const call = callsOf(output.body.items)[0]
  assert.equal(call?.tool, "call")
  assert.ok(call)
  const head = output.parents[0]
  assert.ok(head)
  return memory.append(BlockDraft.output({
    status: "completed",
    items: [{ kind: "json", value: { fork: request.at } }],
  }, head, "processor", [output.address, ...request.references.values()]))
}

test("Processor owns its selected head", async () => {
  const { memory, input } = boot()
  const processor = new CoreProcessor({ limits: PROCESSOR_LIMITS, memory, model: new TableModel(() => halt()), tools: new Tools([]), head: new TestHead() })
  processor.start(input)

  const result = await processor.step()

  assert.equal(processor.snapshot().equals(result.head), true)
  assert.equal(processor.registers.head.equals(result.head), true)
})

test("Resolver maps only exact unambiguous visible designations", () => {
  const { memory, childSystem } = boot()
  const other = memory.append(BlockDraft.data(text("other doctrine")))
  const resolver = new Resolver([childSystem, other], [
    ["child.md", childSystem],
    ["ambiguous", childSystem],
    ["ambiguous", other],
  ])
  const shown = resolver.addressOf(childSystem)

  assert.equal(resolver.operand("child.md").equals(childSystem), true)
  // THE DECORATED LABEL: the local mark and ./ decorate a visible label, never rename it
  assert.equal(resolver.resolve("./child.md")?.equals(childSystem), true)
  assert.equal(resolver.resolve("#child.md")?.equals(childSystem), true)
  assert.equal(resolver.resolve("#ambiguous"), undefined)
  assert.equal(resolver.operand(shown).equals(childSystem), true)
  assert.equal(resolver.resolve(shown.slice(1)), undefined)
  assert.equal(resolver.operand(childSystem.value).equals(childSystem), true)
  assert.equal(resolver.resolve("ambiguous"), undefined)
  assert.deepEqual(resolver.references(`returned image ${childSystem.value}`).map((address) => address.value), [childSystem.value])
  assert.deepEqual(resolver.references(`canonical ${childSystem.value}`).map((address) => address.value), [childSystem.value])
  assert.deepEqual(resolver.references(`#${childSystem.digest.slice(0, 13)}`), [])
  assert.deepEqual(resolver.references("![child](child.md)").map((address) => address.value), [childSystem.value])

  assert.deepEqual(Resolver.bindings([
    { kind: "json", value: { ok: true, bindings: ["child.md"] } },
    { kind: "block", block: childSystem },
  ]), [{ label: "child.md", address: childSystem }])
  assert.deepEqual(Resolver.bindings([
    { kind: "json", value: { bindings: ["same", "same"] } },
    { kind: "block", block: childSystem },
    { kind: "block", block: other },
  ]), [])

  const literal = new Resolver([childSystem, other], [["foo", childSystem], ["#foo", other]])
  assert.equal(literal.operand("#foo").equals(other), true)
  const occupied = new Resolver([childSystem, other], [["foo", childSystem], ["#foo", childSystem], ["#foo", other]])
  assert.equal(occupied.resolve("#foo"), undefined)
  const addressWins = new Resolver([childSystem, other], [[shown, other]])
  assert.equal(addressWins.operand(shown).equals(childSystem), true)

  // a path under a visible binding is that value plus the remaining labels; the longest binding is the root
  assert.deepEqual(literal.locate("foo"), { address: childSystem, path: [] })
  assert.deepEqual(literal.locate("foo/scripts/start-server.sh"), { address: childSystem, path: ["scripts", "start-server.sh"] })
  const nested = new Resolver([childSystem, other], [["dir", childSystem], ["dir/sub", other]])
  assert.deepEqual(nested.locate("dir/sub/x"), { address: other, path: ["x"] })
  assert.deepEqual(nested.locate("dir/other/x"), { address: childSystem, path: ["other", "x"] })
  assert.throws(() => literal.locate("nope/x"), /designation nope\/x is not visible — no visible binding is a prefix of this path/)
})

test("the register fold admits only the empty parentless origin and a leading declaration", () => {
  const memory = volatileMemory()
  const head = new TestHead()
  const processor = new CoreProcessor({ limits: PROCESSOR_LIMITS, memory, model: new TableModel(() => halt()), tools: new Tools([]), head })
  const falseOrigin = memory.append(BlockDraft.data(text("not the shared zero"), "world"))
  assert.throws(() => processor.start(falseOrigin), /origin must be one empty parentless data Block/)

  const fixture = NamespaceFixture.create(memory, "machine doctrine")
  const tag = fixture.tag()
  const declaration = memory.get(tag)
  assert.ok(declaration?.body.kind === "data")
  const origin = declaration.parents[0]
  assert.ok(origin)
  const prefixed = memory.append(BlockDraft.data([{ kind: "text", text: "not a declaration lead" }, ...declaration.body.content], "world", [origin]))
  assert.throws(() => processor.start(prefixed), /primary line is not a declaration/)
})

test("the compiler refuses a malformed recorded tool table instead of inventing the builtin table", () => {
  const { memory, genesis } = boot()
  const declaration = memory.get(genesis)
  assert.ok(declaration?.body.kind === "data")
  const configuration = declaration.body.content[0]
  assert.ok(configuration?.kind === "json" && CanonicalCodec.isRecord(configuration.value))
  const oldTools = configuration.value["tools"]
  assert.equal(typeof oldTools, "string")
  const malformed = memory.append(BlockDraft.data(text("not a tool table"), "world"))
  const content = declaration.body.content.map((part, at) => {
    if (at === 0 && part.kind === "json" && CanonicalCodec.isRecord(part.value)) return { kind: "json" as const, value: { ...part.value, tools: malformed.value } }
    if (part.kind === "block" && part.block.value === oldTools) return { kind: "block" as const, block: malformed }
    return part
  })
  const origin = declaration.parents[0]
  assert.ok(origin)
  const tag = memory.append(BlockDraft.data(content, "world", [origin]))
  const compiler = new ContextCompiler(memory, new Graph(memory), PROCESSOR_LIMITS)
  assert.throws(() => compiler.compile({ head: tag, base: tag, tag }), /tag tool table is malformed/)
})

test("schema string bounds are executable grammar", () => {
  const definition = { name: "bounded", description: "one non-empty label", parameters: { type: "object", properties: { label: { type: "string", minLength: 1, maxLength: 1 } }, required: ["label"], additionalProperties: false } }
  assert.doesNotThrow(() => assertArguments(definition, { label: "🫐" }))
  assert.throws(() => assertArguments(definition, { label: "" }), /fewer than 1 characters/)
  assert.throws(() => assertArguments(definition, { label: "ab" }), /more than 1 characters/)
})

test("a tool result names immutable values and a later markdown target records that exact edge", async () => {
  const definition = { name: "outside", description: "returns a named value", parameters: { type: "object" } }
  const { memory, input } = boot([definition])
  const payload = Payload.fromBytes(memory, new Uint8Array([1, 2, 3]), "image/png", "world").descriptor
  const tool: Tool = {
    definition,
    invoke: () => Promise.resolve([
      { kind: "json", value: { ok: true, bindings: ["youtube.png"] } },
      { kind: "block", block: payload },
    ]),
  }
  const model = new TableModel((_context, at) => at === 0
    ? instruction("outside", {})
    : halt("![YouTube](youtube.png)"))
  const processor = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: input, tools: new Tools([tool]) })

  const result = await processor.run({ maxSteps: 2 })
  assert.equal(result.halted, true)
  assert.equal(processor.context().addresses.get("youtube.png")?.equals(payload), true)
  assert.equal(processor.context().addresses.has("./youtube.png"), false)

  const final = memory.get(processor.snapshot())
  assert.equal(final?.parents.some((parent) => parent.equals(payload)), true)
})

test("outside arguments keep values literal and expose only explicit address references", async () => {
  const definition = { name: "outside", description: "observe arguments", parameters: { type: "object" } }
  const { memory, childSystem, input } = boot([definition])
  let written = ""
  const model = new TableModel((context) => {
    const word = [...context.addresses].find(([, address]) => address.equals(childSystem))?.[0]
    if (word === undefined || !word.startsWith("#")) throw new Error("child address is not rendered")
    written = word
    return instruction("outside", { literal: "child.md", direct: word, canonical: childSystem.value })
  })
  const processor = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: input })

  const waiting = await processor.step()
  const request = waiting.requests?.[0]
  assert.ok(request !== undefined)
  assert.deepEqual(request.args, { literal: "child.md", direct: written, canonical: childSystem.value })
  assert.equal(request.references.has("child.md"), false)
  assert.equal(request.references.get(written)?.equals(childSystem), true)
  assert.equal(request.references.get(childSystem.value)?.equals(childSystem), true)
  const output = memory.get(request.output)
  assert.equal(output?.parents.filter((parent) => parent.equals(childSystem)).length, 1)
})

test("an invisible outside address faults only its slot and cannot erase a valid sibling", async () => {
  const definition = { name: "outside", description: "observe arguments", parameters: { type: "object", properties: { from: { type: "string" } }, required: ["from"], additionalProperties: false } }
  const { memory, childSystem, input } = boot([definition])
  const model = new TableModel((context) => {
    const visible = [...context.addresses].find(([, address]) => address.equals(childSystem))?.[0]
    assert.ok(visible)
    return {
      status: "completed",
      output: [
        { type: "tool_call", name: "outside", args: { from: visible } },
        { type: "tool_call", name: "outside", args: { from: "#aaaaaaaaaaaa" } },
      ],
    }
  })
  const processor = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: input })

  const settled = await processor.step()

  assert.equal(settled.requests?.length, 1)
  assert.equal(settled.requests?.[0]?.at, 0)
  assert.ok(settled.requests?.[0]?.references.values().next().value?.equals(childSystem))
  const fault = memory.get(settled.head)
  assert.equal(fault?.body.kind === "result" ? fault.body.at : undefined, 1)
  assert.match(JSON.stringify(fault?.content), /address_not_found.*#aaaaaaaaaaaa/)
})

test("tool schemas are the SSOT for recursive argument type normalization", async () => {
  const definition = {
    name: "typed",
    description: "observe normalized arguments",
    parameters: {
      type: "object",
      properties: {
        count: { type: "integer", minimum: 1 },
        enabled: { type: "boolean" },
        query: { type: "string" },
        document: { type: "string" },
        ratio: { type: "number" },
        empty: { type: "null" },
        values: { type: "array", items: { type: "integer" } },
        options: {
          type: "object",
          properties: { retries: { type: "integer", minimum: 0 } },
          required: ["retries"],
          additionalProperties: false,
        },
      },
      required: ["count", "enabled", "query", "document", "ratio", "empty", "values", "options"],
      additionalProperties: false,
    },
  } as const
  const { memory, input } = boot([definition])
  const model = new TableModel(() => instruction("typed", JSON.stringify({
    count: "7",
    enabled: "false",
    query: 42,
    document: { b: 2, a: 1 },
    ratio: true,
    empty: "null",
    values: JSON.stringify(["3", 4]),
    options: JSON.stringify({ retries: "2" }),
  })))
  const processor = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: input })

  const waiting = await processor.step()

  assert.deepEqual(waiting.requests?.[0]?.args, {
    count: 7,
    enabled: false,
    query: "42",
    document: '{"a":1,"b":2}',
    ratio: 1,
    empty: null,
    values: [3, 4],
    options: { retries: 2 },
  })
  const output = memory.get(waiting.requests?.[0]?.output as Address)
  assert.deepEqual(output?.body.kind === "output" ? callsOf(output.body.items)[0]?.args : undefined, waiting.requests?.[0]?.args)
})

test("schema recovery unpacks numeric page bounds only after the exact address-vector reading fails", async () => {
  const { memory, input } = boot()
  const word = `#${input.digest.slice(0, 12)}`
  const model = new TableModel(() => instruction("load", { from: [word, "0", "8000"] }))
  const processor = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: input })

  await processor.step()

  const result = memory.get(processor.snapshot())
  const request = requestOf(memory, result)
  assert.deepEqual(request?.body.kind === "output" ? callsOf(request.body.items)[0]?.args : undefined, {
    from: word,
    offset: 0,
    limit: 8000,
  })
  assert.deepEqual(result?.body.kind === "result" ? result.body.content[0] : undefined, {
    kind: "json",
    value: { ok: true, at: 0, offset: 0, limit: 8000, remaining: 0, line: { from: 1, to: 1, of: 1 } },
  })
})

test("an exact address vector wins over every schema-derived packed candidate", async () => {
  const memory = volatileMemory()
  const namespace = NamespaceFixture.create(memory, "machine doctrine", { "0": text("numeric label"), "child.md": text("child doctrine") })
  const genesis = namespace.tag()
  const input = memory.append(BlockDraft.input(text("hello"), genesis))
  const model = new TableModel(() => instruction("load", { from: ["child.md", "0"] }))
  const processor = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: input })

  await processor.step()

  const result = memory.get(processor.snapshot())
  const request = requestOf(memory, result)
  const args = request?.body.kind === "output" ? callsOf(request.body.items)[0]?.args : undefined
  assert.ok(CanonicalCodec.isRecord(args))
  assert.ok(Array.isArray(args["from"]))
  assert.equal((args["from"] as readonly Json[]).length, 2)
  assert.equal(args["offset"], undefined)
  assert.equal(args["limit"], undefined)
})

test("a scalar CALL is one external slot and its recorded argument keeps only the resolved address", async () => {
  const { memory, childSystem, input } = boot()
  const model = new TableModel(() => instruction("call", { system: "child.md", base: "head", argument: "work" }))
  const processor = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: input })

  const waiting = await processor.step()
  assert.equal(processor.registers.frame, undefined)
  assert.equal(waiting.requests?.length, 1)
  const request = waiting.requests?.[0]
  assert.equal(request?.tool, "call")
  assert.ok(request)
  const block = memory.get(request.output)
  assert.equal(block?.body.kind, "output")
  const call = block?.body.kind === "output" ? callsOf(block.body.items)[0] : undefined
  assert.ok(call !== undefined && typeof call.args === "object" && call.args !== null && !Array.isArray(call.args))
  const args = call.args as { readonly [key: string]: Json }
  assert.match(String(args["system"]), /^#[0-9a-f]{12,64}$/)
  assert.equal(block?.parents.some((parent) => parent.equals(childSystem)), true)

  const frame = forkRequest(memory, request)
  const restored = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: frame })
  assert.equal(restored.registers.frame?.equals(frame), true)
  assert.match(restored.context().system.text, /child doctrine/)
})

test("a child Json-array argument is one Json value, never mistaken for Content", async () => {
  const { memory, input } = boot()
  const argument: Json = [1, { nested: [true, "value"] }]
  const model = new TableModel(() => instruction("call", { system: "child.md", base: "head", argument }))
  const processor = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: input })
  const waiting = await processor.step()
  const request = waiting.requests?.[0]
  assert.ok(request)
  const frame = forkRequest(memory, request)

  const child = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: frame })
  assert.equal(child.context().argument?.text, '[1,{"nested":[true,"value"]}]')
  assert.match(child.context().system.text, /argument #[0-9a-f]{12,64}\n\[1,\{"nested":\[true,"value"\]\}\]/)
})

test("CALL has no second handle: an extra future field is an ordinary slot fault", async () => {
  const { memory, input } = boot()
  const model = new TableModel(() => instruction("call", { system: "child.md", base: "head", future: "extra" }))
  const processor = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: input })

  const settled = await processor.step()

  assert.equal(settled.requests, undefined)
  const result = memory.get(settled.head)
  const fault = result?.body.kind === "result" ? result.body.content.find((part) => part.kind === "json") : undefined
  assert.match(JSON.stringify(fault), /call does not take.*future/)
})

test("a zipped Block names its own lawful continuation operand", () => {
  const { memory, genesis } = boot()
  const input = memory.append(BlockDraft.input(text("evidence ".repeat(20)), genesis))
  const processor = new Processor({ limits: { ...PROCESSOR_LIMITS, zipper: 40 }, memory, model: new TableModel(() => halt()), head: input })

  const message = processor.context().messages.find((held) => held.address.equals(input))
  const projected = message?.content.find((held) => held.type === "text")

  assert.ok(projected?.type === "text")
  assert.match(projected.text, /full Block: load #[0-9a-f]{12,64} with offset 0/)
})

test("STORE writes canonical Content, resolves block labels, and can form a Tree", async () => {
  const { memory, childSystem, input } = boot()
  const model = new TableModel(() => instruction("store", storeContent([
      { kind: "json", value: { tree: ["child"] } },
      { kind: "block", block: "child.md" },
  ])))
  const processor = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: input })

  await processor.step()

  const result = memory.get(processor.snapshot())
  assert.equal(result?.body.kind, "result")
  const value = result?.body.kind === "result" ? result.body.content.find((part) => part.kind === "block") : undefined
  assert.ok(value?.kind === "block")
  const tree = memory.get(value.block)
  assert.ok(tree)
  assert.equal(Tree.from(tree).get("child")?.equals(childSystem), true)
  assert.deepEqual(tree.parents, [childSystem])
  const request = requestOf(memory, result)
  const args = request?.body.kind === "output" ? callsOf(request.body.items)[0]?.args : undefined
  assert.match(JSON.stringify(args), /"block":"#[0-9a-f]{12,64}"/)
})

test("STORE evaluates one ordered finite DAG and returns only its roots", async () => {
  const { memory, input } = boot()
  const model = new TableModel(() => instruction("store", {
    blocks: [
      { content: [{ kind: "text", text: "first" }] },
      { content: [{ kind: "text", text: "second" }] },
      { content: [
        { kind: "json", value: { tree: ["item-01", "item-02"] } },
        { kind: "block", block: 0 },
        { kind: "block", block: 1 },
      ] },
    ],
  }))
  const processor = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: input })

  await processor.step()

  const result = memory.get(processor.snapshot())
  assert.equal(result?.body.kind, "result")
  const status = result?.body.kind === "result" ? result.body.content[0] : undefined
  assert.deepEqual(status, { kind: "json", value: { ok: true } })
  const roots = result?.body.kind === "result" ? result.body.content.filter((part) => part.kind === "block") : []
  assert.equal(roots.length, 1)
  const queue = roots[0]?.kind === "block" ? memory.get(roots[0].block) : undefined
  assert.ok(queue)
  const tree = Tree.from(queue)
  assert.equal(memory.get(tree.get("item-01") as NonNullable<ReturnType<typeof tree.get>>)?.content[0]?.kind, "text")
  assert.equal(memory.get(tree.get("item-02") as NonNullable<ReturnType<typeof tree.get>>)?.content[0]?.kind, "text")
  const shown = processor.context().messages.findLast((message) => message.role === "tool")?.content.find((block) => block.type === "tool_result")
  assert.ok(shown?.type === "tool_result")
  assert.match(shown.content, /stored #[0-9a-f]{12,64}/)
  assert.match(shown.content, /item-01 #[0-9a-f]{12,64}/)
  assert.match(shown.content, /item-02 #[0-9a-f]{12,64}/)
  assert.doesNotMatch(shown.content, /\bfirst\b|\bsecond\b/)
  const request = requestOf(memory, result)
  const call = request?.body.kind === "output" ? callsOf(request.body.items)[0] : undefined
  assert.match(JSON.stringify(call?.args), /"block":0,"kind":"block"/)
  assert.doesNotMatch(JSON.stringify(call?.args), /"block":"[01]"/)
  assert.equal(request?.parents.some((parent) => roots[0]?.kind === "block" && parent.equals(roots[0].block)), false)
})

test("STORE canonicalizes unordered Tree pairs without asking the model to sort representation", async () => {
  const { memory, input } = boot()
  const briefs = ["market-state", "key-players", "use-cases", "trends", "forecast"]
  const labels = ["market-state", "key-players", "use-cases", "trends", "forecast"]
  const model = new TableModel(() => instruction("store", {
    blocks: [
      ...briefs.map((brief) => ({ content: [{ kind: "text", text: brief }] })),
      { content: [
        { kind: "json", value: { tree: labels } },
        ...labels.map((_label, block) => ({ kind: "block", block })),
      ] },
    ],
  }))
  const processor = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: input })

  await processor.step()

  const result = memory.get(processor.snapshot())
  assert.equal(result?.body.kind, "result")
  const root = result.body.content.find((part) => part.kind === "block")
  assert.ok(root?.kind === "block")
  const tree = Tree.from(memory.get(root.block) as NonNullable<ReturnType<typeof memory.get>>)
  assert.deepEqual(tree.entries.map((entry) => entry.label), ["forecast", "key-players", "market-state", "trends", "use-cases"])
  for (const label of labels) {
    const address = tree.get(label)
    assert.ok(address)
    assert.deepEqual(memory.get(address)?.content, text(label))
  }
  const request = requestOf(memory, result)
  const args = request?.body.kind === "output" ? callsOf(request.body.items)[0]?.args as Readonly<{ blocks?: readonly Json[] }> | undefined : undefined
  assert.deepEqual(args?.blocks?.[5], {
    content: [
      { kind: "json", value: { tree: ["forecast", "key-players", "market-state", "trends", "use-cases"] } },
      { kind: "block", block: 4 },
      { kind: "block", block: 1 },
      { kind: "block", block: 0 },
      { kind: "block", block: 3 },
      { kind: "block", block: 2 },
    ],
  })
})

test("STORE treats a numeric string as an exact visible label, never as a local index", async () => {
  const memory = volatileMemory()
  const namespace = NamespaceFixture.create(memory, "machine doctrine", { "0": text("visible zero") })
  const zero = namespace.entries["0"] as NonNullable<(typeof namespace.entries)[string]>
  const genesis = namespace.tag()
  const input = memory.append(BlockDraft.input(text("hello"), genesis))
  const model = new TableModel(() => instruction("store", {
    blocks: [{ content: [{ kind: "block", block: "0" }] }],
  }))
  const processor = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: input })

  await processor.step()

  const result = memory.get(processor.snapshot())
  const root = result?.body.kind === "result" ? result.body.content.find((part) => part.kind === "block") : undefined
  assert.ok(root?.kind === "block")
  assert.deepEqual(memory.get(root.block)?.content, [{ kind: "block", block: zero }])
  const request = requestOf(memory, result)
  const args = request?.body.kind === "output" ? callsOf(request.body.items)[0]?.args : undefined
  assert.match(JSON.stringify(args), /"block":"#[0-9a-f]{12,64}"/)
})

test("STORE follows a singleton result receipt in a block value position", async () => {
  const { memory, input } = boot()
  let receipt: string | undefined
  const model = new TableModel((_context, at) => {
    if (at === 0) return instruction("store", storeText("the queue"))
    assert.ok(receipt)
    return instruction("store", storeContent([
      { kind: "json", value: { tree: ["queue"] } },
      { kind: "block", block: receipt },
    ]))
  })
  const processor = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: input })

  await processor.step()
  const first = memory.get(processor.snapshot())
  assert.equal(first?.body.kind, "result")
  const queue = first?.body.kind === "result" ? first.body.content.find((part) => part.kind === "block") : undefined
  assert.ok(queue?.kind === "block")
  receipt = `#${first.address.digest.slice(0, 12)}`

  await processor.step()
  const second = memory.get(processor.snapshot())
  const root = second?.body.kind === "result" ? second.body.content.find((part) => part.kind === "block") : undefined
  assert.ok(root?.kind === "block")
  const checkpoint = memory.get(root.block)
  assert.ok(checkpoint)
  assert.equal(Tree.from(checkpoint).get("queue")?.equals(queue.block), true)
  assert.equal(Tree.from(checkpoint).get("queue")?.equals(first.address), false)
})

test("STORE refuses a plural result receipt in one block value position", async () => {
  const { memory, input } = boot()
  let receipt: string | undefined
  const model = new TableModel((_context, at) => {
    if (at === 0) return instruction("store", {
      blocks: [
        { content: [{ kind: "text", text: "left" }] },
        { content: [{ kind: "text", text: "right" }] },
      ],
    })
    assert.ok(receipt)
    return instruction("store", storeContent([{ kind: "block", block: receipt }]))
  })
  const processor = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: input })

  await processor.step()
  const first = memory.get(processor.snapshot())
  assert.equal(first?.body.kind, "result")
  receipt = `#${first.address.digest.slice(0, 12)}`

  await processor.step()
  const second = memory.get(processor.snapshot())
  const status = second?.body.kind === "result" ? second.body.content.find((part) => part.kind === "json") : undefined
  assert.match(JSON.stringify(status), /names 2 values; one block part requires exactly one/)
})

test("STORE follows singleton shells before refusing their plural fixed point", async () => {
  const { memory, input } = boot()
  let plural: string | undefined
  let wrapper: string | undefined
  const model = new TableModel((_context, at) => {
    if (at === 0) return instruction("store", { blocks: [{ content: [{ kind: "text", text: "left" }] }, { content: [{ kind: "text", text: "right" }] }] })
    if (at === 1) {
      assert.ok(plural)
      return instruction("set_base", { address: plural })
    }
    assert.ok(wrapper)
    return instruction("store", storeContent([{ kind: "block", block: wrapper }]))
  })
  const processor = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: input })

  await processor.step()
  plural = `#${processor.snapshot().digest.slice(0, 12)}`
  await processor.step()
  wrapper = `#${processor.snapshot().digest.slice(0, 12)}`
  await processor.step()

  const result = memory.get(processor.snapshot())
  assert.match(JSON.stringify(result?.content), /names 2 values; one block part requires exactly one/)
})

test("STORE never reinterprets a local integer as a collapsed address", async () => {
  const { memory, input } = boot()
  let value: ReturnType<typeof memory.append> | undefined
  for (let at = 0; at < 10_000; at += 1) {
    const candidate = memory.append(BlockDraft.data(text(`numeric short ${at}`)))
    if (/^[1-9][0-9]{11}$/.test(candidate.digest.slice(0, 12))) {
      value = candidate
      break
    }
  }
  assert.ok(value)
  const visible = memory.append(BlockDraft.input([{ kind: "block", block: value }], input))
  const collapsed = Number(value.digest.slice(0, 12))
  const model = new TableModel(() => instruction("store", storeContent([{ kind: "block", block: collapsed }])))
  const processor = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: visible })

  await processor.step()

  const result = memory.get(processor.snapshot())
  const fault = result?.body.kind === "result" ? result.body.content.find((part) => part.kind === "json") : undefined
  assert.match(JSON.stringify(fault), /local to this call and must name an earlier draft/)
  const request = requestOf(memory, result)
  const args = request?.body.kind === "output" ? callsOf(request.body.items)[0]?.args : undefined
  assert.match(JSON.stringify(args), new RegExp(`"block":${collapsed}`))
})

test("STORE validates the whole topological literal before appending any draft", async () => {
  const { memory, input } = boot()
  const orphan = volatileMemory().append(BlockDraft.data(text("must not stand")))
  const model = new TableModel(() => instruction("store", {
    blocks: [
      { content: [{ kind: "block", block: 1 }] },
      { content: [{ kind: "text", text: "must not stand" }] },
    ],
  }))
  const processor = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: input })

  await processor.step()

  const result = memory.get(processor.snapshot())
  const fault = result?.body.kind === "result" ? result.body.content.find((part) => part.kind === "json") : undefined
  assert.match(JSON.stringify(fault), /local to this call and must name an earlier draft/)
  assert.equal(memory.contains(orphan), false)
})

test("STORE lifts a scalar draft by the published blocks array schema", async () => {
  const { memory, input } = boot()
  const model = new TableModel(() => instruction("store", {
    blocks: { content: { kind: "text", text: "one" } },
  }))
  const processor = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: input })

  await processor.step()

  const result = memory.get(processor.snapshot())
  assert.equal(result?.body.kind, "result")
  const request = requestOf(memory, result)
  const args = request?.body.kind === "output" ? callsOf(request.body.items)[0]?.args : undefined
  assert.deepEqual(args, { blocks: [{ content: [{ kind: "text", text: "one" }] }] })
  const value = result?.body.kind === "result" ? result.body.content.find((part) => part.kind === "block") : undefined
  assert.ok(value?.kind === "block")
  assert.deepEqual(memory.get(value.block)?.content, [{ kind: "text", text: "one" }])
})

test("STORE accepts scalar content and records the same canonical singleton Content vector", async () => {
  const { memory, input } = boot()
  const model = new TableModel(() => instruction("store", {
    blocks: [{ content: { kind: "text", text: "one" } }],
  }))
  const processor = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: input })

  await processor.step()

  const result = memory.get(processor.snapshot())
  assert.equal(result?.body.kind, "result")
  const request = requestOf(memory, result)
  assert.deepEqual(request?.body.kind === "output" ? callsOf(request.body.items)[0]?.args : undefined, {
    blocks: [{ content: [{ kind: "text", text: "one" }] }],
  })
  const value = result?.body.kind === "result" ? result.body.content.find((part) => part.kind === "block") : undefined
  assert.ok(value?.kind === "block")
  assert.deepEqual(memory.get(value.block)?.content, [{ kind: "text", text: "one" }])
})

test("STORE derives a one-property draft from anonymous content but refuses an undeclared item wrapper", async () => {
  const { memory, input } = boot()
  const model = new TableModel((_context, at) => at === 0
    ? instruction("store", { blocks: [[{ kind: "text", text: "old form" }]] })
    : instruction("store", { blocks: [{ content: [{ kind: "text", text: "A" }, { item: { kind: "text", text: "B" } }] }] }))
  const processor = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: input })

  await processor.step()
  const oldResult = memory.get(processor.snapshot())
  const oldRequest = requestOf(memory, oldResult)
  assert.deepEqual(oldRequest?.body.kind === "output" ? callsOf(oldRequest.body.items)[0]?.args : undefined, {
    blocks: [{ content: [{ kind: "text", text: "old form" }] }],
  })
  const oldValue = oldResult?.body.kind === "result" ? oldResult.body.content.find((part) => part.kind === "block") : undefined
  assert.ok(oldValue?.kind === "block")
  assert.deepEqual(memory.get(oldValue.block)?.content, [{ kind: "text", text: "old form" }])

  await processor.step()
  const itemResult = memory.get(processor.snapshot())
  const itemFault = itemResult?.body.kind === "result" ? itemResult.body.content.find((part) => part.kind === "json") : undefined
  assert.match(JSON.stringify(itemFault), /content\/item wrappers are not parts/)
})

test("STORE refuses a wrapped Tree manifest instead of repairing it", async () => {
  const { memory, input } = boot()
  const model = new TableModel(() => instruction("store", {
    blocks: [
      { content: [{ kind: "text", text: "the one entry" }] },
      { content: [
        { kind: "json", value: { tree: { item: ["entry"] } } },
        { kind: "block", block: 0 },
      ] },
    ],
  }))
  const processor = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: input })

  await processor.step()
  const result = memory.get(processor.snapshot())
  const verdict = result?.body.kind === "result" ? result.body.content.find((part) => part.kind === "json") : undefined
  assert.match(JSON.stringify(verdict), /tree manifest must contain one string array/)
  const request = requestOf(memory, result)
  const args = request?.body.kind === "output" ? callsOf(request.body.items)[0]?.args : undefined
  const recorded = (args as { blocks?: readonly { content?: readonly Json[] }[] })?.blocks?.[1]?.content?.[0]
  assert.deepEqual(recorded, { kind: "json", value: { tree: { item: ["entry"] } } })
})

test("STORE teaches the malformed draft before the manifest's arity: a mangled trailing part names its own repair", async () => {
  // the live class: an upstream serializer mangled the tree's block parts
  // into {"$text":"0"} drafts — the arity fault on the manifest taught
  // "trees are broken" while the real repair was the part's shape
  const { memory, input } = boot()
  const model = new TableModel(() => instruction("store", {
    blocks: [
      { content: [{ kind: "text", text: "the note" }] },
      { content: [{ kind: "json", value: { tree: ["note"] } }] },
      { $text: "0" },
    ],
  }))
  const processor = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: input })

  await processor.step()
  const result = memory.get(processor.snapshot())
  const fault = result?.body.kind === "result" ? result.body.content.find((part) => part.kind === "json") : undefined
  assert.match(JSON.stringify(fault), /store blocks\[2\] must be exactly \{ content: Part \| Part\[\] \}/)
})

test("STORE refuses a Part flattened beside its owning draft", async () => {
  const { memory, input } = boot()
  const model = new TableModel(() => instruction("store", {
    blocks: [
      { content: [{ kind: "text", text: "item" }] },
      { kind: "block", block: "tag" },
    ],
  }))
  const processor = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: input })

  await processor.step()

  const result = memory.get(processor.snapshot())
  assert.equal(result?.body.kind, "result")
  const fault = result?.body.kind === "result" ? result.body.content.find((part) => part.kind === "json") : undefined
  assert.match(JSON.stringify(fault), /store blocks\[1\] must be exactly/)
})

test("STORE identifies an ownerless leading Part before resolving its operand", async () => {
  const { memory, input } = boot()
  const model = new TableModel(() => instruction("store", {
    blocks: [{ kind: "block", block: "#aaaaaaaaaaaa" }],
  }))
  const processor = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: input })

  await processor.step()

  const result = memory.get(processor.snapshot())
  const fault = result?.body.kind === "result" ? result.body.content.find((part) => part.kind === "json") : undefined
  assert.match(JSON.stringify(fault), /blocks\[0\] is a content part without a preceding draft/)
})

test("STORE takes roots after content-addressed drafts collapse", async () => {
  const { memory, input } = boot()
  const model = new TableModel(() => instruction("store", {
    blocks: [
      { content: [{ kind: "text", text: "same" }] },
      { content: [{ kind: "text", text: "same" }] },
      { content: [{ kind: "block", block: 0 }] },
    ],
  }))
  const processor = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: input })

  await processor.step()

  const result = memory.get(processor.snapshot())
  const roots = result?.body.kind === "result" ? result.body.content.filter((part) => part.kind === "block") : []
  assert.equal(roots.length, 1)
  const root = roots[0]?.kind === "block" ? memory.get(roots[0].block) : undefined
  assert.equal(root?.parents.length, 1)
  assert.equal(root?.parents[0]?.equals(volatileMemory().append(BlockDraft.data(text("same")))), true)
})

test("a declared Tree is canonical or the whole STORE literal is refused before append", async () => {
  const { memory, input } = boot()
  const brief = "brief that must not become an unreachable partial write"
  const briefAddress = volatileMemory().append(BlockDraft.data(text(brief)))
  // the taught ARRAY wrapper resolves at recording (the residue witness
  // above); a wrapper holding no string array stays non-canonical and
  // the whole literal refuses atomically
  const model = new TableModel(() => instruction("store", {
    blocks: [
      { content: [{ kind: "text", text: brief }] },
      { content: [
        { kind: "json", value: { tree: { item: "queue-item-01" } } },
        { kind: "block", block: 0 },
      ] },
    ],
  }))
  const processor = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: input })

  await processor.step()

  const result = memory.get(processor.snapshot())
  assert.equal(result?.body.kind, "result")
  const fault = result?.body.kind === "result" ? result.body.content.find((part) => part.kind === "json") : undefined
  assert.match(JSON.stringify(fault), /tree manifest must contain one string array/)
  assert.equal(memory.contains(briefAddress), false)
})

test("a declared Sequence is ordered or the whole STORE literal is refused before append", async () => {
  const { memory, input } = boot()
  const value = "value that must not become an unreachable partial write"
  const valueAddress = volatileMemory().append(BlockDraft.data(text(value)))
  const model = new TableModel(() => instruction("store", {
    blocks: [
      { content: [{ kind: "text", text: value }] },
      { content: [
        { kind: "json", value: { sequence: false } },
        { kind: "block", block: 0 },
      ] },
    ],
  }))
  const processor = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: input })

  await processor.step()

  const result = memory.get(processor.snapshot())
  assert.equal(result?.body.kind, "result")
  const fault = result?.body.kind === "result" ? result.body.content.find((part) => part.kind === "json") : undefined
  assert.match(JSON.stringify(fault), /sequence manifest must be exactly/)
  assert.equal(memory.contains(valueAddress), false)
})

test("STORE preserves Sequence order and projects its derived positions", async () => {
  const { memory, input } = boot()
  const model = new TableModel(() => instruction("store", {
    blocks: [
      { content: [{ kind: "text", text: "alpha" }] },
      { content: [{ kind: "text", text: "beta" }] },
      { content: [
        { kind: "json", value: { sequence: true } },
        { kind: "block", block: 1 },
        { kind: "block", block: 0 },
        { kind: "block", block: 1 },
      ] },
    ],
  }))
  const processor = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: input })

  await processor.step()

  const result = memory.get(processor.snapshot())
  const roots = result?.body.kind === "result" ? result.body.content.filter((part) => part.kind === "block") : []
  assert.equal(roots.length, 1)
  const root = roots[0]?.kind === "block" ? memory.get(roots[0].block) : undefined
  assert.ok(root)
  const sequence = Sequence.from(root)
  assert.deepEqual(sequence.values.map((address) => memory.get(address)?.content[0]), [
    { kind: "text", text: "beta" },
    { kind: "text", text: "alpha" },
    { kind: "text", text: "beta" },
  ])
  const toolResult = processor.context().messages
    .find((message) => message.role === "tool")?.content
    .find((block) => block.type === "tool_result")
  assert.equal(toolResult?.type, "tool_result")
  assert.match(toolResult?.type === "tool_result" ? toolResult.content : "", /stored #[0-9a-f]+\n0 #[0-9a-f]+\n1 #[0-9a-f]+\n2 #[0-9a-f]+/)
  assert.doesNotMatch(toolResult?.type === "tool_result" ? toolResult.content : "", /sequence.*true/)
})

test("VIEW projects the root input and one model pass commits a terminal Block", async () => {
  const { memory, input } = boot()
  const model = new TableModel(() => halt("answer"))
  const processor = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: input })

  const result = await processor.step()

  assert.equal(result.halted, true)
  assert.equal(model.seen.length, 1)
  assert.match(model.seen[0]?.system.text ?? "", /machine doctrine/)
  assert.doesNotMatch(model.seen[0]?.system.text ?? "", /\bhead /)
  assert.doesNotMatch(model.seen[0]?.system.text ?? "", /"tools"/)
  assert.match(model.seen[0]?.system.text ?? "", /tag #[0-9a-f]+ · base #[0-9a-f]+/)
  assert.match(model.seen[0]?.system.text ?? "", /namespace entries/)
  assert.match(model.seen[0]?.system.text ?? "", /child\.md #[0-9a-f]+ · data/)
  assert.equal(model.seen[0]?.messages[0]?.address.equals(input), true)
  assert.deepEqual(model.seen[0]?.messages[0]?.content, [{ type: "text", text: "hello" }])
  assert.doesNotMatch(model.seen[0]?.system.text ?? "", /^\[#/)
  const output = memory.get(result.head)
  assert.equal(output?.body.kind, "output")
  assert.equal(output?.parents[0]?.equals(input), true)
})

test("a cut never promotes or pins operator input as an invocation argument", () => {
  const { memory, genesis, input: first } = boot()
  const firstAnswer = memory.append(BlockDraft.output(recordedHalt("old answer"), first))
  const current = memory.append(BlockDraft.input(text("actual task"), firstAnswer))
  const processInput = memory.append(BlockDraft.input(text("process noise"), current, "process"))
  const cut = memory.append(BlockDraft.output(recordedHalt("cut point"), processInput))
  const head = memory.append(BlockDraft.output(recordedHalt("after cut"), cut))

  const context = new ContextCompiler(memory, new Graph(memory), PROCESSOR_LIMITS).compile({ head, base: cut, tag: genesis })

  assert.doesNotMatch(context.system.text, /actual task/)
  assert.doesNotMatch(JSON.stringify(context.messages), /actual task/)
  assert.doesNotMatch(JSON.stringify(context.messages), /process noise/)
  assert.doesNotMatch(JSON.stringify(context.messages), /hello/)
})

test("loading a note admits the note's typed children to the next address table", () => {
  const { memory, genesis, input } = boot()
  const item = memory.append(BlockDraft.data(text("item body")))
  const note = memory.append(BlockDraft.data(text(`item-01 #${item.digest.slice(0, 12)}`), "processor", [item]))
  const request = memory.append(BlockDraft.output(recordedInstruction("load", load(`#${note.digest.slice(0, 12)}`)), input, "model", [note]))
  const result = memory.append(BlockDraft.result(request, [{ kind: "json", value: { ok: true } }, { kind: "block", block: note }], { at: 0, lead: request }))

  const context = new ContextCompiler(memory, new Graph(memory), PROCESSOR_LIMITS).compile({ head: result, base: input, tag: genesis })

  assert.equal([...context.addresses.values()].some((address) => address.equals(item)), true)
  assert.match(JSON.stringify(context.messages), /item-01 #[0-9a-f]+/)
})

test("lineage projection returns the first Block whose closure admits an address", () => {
  const { memory, input } = boot()
  const item = memory.append(BlockDraft.data(text("item")))
  const queue = memory.append(BlockDraft.data([{ kind: "block", block: item }]))
  const graph = new Graph(memory)
  assert.equal(new Lineage(memory, graph, input).project(item), undefined)
  const landing = memory.append(BlockDraft.output(recordedHalt("landing"), input, "processor", [queue]))
  const head = memory.append(BlockDraft.output(recordedHalt(), landing))
  const lineage = new Lineage(memory, graph, head)

  assert.equal(lineage.project(input)?.equals(input), true)
  assert.equal(lineage.project(queue)?.equals(landing), true)
  assert.equal(lineage.project(item)?.equals(landing), true)
  const extended = memory.append(BlockDraft.output(recordedHalt("later"), head))
  assert.equal(new Lineage(memory, graph, extended).project(item)?.equals(landing), true)
})

test("a graph-closed checkpoint restores its queue and artifact after a wordless cut", async () => {
  const memory = volatileMemory()
  const namespace = NamespaceFixture.create(memory, "machine doctrine", { "child.md": text("child doctrine") })
  const genesis = namespace.tag([], "model", text("research task"))
  let item: ReturnType<typeof memory.append> | undefined
  let queue: ReturnType<typeof memory.append> | undefined
  let artifact: ReturnType<typeof memory.append> | undefined
  let checkpoint: ReturnType<typeof memory.append> | undefined
  const visibleWord = (context: Context, address: ReturnType<typeof memory.append>): string | undefined => (
    [...context.addresses].find(([, held]) => held.equals(address))?.[0]
  )
  const model = new TableModel((context, at) => {
    if (at === 0) return instruction("store", storeText("item body"))
    if (at === 1) {
      item = [...context.addresses.values()].find((address) => memory.get(address)?.content.some((part) => part.kind === "text" && part.text === "item body"))
      assert.ok(item)
      const itemWord = visibleWord(context, item)
      assert.ok(itemWord)
      return instruction("store", storeContent([{ kind: "json", value: { tree: ["item-01"] } }, { kind: "block", block: itemWord }]))
    }
    if (at === 2) {
      queue = [...context.addresses.values()].find((address) => Tree.of(memory.get(address))?.get("item-01")?.equals(item as NonNullable<typeof item>) === true)
      assert.ok(queue)
      return instruction("store", storeText("completed item"))
    }
    if (at === 3) {
      assert.ok(queue)
      artifact = [...context.addresses.values()].find((address) => memory.get(address)?.content.some((part) => part.kind === "text" && part.text === "completed item"))
      assert.ok(artifact)
      const queueWord = visibleWord(context, queue)
      const artifactWord = visibleWord(context, artifact)
      assert.ok(queueWord)
      assert.ok(artifactWord)
      return instruction("store", storeContent([
          { kind: "json", value: { tree: ["queue", "result.item-01"] } },
          { kind: "block", block: queueWord },
          { kind: "block", block: artifactWord },
      ]))
    }
    if (at === 4) {
      checkpoint = [...context.addresses.values()].find((address) => Tree.of(memory.get(address))?.get("queue")?.equals(queue as NonNullable<typeof queue>) === true)
      assert.ok(checkpoint)
      const checkpointWord = visibleWord(context, checkpoint)
      assert.ok(checkpointWord)
      return instruction("set_base", { address: checkpointWord }, "")
    }
    if (at === 5) {
      assert.match(context.system.text, /---\n\nargument #[0-9a-f]+\nresearch task/)
      assert.doesNotMatch(JSON.stringify(context.messages), /research task/)
      assert.ok(checkpoint)
      const checkpointWord = visibleWord(context, checkpoint)
      assert.ok(checkpointWord)
      return instruction("load", load(checkpointWord))
    }
    if (at === 6) {
      assert.ok(queue)
      assert.ok(artifact)
      assert.equal([...context.addresses.values()].some((address) => address.equals(queue as NonNullable<typeof queue>)), true)
      assert.equal([...context.addresses.values()].some((address) => address.equals(artifact as NonNullable<typeof artifact>)), true)
      assert.equal(context.addresses.get("queue")?.equals(queue), true)
      assert.equal(context.addresses.get("result.item-01")?.equals(artifact), true)
      return instruction("load", load("queue"))
    }
    assert.ok(item)
    assert.equal([...context.addresses.values()].some((address) => address.equals(item as NonNullable<typeof item>)), true)
    assert.equal(context.addresses.get("item-01")?.equals(item), true)
    assert.match(JSON.stringify(context.messages), /item-01 #[0-9a-f]+/)
    return halt("done")
  })
  const processor = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: genesis })

  const result = await processor.run({ maxSteps: 8 })

  assert.equal(result.halted, true)
  assert.equal(result.steps, 8)
  assert.ok(checkpoint)
  const projected = new Lineage(memory, new Graph(memory), result.head).project(checkpoint)
  assert.ok(projected)
  assert.equal(processor.registers.base.equals(projected), true)
})

test("CALL projects a visible value onto the caller lineage and restores the same frame", async () => {
  const { memory, childSystem, input } = boot()
  const value = memory.append(BlockDraft.data(text("child base")))
  const landing = memory.append(BlockDraft.input([{ kind: "block", block: value }], input))
  const model = new TableModel((context) => {
    const system = [...context.addresses].find(([, address]) => address.equals(childSystem))?.[0]
    const base = [...context.addresses].find(([, address]) => address.equals(value))?.[0]
    assert.ok(system)
    assert.ok(base)
    return instruction("call", { system, base, argument: "child" })
  })
  const processor = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: landing })

  const waiting = await processor.step()
  assert.equal(processor.registers.frame, undefined)
  const request = waiting.requests?.[0]
  assert.ok(request)
  const frame = forkRequest(memory, request)
  const restored = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: frame })
  assert.equal(restored.registers.base.value, landing.value)
})

test("restore preserves base and frame through child input, and output exposes the child head without a private return", async () => {
  const { memory, childSystem, input } = boot()
  const model = new TableModel((context, at) => {
    if (at === 0) {
      const system = [...context.addresses].find(([, address]) => address.equals(childSystem))?.[0]
      assert.ok(system)
      return instruction("call", { system, base: "head", argument: "child argument" })
    }
    return halt(at === 1 ? "child value" : "root value")
  })
  const processor = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: input })

  const waiting = await processor.step()
  assert.equal(processor.registers.frame, undefined)
  const request = waiting.requests?.[0]
  assert.ok(request)
  const frame = forkRequest(memory, request)

  const delivered = memory.append(BlockDraft.input(text("inside child"), frame))
  const restored = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: delivered })
  assert.equal(restored.registers.head.equals(delivered), true)
  assert.equal(restored.registers.base.equals(frame), true)
  assert.equal(restored.registers.frame?.equals(frame), true)
  assert.match(restored.context().system.text, /child doctrine/)
  assert.doesNotMatch(restored.context().system.text, /\bhead /)
  assert.match(restored.context().system.text, /tag #[0-9a-f]+ · frame #[0-9a-f]+ · base #[0-9a-f]+/)
  assert.match(restored.context().system.text, /---\n\nargument #[0-9a-f]+\nchild argument$/)
  assert.doesNotMatch(JSON.stringify(restored.context().messages), /child argument/)
  assert.match(JSON.stringify(restored.context().messages), /inside child/)

  const completed = await restored.step()
  assert.equal(completed.halted, false)
  assert.equal(restored.registers.frame?.equals(frame), true)
  const childOutput = memory.get(completed.head)
  assert.equal(childOutput?.body.kind, "output")
  assert.match(JSON.stringify(childOutput?.content), /child value/)
  const childClosure = new Graph(memory).closure([completed.head]).entries
  assert.equal(childClosure.some((entry) => entry instanceof Block && entry.body.kind === "result" && entry.body.call?.equals(frame) === true), false)
})

test("SET_BASE is restored from its result Block without hidden state", async () => {
  const { memory, input } = boot()
  const second = memory.append(BlockDraft.input(text("second"), input))
  const model = new TableModel((context) => {
    const address = [...context.addresses].find(([, held]) => held.equals(input))?.[0]
    assert.ok(address)
    return instruction("set_base", { address }, "")
  })
  const processor = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: second })

  await processor.step()
  assert.equal(processor.registers.base.equals(input), true)
  const result = memory.get(processor.snapshot())
  const request = requestOf(memory, result)
  assert.equal(request?.parents.some((parent) => parent.equals(input)), true)
  assert.deepEqual(result?.body.kind === "result" ? result.body.content : undefined, [
    { kind: "json", value: { ok: true } },
    { kind: "block", block: input },
  ])
  assert.equal(result?.parents.some((parent) => parent.equals(input)), true)
  const restored = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: processor.snapshot() })
  assert.equal(restored.registers.base.equals(input), true)
  assert.equal(restored.registers.head.equals(processor.registers.head), true)
})

test("a late tool result advances only head and cannot restore an older base snapshot", () => {
  const { memory, genesis, input } = boot()
  const request = memory.append(BlockDraft.output(recordedInstruction("probe", {}), input, "model"))
  const word = memory.append(BlockDraft.input(text("while probe runs"), request))
  const move = memory.append(BlockDraft.output(recordedInstruction("set_base", { address: `#${input.digest.slice(0, 12)}` }), word, "model", [input]))
  const moved = memory.append(BlockDraft.result(move, valueContent(input), { at: 0, lead: move }))
  const late = memory.append(BlockDraft.result(request, [{ kind: "json", value: { ok: true } }], { at: 0, lead: moved }))

  const restored = new Processor({ limits: PROCESSOR_LIMITS, memory, model: new TableModel(() => halt()), head: late })

  assert.equal(restored.registers.head.equals(late), true)
  assert.equal(restored.registers.base.equals(input), true)
  assert.equal(restored.registers.tag.equals(genesis), true)
})

test("a child return merges into the caller's current registers instead of its launch snapshot", async () => {
  const { memory, childSystem, genesis, input } = boot()
  const model = new TableModel((context) => {
    const system = [...context.addresses].find(([, address]) => address.equals(childSystem))?.[0]
    assert.ok(system)
    return instruction("call", { system, base: "head", argument: "child" })
  })
  const caller = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: input })
  const started = await caller.step()
  const request = started.requests?.[0]
  assert.ok(request)
  const frame = forkRequest(memory, request)
  const receipt = memory.append(BlockDraft.result(request.output, valueContent(frame), { at: request.at, lead: request.output }))
  const move = memory.append(BlockDraft.output(recordedInstruction("set_base", { address: `#${input.digest.slice(0, 12)}` }), receipt, "model", [input]))
  const moved = memory.append(BlockDraft.result(move, valueContent(input), { at: 0, lead: move }))
  const childHead = memory.append(BlockDraft.output(recordedHalt("child value"), frame))
  const returned = memory.append(BlockDraft.result(undefined, [{ kind: "block", block: childHead }], { lead: moved }))
  assert.deepEqual(memory.get(returned)?.parents, [moved, childHead])

  const restored = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: returned })

  assert.equal(restored.registers.head.equals(returned), true)
  assert.equal(restored.registers.base.equals(input), true)
  assert.equal(restored.registers.tag.equals(genesis), true)
  assert.equal(restored.registers.frame, undefined)
})

test("SET_BASE is idempotent at the standing base", async () => {
  const { memory, genesis, input } = boot()
  const model = new TableModel((context) => {
    const address = [...context.addresses].find(([, held]) => held.equals(genesis))?.[0]
    assert.ok(address)
    return instruction("set_base", { address }, "")
  })
  const processor = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: input })

  await processor.step()

  assert.equal(processor.registers.base.equals(genesis), true)
  const result = memory.get(processor.snapshot())
  assert.deepEqual(result?.body.kind === "result" ? result.body.content : undefined, [
    { kind: "json", value: { ok: true } },
    { kind: "block", block: genesis },
  ])
  const restored = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: processor.snapshot() })
  assert.equal(restored.registers.base.equals(genesis), true)
})

test("STORE keeps address-shaped text inert and refuses an unknown typed block", async () => {
  const { memory, input } = boot()
  const model = new TableModel((_context, at) => {
    if (at === 0) return instruction("store", storeText("durable note"))
    if (at === 1) return instruction("store", storeText("guessed #aaaaaaaaaaaa"))
    if (at === 2) return instruction("store", storeContent([{ kind: "block", block: "#aaaaaaaaaaaa" }]))
    return halt()
  })
  const processor = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: input })

  await processor.step()
  const storedPair = memory.get(processor.snapshot())
  assert.equal(storedPair?.body.kind, "result")
  assert.equal(storedPair?.body.kind === "result" && storedPair.body.content.some((part) => part.kind === "block"), true)

  await processor.step()
  const inertPair = memory.get(processor.snapshot())
  const inert = inertPair?.body.kind === "result" ? inertPair.body.content.find((part) => part.kind === "block") : undefined
  assert.ok(inert?.kind === "block")
  assert.deepEqual(memory.get(inert.block)?.content, text("guessed #aaaaaaaaaaaa"))

  await processor.step()
  const trapped = memory.get(processor.snapshot())
  assert.equal(trapped?.body.kind, "result")
  const fault = trapped?.body.kind === "result" ? trapped.body.content.find((part) => part.kind === "json") : undefined
  assert.match(JSON.stringify(fault), /address_not_found/)
})

test("LOAD reads every block admitted to the finite address table", async () => {
  const { memory, childSystem, input } = boot()
  const model = new TableModel((context) => {
    const address = [...context.addresses].find(([, held]) => held.equals(childSystem))?.[0]
    assert.ok(address)
    return instruction("load", { from: address })
  })
  const processor = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: input })

  await processor.step()

  const result = memory.get(processor.snapshot())
  assert.equal(result?.body.kind, "result")
  assert.equal(result?.body.kind === "result" && result.body.content.some((part) => part.kind === "block" && part.block.equals(childSystem)), true)
  const request = requestOf(memory, result)
  assert.equal(request?.parents.some((parent) => parent.equals(childSystem)), true)
  const args = request?.body.kind === "output" ? callsOf(request.body.items)[0]?.args : undefined
  assert.deepEqual(args, { from: [`#${childSystem.digest.slice(0, 12)}`] })
  assert.match(JSON.stringify(processor.context().messages), /child doctrine/)
})

test("LOAD samples a register designation and records only its concrete address", async () => {
  const { memory, input } = boot()
  const model = new TableModel(() => instruction("load", { from: ["head"] }))
  const processor = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: input })

  await processor.step()

  const result = memory.get(processor.snapshot())
  assert.equal(result?.body.kind, "result")
  assert.equal(result?.body.kind === "result" && result.body.content.some((part) => part.kind === "block" && part.block.equals(input)), true)
  const request = requestOf(memory, result)
  const args = request?.body.kind === "output" ? callsOf(request.body.items)[0]?.args : undefined
  assert.deepEqual(args, { from: [`#${input.digest.slice(0, 12)}`] })
  assert.equal(request?.parents[0]?.equals(input), true)
  assert.doesNotMatch(JSON.stringify(args), /head/)
})

test("LOAD reads an ordered vector in one result", async () => {
  const { memory, genesis } = boot()
  const first = memory.append(BlockDraft.data(text("first")))
  const second = memory.append(BlockDraft.data(text("second")))
  const input = memory.append(BlockDraft.input([{ kind: "block", block: first }, { kind: "block", block: second }], genesis))
  const model = new TableModel((context) => {
    const word = (address: typeof first): string => {
      const found = [...context.addresses].find(([, held]) => held.equals(address))?.[0]
      assert.ok(found)
      return found
    }
    return instruction("load", load(word(first), word(second)))
  })
  const processor = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: input })

  await processor.step()

  const result = memory.get(processor.snapshot())
  assert.equal(result?.body.kind, "result")
  assert.deepEqual(result?.body.kind === "result" ? result.body.content : undefined, [
    { kind: "json", value: { ok: true, at: 0 } },
    { kind: "block", block: first },
    { kind: "json", value: { ok: true, at: 1 } },
    { kind: "block", block: second },
  ])
})

test("LOAD reads a workspace path under a visible binding as that Tree folded by the remaining labels", async () => {
  const definition = { name: "admit", description: "admits one directory as a bound Tree", parameters: { type: "object" } }
  const { memory, input } = boot([definition])
  const leaf = memory.append(BlockDraft.data(text("#!/usr/bin/env bash\nprintf ready\n")))
  const scripts = new Tree([{ label: "start-server.sh", address: leaf }]).write(memory)
  const root = new Tree([{ label: "scripts", address: scripts }]).write(memory)
  const tool: Tool = {
    definition,
    invoke: () => Promise.resolve([
      { kind: "json", value: { ok: true, bindings: ["superpowers-src/skills/brainstorming"] } },
      { kind: "block", block: root },
    ]),
  }
  const seen: Address[] = []
  const model = new TableModel((context, at) => {
    if (at >= 2) {
      const last = context.messages.findLast((message) => message.role === "tool")?.address
      assert.ok(last)
      seen.push(last)
    }
    return at === 0
      ? instruction("admit", {})
      : at === 1
        ? instruction("load", { from: ["superpowers-src/skills/brainstorming/scripts/start-server.sh"] })
        : at === 2
          ? instruction("load", { from: ["superpowers-src/skills/nowhere/SKILL.md"] })
          : halt("done")
  })
  const processor = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: input, tools: new Tools([tool]) })

  const outcome = await processor.run({ maxSteps: 4 })
  assert.equal(outcome.halted, true)
  const [read, refused] = seen.map((address) => memory.get(address))
  assert.deepEqual(read?.body.kind === "result" ? read.body.content : undefined, [
    { kind: "json", value: { ok: true, at: 0 } },
    { kind: "block", block: leaf },
  ])
  const fault = refused?.body.kind === "result" ? refused.body.content.find((part) => part.kind === "json") : undefined
  assert.match(JSON.stringify(fault), /no visible binding is a prefix of this path/)
})

test("LOAD derives one immutable Tree descendant without widening Resolver", async () => {
  const { memory, genesis } = boot()
  const leaf = memory.append(BlockDraft.data(text("nested doctrine")))
  const nested = new Tree([{ label: "#abcdefabcdef", address: leaf }]).write(memory)
  const root = new Tree([{ label: "skills", address: nested }]).write(memory)
  const input = memory.append(BlockDraft.input([{ kind: "block", block: root }], genesis))
  const model = new TableModel((context) => {
    const from = [...context.addresses].find(([, address]) => address.equals(root))?.[0]
    assert.ok(from)
    return instruction("load", { from, path: ["skills", "#abcdefabcdef"] })
  })
  const processor = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: input })

  await processor.step()

  const result = memory.get(processor.snapshot())
  assert.deepEqual(result?.body.kind === "result" ? result.body.content : undefined, [
    { kind: "json", value: { ok: true, at: 0 } },
    { kind: "block", block: leaf },
  ])
  const request = requestOf(memory, result)
  assert.deepEqual(request?.body.kind === "output" ? callsOf(request.body.items)[0]?.args : undefined, {
    from: `#${root.digest.slice(0, 12)}`,
    path: ["skills", "#abcdefabcdef"],
  })
  assert.equal(request?.parents.some((parent) => parent.equals(root)), true)
  assert.equal(request?.parents.some((parent) => parent.equals(leaf)), true)
  assert.equal(request?.parents.some((parent) => parent.equals(nested)), false)
})

test("LOAD reads the window's own payload stub back: prose around one visible address names that address", async () => {
  // Witness (live tape 2026-09-02): the window printed `payload #e914… (text/plain, 110311 bytes; …)`
  // and the model wrote from: "payload #e914…" — refused as not visible.
  const { memory, genesis } = boot()
  const page = Payload.fromBytes(memory, new TextEncoder().encode("a fetched page\n"), "text/plain", "world").descriptor
  const input = memory.append(BlockDraft.input([{ kind: "block", block: page }], genesis))
  const word = `#${page.digest.slice(0, 12)}`
  const model = new TableModel((_context, at) => at === 0
    ? instruction("load", { from: `payload ${word}`, limit: 80 })
    : at === 1
      ? instruction("load", { from: [`${word} (text/plain, 15 bytes; body unread)`] })
      : instruction("load", { from: `${word} and #${"0".repeat(12)}`, limit: 80 }))
  const processor = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: input })

  await processor.step()
  let result = memory.get(processor.snapshot())
  let content = result?.body.kind === "result" ? result.body.content : []
  assert.deepEqual(content[1], { kind: "quote", block: page, offset: 0, end: 15 })

  await processor.step()
  result = memory.get(processor.snapshot())
  content = result?.body.kind === "result" ? result.body.content : []
  assert.deepEqual(content[1], { kind: "quote", block: page, offset: 0, end: 15 })

  // two tokens name nothing: the operand would be a guess
  await processor.step()
  result = memory.get(processor.snapshot())
  assert.match(JSON.stringify(result?.body.kind === "result" ? result.body.content : []), /is not visible/)
})

test("LOAD reads a value as text by its bytes, not its label, and refuses a page of a binary naming the operands the model wrote", async () => {
  // Witness (live tape 2026-09-02): an extensionless script admitted as
  // application/octet-stream refused `load {from, limit}` with "load offset
  // requires a text payload" — an operand the model never wrote, over a
  // value that was text.
  const { memory, genesis } = boot()
  const script = Payload.fromBytes(memory, new TextEncoder().encode("#!/usr/bin/env node\nconsole.log(1)\n"), "application/octet-stream", "world").descriptor
  const picture = Payload.fromBytes(memory, new Uint8Array([0x89, 0x50, 0x4e, 0x47]), "image/png", "world").descriptor
  const input = memory.append(BlockDraft.input([{ kind: "block", block: script }, { kind: "block", block: picture }], genesis))
  const scriptWord = `#${script.digest.slice(0, 12)}`
  const pictureWord = `#${picture.digest.slice(0, 12)}`
  const model = new TableModel((_context, at) => at === 0
    ? instruction("load", { from: scriptWord, limit: 80 })
    : instruction("load", { from: pictureWord, limit: 80 }))
  const processor = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: input })

  await processor.step()
  let result = memory.get(processor.snapshot())
  const page = result?.body.kind === "result" ? result.body.content : []
  assert.deepEqual(page[0], { kind: "json", value: { ok: true, at: 0, offset: 0, limit: 80, remaining: 0, line: { from: 1, to: 2, of: 2 } } })
  assert.deepEqual(page[1], { kind: "quote", block: script, offset: 0, end: 35 })

  await processor.step()
  result = memory.get(processor.snapshot())
  const fault = result?.body.kind === "result" ? result.body.content.find((part) => part.kind === "json") : undefined
  const message = fault?.kind === "json" && CanonicalCodec.isRecord(fault.value) && CanonicalCodec.isRecord(fault.value["error"]) ? fault.value["error"]["message"] : undefined
  assert.match(String(message), /^load limit and offset page a text value; this value is image\/png of 4 bytes and not UTF-8 text/)
  assert.doesNotMatch(String(message), /requires a text payload/)
})

test("LOAD path under a non-Tree names the value it hit and the mending act, and a missing label lists the Tree", async () => {
  // Witness (live tape 2026-09-02): the model spelled the admitted skill's
  // sibling file as `from` and SKILL.md as `path`, met "crosses a value that
  // is not a Tree", and never read either file from the Tree again.
  const definition = { name: "admit", description: "admits one directory as a bound Tree", parameters: { type: "object" } }
  const { memory, input } = boot([definition])
  const skill = memory.append(BlockDraft.data(text("# brainstorming\n")))
  const guide = Payload.fromBytes(memory, new TextEncoder().encode("# Visual Companion Guide\n"), "text/markdown", "world").descriptor
  const root = new Tree([{ label: "SKILL.md", address: skill }, { label: "visual-companion.md", address: guide }]).write(memory)
  const tool: Tool = {
    definition,
    invoke: () => Promise.resolve([
      { kind: "json", value: { ok: true, bindings: ["superpowers/skills/brainstorming"] } },
      { kind: "block", block: root },
    ]),
  }
  const seen: Address[] = []
  const model = new TableModel((context, at) => {
    if (at >= 2) {
      const last = context.messages.findLast((message) => message.role === "tool")?.address
      assert.ok(last)
      seen.push(last)
    }
    return at === 0
      ? instruction("admit", {})
      : at === 1
        ? instruction("load", { from: "superpowers/skills/brainstorming/visual-companion.md", path: ["SKILL.md"] })
        : at === 2
          ? instruction("load", { from: ["superpowers/skills/brainstorming/visual-companion.md/inner"] })
          : at === 3
            ? instruction("load", { from: "superpowers/skills/brainstorming", path: ["scripts/start-server.sh"] })
            : halt("done")
  })
  const processor = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: input, tools: new Tools([tool]) })

  const outcome = await processor.run({ maxSteps: 5 })
  assert.equal(outcome.halted, true)
  const faults = seen.map((address) => {
    const block = memory.get(address)
    const part = block?.body.kind === "result" ? block.body.content.find((held) => held.kind === "json") : undefined
    const value = part?.kind === "json" && CanonicalCodec.isRecord(part.value) && CanonicalCodec.isRecord(part.value["error"]) ? part.value["error"]["message"] : undefined
    return typeof value === "string" ? value : ""
  })
  assert.match(faults[0] ?? "", /^load path \["SKILL.md"\] descends from \(superpowers\/skills\/brainstorming\/visual-companion.md\), which is a text\/markdown Payload of \d+ bytes, not a Tree/)
  assert.match(faults[0] ?? "", /spell from as the Tree that holds "SKILL.md"/)
  assert.match(faults[1] ?? "", /^load path \["inner"\] descends label "visual-companion.md", which is a text\/markdown Payload/)
  assert.match(faults[2] ?? "", /does not stand in the selected Tree: from \(#[0-9a-f]{12}\) holds no label "scripts\/start-server.sh"; its labels are SKILL.md, visual-companion.md — a path item is one label/)
})

test("LOAD Tree selection refuses host-path sugar and ambiguous operations", async () => {
  const { memory, genesis } = boot()
  const leaf = memory.append(BlockDraft.data(text("nested doctrine")))
  const root = new Tree([{ label: "SKILL.md", address: leaf }]).write(memory)
  const other = new Tree([{ label: "other.md", address: leaf }]).write(memory)
  const input = memory.append(BlockDraft.input([{ kind: "block", block: root }, { kind: "block", block: other }], genesis))
  const word = `#${root.digest.slice(0, 12)}`
  const otherWord = `#${other.digest.slice(0, 12)}`
  const model = new TableModel((_context, at) => {
    if (at === 0) return instruction("load", { from: word, path: "skills/SKILL.md" })
    if (at === 1) return instruction("load", { from: word, path: ["SKILL.md"], to: word })
    return instruction("load", { from: [word, otherWord], path: ["SKILL.md"] })
  })
  const processor = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: input })

  await processor.step()
  let result = memory.get(processor.snapshot())
  assert.match(JSON.stringify(result?.body.kind === "result" ? result.body.content : undefined), /skills\/SKILL\.md.+does not stand/)

  await processor.step()
  result = memory.get(processor.snapshot())
  assert.match(JSON.stringify(result?.body.kind === "result" ? result.body.content : undefined), /load takes either path .* or to/)

  await processor.step()
  result = memory.get(processor.snapshot())
  assert.match(JSON.stringify(result?.body.kind === "result" ? result.body.content : undefined), /load path requires point cardinality/)
})

test("LOAD resolves a pair to its value through any depth of result shells", async () => {
  const { memory, input } = boot()
  let pair: string | undefined
  const model = new TableModel((_context, at) => {
    if (at === 0) return instruction("store", storeText("the carried note"))
    assert.ok(pair)
    return instruction("load", load(pair))
  })
  const processor = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: input })

  await processor.step()
  const stored = memory.get(processor.snapshot())
  assert.equal(stored?.body.kind, "result")
  const value = stored?.body.kind === "result" ? stored.body.content.find((part) => part.kind === "block") : undefined
  assert.ok(value !== undefined && value.kind === "block")

  pair = `#${stored.address.digest.slice(0, 12)}`
  await processor.step()
  const read = memory.get(processor.snapshot())
  assert.equal(read?.body.kind, "result")
  const carried = read?.body.kind === "result" ? read.body.content.filter((part) => part.kind === "block") : []
  assert.equal(carried.length === 1 && carried[0]?.kind === "block" && carried[0].block.equals(value.block), true)

  pair = `#${read.address.digest.slice(0, 12)}`
  await processor.step()
  const again = memory.get(processor.snapshot())
  const nested = again?.body.kind === "result" ? again.body.content.filter((part) => part.kind === "block") : []
  assert.equal(nested.length === 1 && nested[0]?.kind === "block" && nested[0].block.equals(value.block), true)
  assert.match(JSON.stringify(processor.context().messages), /the carried note/)
})

test("LOAD refuses a URL operand by category, never by visibility", async () => {
  const { memory, input } = boot()
  const model = new TableModel(() => instruction("load", { from: "https://example.com/page", offset: 0 }))
  const processor = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: input })

  await processor.step()

  const result = memory.get(processor.snapshot())
  assert.equal(result?.body.kind, "result")
  const fault = result?.body.kind === "result" ? result.body.content.find((part) => part.kind === "json") : undefined
  assert.match(JSON.stringify(fault), /a URL, not a memory address/)
  assert.doesNotMatch(JSON.stringify(fault), /is not visible/)
})

test("LOAD derives point semantics from cardinality and maps offset over vectors", async () => {
  const { memory, genesis, input } = boot()
  const word = (address: typeof genesis): string => `#${address.digest.slice(0, 12)}`
  const model = new TableModel((_context, at) => {
    if (at === 0) return instruction("load", { reads: [{ from: word(input) }] })
    if (at === 1) return instruction("load", { from: [word(input)], to: word(input) })
    if (at === 2) return instruction("load", { from: [word(input), word(input)], to: word(input) })
    if (at === 3) return instruction("load", { from: [word(genesis), word(input)], offset: 0 })
    return instruction("load", { from: word(genesis), to: word(input) })
  })
  const processor = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: input })

  await processor.step()
  const obsolete = memory.get(processor.snapshot())
  const obsoleteFault = obsolete?.body.kind === "result" ? obsolete.body.content.find((part) => part.kind === "json") : undefined
  assert.match(JSON.stringify(obsoleteFault), /load does not take .+reads.+ — its arguments are exactly from, path, to, offset, limit/)

  await processor.step()
  const singleton = memory.get(processor.snapshot())
  assert.deepEqual(singleton?.body.kind === "result" ? singleton.body.content : undefined, [
    { kind: "json", value: { ok: true, at: 0 } },
    { kind: "block", block: input },
  ])
  const singletonRequest = requestOf(memory, singleton)
  assert.deepEqual(singletonRequest?.body.kind === "output" ? callsOf(singletonRequest.body.items)[0]?.args : undefined, {
    from: word(input),
    to: word(input),
  })

  await processor.step()
  const repeated = memory.get(processor.snapshot())
  assert.deepEqual(repeated?.body.kind === "result" ? repeated.body.content : undefined, [
    { kind: "json", value: { ok: true, at: 0 } },
    { kind: "block", block: input },
  ])
  const repeatedRequest = requestOf(memory, repeated)
  assert.deepEqual(repeatedRequest?.body.kind === "output" ? callsOf(repeatedRequest.body.items)[0]?.args : undefined, {
    from: word(input),
    to: word(input),
  })

  await processor.step()
  const plural = memory.get(processor.snapshot())
  assert.equal(plural?.body.kind, "result")
  const pluralStatuses = plural?.body.kind === "result" ? plural.body.content.filter((part) => part.kind === "json") : []
  assert.deepEqual(pluralStatuses, [
    { kind: "json", value: { ok: true, at: 0, offset: 0, remaining: 0, line: { from: 1, to: 1, of: 1 } } },
    { kind: "json", value: { ok: true, at: 1, offset: 0, remaining: 0, line: { from: 1, to: 1, of: 1 } } },
  ])
  const pluralRequest = requestOf(memory, plural)
  assert.deepEqual(pluralRequest?.body.kind === "output" ? callsOf(pluralRequest.body.items)[0]?.args : undefined, {
    from: [word(genesis), word(input)],
    offset: 0,
  })

  await processor.step()
  const range = memory.get(processor.snapshot())
  assert.deepEqual(range?.body.kind === "result" ? range.body.content : undefined, [
    { kind: "json", value: { ok: true, at: 0 } },
    { kind: "block", block: genesis },
    { kind: "block", block: input },
  ])
  const request = requestOf(memory, range)
  const args = request?.body.kind === "output" ? callsOf(request.body.items)[0]?.args : undefined
  assert.deepEqual(args, { from: word(genesis), to: word(input) })
})

test("LOAD's page names the line span it covers and refuses an offset past the end with the length", async () => {
  const { memory, input } = boot()
  const source = Payload.fromBytes(memory, new TextEncoder().encode("one\ntwo\nthree\n"), "text/plain", "world").descriptor
  const visible = memory.append(BlockDraft.input([{ kind: "block", block: source }], input))
  const word = `#${source.digest.slice(0, 12)}`
  const model = new TableModel((_context, at) => at === 0
    ? instruction("load", { from: word, offset: 4, limit: 4 })
    : instruction("load", { from: word, offset: 14 }))
  const processor = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: visible })

  await processor.step()
  const page = memory.get(processor.snapshot())
  assert.deepEqual(page?.body.kind === "result" ? page.body.content.slice(0, 2) : undefined, [
    { kind: "json", value: { ok: true, at: 0, offset: 4, limit: 4, remaining: 6, next: 8, line: { from: 2, to: 2, of: 3 } } },
    { kind: "quote", block: source, offset: 4, end: 8 },
  ])

  await processor.step()
  const refused = memory.get(processor.snapshot())
  const fault = refused?.body.kind === "result" ? refused.body.content.find((part) => part.kind === "json") : undefined
  assert.match(JSON.stringify(fault), /load offset 14 is past the end: the text has 14 characters \(3 lines\)/)
})

test("LOAD refuses an encoded selection and accepts only the published top-level page form", async () => {
  const { memory, input } = boot()
  const source = Payload.fromBytes(memory, new TextEncoder().encode("0123456789"), "text/plain", "world").descriptor
  const visible = memory.append(BlockDraft.input([{ kind: "block", block: source }], input))
  const word = `#${source.digest.slice(0, 12)}`
  const encoded = JSON.stringify({ address: word, offset: 2, limit: 4 })
  const model = new TableModel((_context, at) => at === 0
    ? instruction("load", { from: [encoded] })
    : instruction("load", { from: word, offset: 6, limit: 3 }))
  const processor = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: visible })

  await processor.step()
  const refused = memory.get(processor.snapshot())
  assert.equal(refused?.body.kind, "result")
  const fault = refused?.body.kind === "result" ? refused.body.content.find((part) => part.kind === "json") : undefined
  assert.match(JSON.stringify(fault), /is not visible/)
  const refusedRequest = requestOf(memory, refused)
  assert.deepEqual(refusedRequest?.body.kind === "output" ? callsOf(refusedRequest.body.items)[0]?.args : undefined, {
    from: [encoded],
  })

  await processor.step()
  const canonical = memory.get(processor.snapshot())
  assert.deepEqual(canonical?.body.kind === "result" ? canonical.body.content.slice(0, 2) : undefined, [
    { kind: "json", value: { ok: true, at: 0, offset: 6, limit: 3, remaining: 1, next: 9, line: { from: 1, to: 1, of: 1 } } },
    { kind: "quote", block: source, offset: 6, end: 9 },
  ])
})

test("LOAD pages text without erasing its typed value edges", async () => {
  const { memory, input } = boot()
  const value = memory.append(BlockDraft.data([{ kind: "text", text: "the report" }]))
  const wrapper = memory.append(BlockDraft.data([
    { kind: "text", text: "artifact" },
    { kind: "block", block: value },
  ]))
  const visible = memory.append(BlockDraft.input([{ kind: "block", block: wrapper }], input))
  const model = new TableModel(() => instruction("load", { from: `#${wrapper.digest.slice(0, 12)}`, offset: 0 }))
  const processor = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: visible })

  await processor.step()

  const result = memory.get(processor.snapshot())
  assert.equal(result?.body.kind, "result")
  // the page is a quote of its source; the source's own typed child stays named
  assert.equal(result?.body.kind === "result" && result.body.content.some((part) => part.kind === "quote" && part.block.equals(wrapper)), true)
  assert.equal(result?.body.kind === "result" && result.body.content.some((part) => part.kind === "block" && part.block.equals(value)), true)
  const context = processor.context()
  const sourceWord = [...context.addresses].find(([, address]) => address.equals(wrapper))?.[0]
  const word = [...context.addresses].find(([, address]) => address.equals(value))?.[0]
  assert.ok(sourceWord !== undefined)
  assert.ok(word !== undefined)
  // the page is the quote of its source: its word opens the line the text follows
  assert.match(JSON.stringify(context.messages), new RegExp(`\\[${sourceWord.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\] `))
  assert.match(JSON.stringify(context.messages), new RegExp(`reference ${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`))
  assert.doesNotMatch(JSON.stringify(context.messages), /address-like\(/)
  assert.doesNotMatch(JSON.stringify(context.messages), /the report/)
})

test("LOAD continues the source when the model applies next to a page receipt", async () => {
  const { memory, input } = boot()
  const source = memory.append(BlockDraft.data(text("0123456789".repeat(2_000))))
  const visible = memory.append(BlockDraft.input([{ kind: "block", block: source }], input))
  const model = new TableModel((context, at) => {
    if (at === 0) return instruction("load", { from: `#${source.digest.slice(0, 12)}`, offset: 0 })
    const receipt = context.messages.findLast((message) => message.role === "tool")?.address
    assert.ok(receipt)
    return instruction("load", { from: [`#${receipt.digest.slice(0, 12)}`], offset: 16_000 })
  })
  const processor = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: visible })

  await processor.step()
  await processor.step()

  const result = memory.get(processor.snapshot())
  const request = requestOf(memory, result)
  assert.deepEqual(request?.body.kind === "output" ? callsOf(request.body.items)[0]?.args : undefined, {
    from: `#${source.digest.slice(0, 12)}`,
    offset: 16_000,
  })
  assert.deepEqual(result?.body.kind === "result" ? result.body.content[0] : undefined, {
    kind: "json",
    value: { ok: true, at: 0, offset: 16_000, remaining: 0, line: { from: 1, to: 1, of: 1 } },
  })
  assert.equal(result?.body.kind === "result" && result.body.content.some((part) => part.kind === "quote" && part.block.equals(source)), true)
})

test("LOAD refuses an empty optional selector instead of erasing it", async () => {
  const { memory, input } = boot()
  const word = `#${input.digest.slice(0, 12)}`
  const model = new TableModel(() => instruction("load", { from: [word, word], to: "", offset: 0 }))
  const processor = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: input })

  await processor.step()

  const result = memory.get(processor.snapshot())
  assert.equal(result?.body.kind, "result")
  const status = result?.body.kind === "result" ? result.body.content.find((part) => part.kind === "json") : undefined
  assert.match(JSON.stringify(status), /load takes either to .* or offset\/limit/)
  const request = requestOf(memory, result)
  assert.deepEqual(request?.body.kind === "output" ? callsOf(request.body.items)[0]?.args : undefined, { from: word, to: "", offset: 0 })
})

test("LOAD pages a textual payload instead of mistaking its descriptor for the body", async () => {
  const { memory, genesis } = boot()
  const body = "source ".repeat(3_000)
  const payload = await Payload.write(memory, [new TextEncoder().encode(body)], "text/html", "world")
  const input = memory.append(BlockDraft.input([{ kind: "block", block: payload.descriptor }], genesis))
  const model = new TableModel(() => instruction("load", load(`#${payload.descriptor.digest.slice(0, 12)}`)))
  const processor = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: input })

  await processor.step()

  const result = processor.context().messages.findLast((message) => message.role === "tool")
  const block = result?.content.find((held) => held.type === "tool_result")
  assert.ok(block?.type === "tool_result")
  assert.match(block.content, /"offset":0/)
  assert.match(block.content, /"next":16000/)
  assert.match(block.content, /"remaining":5000/)
  // the page renders as the quote of its source: the address opens the line, the text follows
  assert.match(block.content, /\n\[#[0-9a-f]{12}\] source source/)
})

test("the run budget ends as a durable watchdog Block", async () => {
  const { memory, input } = boot()
  const model = new TableModel(() => instruction("store", storeText("tick")))
  const processor = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: input })

  const result = await processor.run({ maxSteps: 2 })

  assert.equal(result.steps, 2)
  assert.equal(result.halted, true)
  const terminal = memory.get(result.head)
  assert.equal(terminal?.body.kind, "output")
  assert.equal(terminal?.body.kind === "output" ? terminal.body.status : undefined, "watchdog")
})

test("an available tool request and its answer both become memory", async () => {
  const definition = { name: "echo", description: "echo one value", parameters: { type: "object" } } as const
  const { memory, input } = boot([definition])
  const model = new TableModel((_context, at) => at === 0 ? instruction("echo", { value: "outside" }) : halt("after I/O"))
  const tool: Tool = {
    definition,
    invoke: (args) => Promise.resolve([{ kind: "json", value: { ok: true, echoed: args } }]),
  }
  const tools = new Tools([tool])
  const processor = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: input, tools })

  const ended = await processor.run({ maxSteps: 2 })

  assert.equal(ended.halted, true)
  const lineage = new Lineage(memory, new Graph(memory), ended.head).blocks
  const request = lineage.find((block) => block.body.kind === "output" && callsOf(block.body.items)[0]?.tool === "echo")
  assert.ok(request)
  const answer = lineage.find((block) => block.body.kind === "result" && block.body.call?.equals(request.address) === true)
  assert.ok(answer)
})

test("CompactPolicy folds stale images at wire weight and speaks their stubs; the newest image rides", () => {
  const { memory, genesis, input } = boot()
  const old = Payload.fromBytes(memory, new Uint8Array(3000), "image/png", "world").descriptor
  const fresh = Payload.fromBytes(memory, new Uint8Array(2990).fill(1), "image/png", "world").descriptor
  const first = memory.append(BlockDraft.output(recordedInstruction("load", load(`#${old.digest.slice(0, 12)}`)), input, "model", [old]))
  const firstResult = memory.append(BlockDraft.result(first, [{ kind: "json", value: { ok: true } }, { kind: "block", block: old }], { at: 0, lead: first }))
  const second = memory.append(BlockDraft.output(recordedInstruction("load", load(`#${fresh.digest.slice(0, 12)}`)), firstResult, "model", [fresh]))
  const head = memory.append(BlockDraft.result(second, [{ kind: "json", value: { ok: true } }, { kind: "block", block: fresh }], { at: 0, lead: second }))

  const bounded = new ContextCompiler(memory, new Graph(memory), { ...PROCESSOR_LIMITS, mediaFold: 4_100 }).compile({ head, base: input, tag: genesis })
  const carried = bounded.messages.flatMap((message) => message.content.filter((block) => block.type === "payload"))
  assert.equal(carried.length, 1)
  assert.equal(carried[0]?.type === "payload" && carried[0].descriptor.equals(fresh), true)
  const spoken = JSON.stringify(bounded.messages)
  assert.match(spoken, /image did not ride this window · image\/png · 3000 bytes/)
  assert.match(spoken, new RegExp(old.digest.slice(0, 12)))

  const roomy = new ContextCompiler(memory, new Graph(memory), { ...PROCESSOR_LIMITS, mediaFold: 9_000 }).compile({ head, base: input, tag: genesis })
  assert.equal(roomy.messages.flatMap((message) => message.content.filter((block) => block.type === "payload")).length, 2)
  assert.doesNotMatch(JSON.stringify(roomy.messages), /did not ride this window/)
})

test("a quoted observation renders in place under its address, the record holds it once, and the address is an operand for the next call", async () => {
  // Witness (live tape 2026-09-02): a 24 KB eval result arrived as inline
  // text with no address, and the model retyped every character into
  // write_file. The road: the observation rests addressed, the result
  // quotes it, the window prints the address beside the text.
  const definition = { name: "observe", description: "returns a quoted observation", parameters: { type: "object" } }
  const { memory, input } = boot([definition])
  const observed = Payload.fromBytes(memory, new TextEncoder().encode("line one\nline two\n"), "text/plain", "process").descriptor
  const tool: Tool = {
    definition,
    invoke: () => Promise.resolve([{ kind: "json", value: { ok: true } }, { kind: "text", text: "stdout" }, { kind: "quote", block: observed }]),
  }
  const word = `#${observed.digest.slice(0, 12)}`
  const model = new TableModel((_context, at) => at === 0
    ? instruction("observe", {})
    : at === 1
      ? instruction("load", { from: word, offset: 9, limit: 8 })
      : halt())
  const processor = new Processor({ limits: PROCESSOR_LIMITS, memory, model, head: input, tools: new Tools([tool]) })

  const run = await processor.run({ maxSteps: 3 })
  assert.equal(run.halted, true)
  const results = new Graph(memory).closure([processor.snapshot()]).entries.filter((entry): entry is Block => entry instanceof Block && entry.body.kind === "result")
  const observation = results.find((entry) => entry.body.kind === "result" && entry.body.content.some((part) => part.kind === "quote" && part.offset === undefined))
  assert.ok(observation !== undefined)
  // the record holds the observation once: the result carries the edge, never a copy of the characters
  assert.equal(observation.body.kind === "result" && observation.body.content.some((part) => part.kind === "text" && part.text.includes("line one")), false)
  assert.equal(observation.parents.some((parent) => parent.equals(observed)), true)
  const context = processor.context()
  const rendered = context.messages.filter((message) => message.role === "tool").flatMap((message) => message.content).find((held) => held.type === "tool_result" && held.content.includes("stdout"))
  assert.ok(rendered?.type === "tool_result")
  assert.match(rendered.content, new RegExp(`stdout\\n\\[${word}\\] line one\\nline two`))
  assert.equal(context.addresses.get(word)?.equals(observed), true)
  // the printed address was the next call's operand: the page is a quote of the same value
  const page = results.find((entry) => entry.body.kind === "result" && entry.body.content.some((part) => part.kind === "quote" && part.offset === 9))
  assert.deepEqual(page?.body.kind === "result" ? page.body.content[1] : undefined, { kind: "quote", block: observed, offset: 9, end: 17 })
})

test("the zipper cuts inside a quote and names the quoted source at the offset the window reached, never the owning result", async () => {
  const definition = { name: "observe", description: "returns a long quoted observation", parameters: { type: "object" } }
  const { memory, input } = boot([definition])
  const long = Payload.fromBytes(memory, new TextEncoder().encode("0123456789".repeat(100)), "text/plain", "process").descriptor
  const tool: Tool = {
    definition,
    invoke: () => Promise.resolve([{ kind: "json", value: { ok: true } }, { kind: "text", text: "stdout" }, { kind: "quote", block: long }]),
  }
  const model = new TableModel((_context, at) => at === 0 ? instruction("observe", {}) : halt())
  const zipper = 300
  const processor = new Processor({ limits: { ...PROCESSOR_LIMITS, zipper }, memory, model, head: input, tools: new Tools([tool]) })

  const run = await processor.run({ maxSteps: 2 })
  assert.equal(run.halted, true)
  const rendered = processor.context().messages.findLast((message) => message.role === "tool")?.content.find((held) => held.type === "tool_result")
  assert.ok(rendered?.type === "tool_result")
  const word = `#${long.digest.slice(0, 12)}`
  const cut = new RegExp(`^([^]{${zipper}}) …\\[\\+(\\d+) chars; load ${word} with offset (\\d+) to continue\\]$`).exec(rendered.content)
  assert.ok(cut !== null, rendered.content.slice(-120))
  const shown = cut[1] as string
  const quoteStart = shown.indexOf(`[${word}] `) + `[${word}] `.length
  // the continuation offset is exactly the count of quoted characters the window showed
  assert.equal(Number(cut[3]), shown.length - quoteStart)
  assert.equal(shown.slice(quoteStart), "0123456789".repeat(100).slice(0, shown.length - quoteStart))
  assert.equal(Number(cut[2]), 1_000 + quoteStart - zipper)
})

test("THE DECORATED LABEL: a visible label under # or ./ names what the label names, and a marked label is a reference in an argument tree while a bare one stays a value", () => {
  const program = Address.parse(`sha256:${"a".repeat(63)}b`)
  const resolver = new Resolver([program], [["shared-terminal", program]])
  assert.ok(resolver.resolve("#shared-terminal")?.equals(program))
  assert.ok(resolver.resolve("./shared-terminal")?.equals(program))
  assert.ok(resolver.resolve("shared-terminal")?.equals(program))
  assert.equal(resolver.resolve("#other"), undefined)
  assert.ok(resolver.argumentReferences({ command: "#shared-terminal" }).get("#shared-terminal")?.equals(program))
  assert.equal(resolver.argumentReferences({ text: "shared-terminal" }).size, 0)
  // an unbound marked word is a value, never a fault
  assert.doesNotThrow(() => resolver.assertArgumentReferences({ text: "#other" }))
  assert.equal(resolver.argumentReferences({ text: "#other" }).size, 0)
})
