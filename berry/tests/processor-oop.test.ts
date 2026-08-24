import test from "node:test"
import assert from "node:assert/strict"
import type { Model } from "../model/model.ts"
import type { Context } from "../processor/compile.ts"
import { ContextCompiler } from "../processor/compile.ts"
import { Lineage } from "../processor/lineage.ts"
import { Resolver } from "../processor/resolver.ts"
import { Processor } from "../processor/processor.ts"
import type { Completion, Content } from "../memory/block.ts"
import { BlockDraft } from "../memory/block.ts"
import type { Json } from "../memory/codec.ts"
import { Memory } from "../memory/memory.ts"
import { Payload } from "../memory/payload.ts"
import { Tools } from "../world/tool.ts"
import type { Tool } from "../world/tool.ts"
import { NamespaceFixture } from "./namespace-fixture.ts"

class TableModel implements Model {
  readonly seen: Context[] = []
  readonly #table: (context: Context, at: number) => Completion

  constructor(table: (context: Context, at: number) => Completion) {
    this.#table = table
  }

  complete(context: Context): Promise<Completion> {
    this.seen.push(context)
    return Promise.resolve(this.#table(context, this.seen.length - 1))
  }
}

const text = (value: string): Content => [{ kind: "text", text: value }]
const halt = (value = "done"): Completion => ({ stop: "halt", content: text(value) })
const instruction = (tool: string, args: Json, words = "working state"): Completion => ({ stop: "halt", content: text(words), call: { tool, args } })

const boot = (tools: readonly Context["tools"][number][] = []) => {
  const memory = Memory.volatile()
  const namespace = NamespaceFixture.create(memory, "machine doctrine", { "child.md": text("child doctrine") })
  const childSystem = namespace.entries["child.md"] as NonNullable<(typeof namespace.entries)[string]>
  const genesis = namespace.tag(tools)
  const input = memory.append(BlockDraft.input(text("hello"), genesis, genesis))
  return { memory, childSystem, genesis, input }
}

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
  assert.equal(resolver.operand(shown).equals(childSystem), true)
  assert.equal(resolver.operand(shown.slice(1)).equals(childSystem), true)
  assert.equal(resolver.operand(childSystem.value).equals(childSystem), true)
  assert.equal(resolver.resolve("ambiguous"), undefined)
})

test("a namespace label is resolved once and the committed instruction keeps only its address", async () => {
  const { memory, childSystem, input } = boot()
  const model = new TableModel(() => instruction("call", { system: "child.md", base: "head", input: "work" }))
  const processor = new Processor({ memory, model, head: input })

  await processor.step()

  const frame = processor.registers.frame
  assert.ok(frame)
  const block = memory.read(frame)
  assert.equal(block?.body.kind, "output")
  const call = block?.body.kind === "output" ? block.body.completion.call : undefined
  assert.ok(call !== undefined && typeof call.args === "object" && call.args !== null && !Array.isArray(call.args))
  const args = call.args as { readonly [key: string]: Json }
  assert.match(String(args["system"]), /^#[0-9a-f]{12,64}$/)
  assert.equal(block?.parents.some((parent) => parent.equals(childSystem)), true)

  const restored = new Processor({ memory, model, head: frame })
  assert.equal(restored.registers.frame?.equals(frame), true)
  assert.match(restored.context().system.text, /child doctrine/)
})

test("VIEW projects the root input and one model pass commits a terminal record", async () => {
  const { memory, input } = boot()
  const model = new TableModel(() => halt("answer"))
  const processor = new Processor({ memory, model, head: input })

  const result = await processor.step()

  assert.equal(result.halted, true)
  assert.equal(model.seen.length, 1)
  assert.match(model.seen[0]?.system.text ?? "", /machine doctrine/)
  assert.doesNotMatch(model.seen[0]?.system.text ?? "", /\bhead /)
  assert.doesNotMatch(model.seen[0]?.system.text ?? "", /"tools"/)
  assert.match(model.seen[0]?.system.text ?? "", /tag #[0-9a-f]+ · base #[0-9a-f]+/)
  assert.equal(model.seen[0]?.messages[0]?.address.equals(input), true)
  assert.deepEqual(model.seen[0]?.messages[0]?.blocks, [{ type: "text", text: "hello" }])
  assert.doesNotMatch(model.seen[0]?.system.text ?? "", /^\[#/)
  const output = memory.read(result.head)
  assert.equal(output?.body.kind, "output")
  assert.equal(output?.parents[0]?.equals(input), true)
})

test("a cut pins the latest operator input, never the first input of the lineage", () => {
  const { memory, genesis, input: first } = boot()
  const firstAnswer = memory.append(BlockDraft.output(halt("old answer"), { head: first, base: genesis, tag: genesis }))
  const current = memory.append(BlockDraft.input(text("actual task"), genesis, firstAnswer))
  const processInput = memory.append(BlockDraft.input(text("process noise"), genesis, current, "process"))
  const cut = memory.append(BlockDraft.output(halt("cut point"), { head: processInput, base: genesis, tag: genesis }))
  const head = memory.append(BlockDraft.output(halt("after cut"), { head: cut, base: cut, tag: genesis }))

  const context = new ContextCompiler(memory).compile({ head, base: cut, tag: genesis })

  assert.match(JSON.stringify(context.messages), /actual task/)
  assert.doesNotMatch(JSON.stringify(context.messages), /process noise/)
  assert.doesNotMatch(JSON.stringify(context.messages), /hello/)
})

test("loading a note admits the note's typed children to the next address table", () => {
  const { memory, genesis, input } = boot()
  const item = memory.append(BlockDraft.data(text("item body")))
  const note = memory.append(BlockDraft.data(text(`item-01 #${item.digest.slice(0, 12)}`), "processor", [item]))
  const request = memory.append(BlockDraft.output(instruction("load", { from: `#${note.digest.slice(0, 12)}` }), { head: input, base: genesis, tag: genesis }, "model", [note]))
  const result = memory.append(BlockDraft.result(request, genesis, [{ kind: "json", value: { ok: true } }, { kind: "block", block: note }], { at: 0, lead: request }))

  const context = new ContextCompiler(memory).compile({ head: result, base: input, tag: genesis })

  assert.equal([...context.addresses.values()].some((address) => address.equals(item)), true)
  assert.match(JSON.stringify(context.messages), /item-01 #[0-9a-f]+/)
})

test("lineage projection returns the first record whose closure admits an address", () => {
  const { memory, genesis, input } = boot()
  const item = memory.append(BlockDraft.data(text("item")))
  const queue = memory.append(BlockDraft.data([{ kind: "block", block: item }]))
  assert.equal(new Lineage(memory, input).project(item), undefined)
  const landing = memory.append(BlockDraft.output(halt("landing"), { head: input, base: genesis, tag: genesis }, "processor", [queue]))
  const head = memory.append(BlockDraft.output(halt(), { head: landing, base: genesis, tag: genesis }))
  const lineage = new Lineage(memory, head)

  assert.equal(lineage.project(input)?.equals(input), true)
  assert.equal(lineage.project(queue)?.equals(landing), true)
  assert.equal(lineage.project(item)?.equals(landing), true)
  const extended = memory.append(BlockDraft.output(halt("later"), { head, base: genesis, tag: genesis }))
  assert.equal(new Lineage(memory, extended).project(item)?.equals(landing), true)
})

test("a stored queue survives a cut and restores its item capabilities", async () => {
  const { memory, genesis } = boot()
  const input = memory.append(BlockDraft.input(text("research task"), genesis, genesis))
  let item: ReturnType<typeof memory.append> | undefined
  let queue: ReturnType<typeof memory.append> | undefined
  let queueWord: string | undefined
  const visibleWord = (context: Context, address: ReturnType<typeof memory.append>): string | undefined => (
    [...context.addresses].find(([, held]) => held.equals(address))?.[0]
  )
  const model = new TableModel((context, at) => {
    if (at === 0) return instruction("store", { text: "item body" })
    if (at === 1) {
      item = [...context.addresses.values()].find((address) => memory.read(address)?.content.some((part) => part.kind === "text" && part.text === "item body"))
      assert.ok(item)
      const itemWord = visibleWord(context, item)
      assert.ok(itemWord)
      return instruction("store", { text: `item-01 ${itemWord}` })
    }
    if (at === 2) {
      queue = [...context.addresses.values()].find((address) => memory.read(address)?.content.some((part) => part.kind === "text" && part.text.startsWith("item-01 #")))
      assert.ok(queue)
      queueWord = visibleWord(context, queue)
      assert.ok(queueWord)
      return instruction("set_base", { address: queueWord }, `queue ${queueWord}; next: item-01`)
    }
    if (at === 3) {
      assert.match(JSON.stringify(context.messages), /research task/)
      assert.match(JSON.stringify(context.messages), /queue #[0-9a-f]+; next: item-01/)
      assert.ok(queueWord)
      return instruction("load", { from: queueWord })
    }
    assert.ok(item)
    assert.equal([...context.addresses.values()].some((address) => address.equals(item as NonNullable<typeof item>)), true)
    assert.match(JSON.stringify(context.messages), /item-01 #[0-9a-f]+/)
    return halt("done")
  })
  const processor = new Processor({ memory, model, head: input })

  const result = await processor.run({ maxSteps: 5 })

  assert.equal(result.halted, true)
  assert.equal(result.steps, 5)
  assert.ok(queue)
  const projected = new Lineage(memory, result.head).project(queue)
  assert.ok(projected)
  assert.equal(processor.registers.base.equals(projected), true)
})

test("CALL projects a visible value onto the caller lineage and restores the same frame", async () => {
  const { memory, childSystem, genesis, input } = boot()
  const value = memory.append(BlockDraft.data(text("child base")))
  const landing = memory.append(BlockDraft.input([{ kind: "block", block: value }], genesis, input))
  const model = new TableModel((context) => {
    const system = [...context.addresses].find(([, address]) => address.equals(childSystem))?.[0]
    const base = [...context.addresses].find(([, address]) => address.equals(value))?.[0]
    assert.ok(system)
    assert.ok(base)
    return instruction("call", { system, base, input: "child" })
  })
  const processor = new Processor({ memory, model, head: landing })

  await processor.step()

  const frame = processor.registers.frame
  assert.ok(frame)
  assert.equal(processor.registers.base.equals(landing), true)
  const restored = new Processor({ memory, model, head: frame })
  assert.equal(restored.registers.base.equals(landing), true)
})

test("restore preserves base and frame through an input appended inside a closed call", async () => {
  const { memory, childSystem, genesis, input } = boot()
  const model = new TableModel((context, at) => {
    if (at === 0) {
      const system = [...context.addresses].find(([, address]) => address.equals(childSystem))?.[0]
      assert.ok(system)
      return instruction("call", { system, base: "head", input: "child argument" })
    }
    return halt(at === 1 ? "child value" : "root value")
  })
  const processor = new Processor({ memory, model, head: input })

  await processor.step()
  const frame = processor.registers.frame
  assert.ok(frame)
  assert.equal(processor.registers.base.equals(frame), true)

  const delivered = memory.append(BlockDraft.input(text("inside child"), genesis, frame))
  const restored = new Processor({ memory, model, head: delivered })
  assert.equal(restored.registers.head.equals(delivered), true)
  assert.equal(restored.registers.base.equals(frame), true)
  assert.equal(restored.registers.frame?.equals(frame), true)
  assert.match(restored.context().system.text, /child doctrine/)
  assert.doesNotMatch(restored.context().system.text, /\bhead /)
  assert.match(restored.context().system.text, /tag #[0-9a-f]+ · frame #[0-9a-f]+ · base #[0-9a-f]+/)
  assert.match(JSON.stringify(restored.context().messages), /child argument/)
  assert.match(JSON.stringify(restored.context().messages), /inside child/)

  const returned = await restored.step()
  assert.equal(returned.halted, false)
  assert.equal(restored.registers.frame, undefined)
  const pair = memory.read(returned.head)
  assert.equal(pair?.body.kind, "result")
  assert.equal(pair?.body.kind === "result" ? pair.body.call.equals(frame) : undefined, true)

  const ended = await restored.step()
  assert.equal(ended.halted, true)
})

test("SET_BASE is restored from its result record without hidden state", async () => {
  const { memory, genesis, input } = boot()
  const second = memory.append(BlockDraft.input(text("second"), genesis, input))
  const model = new TableModel((context) => {
    const address = [...context.addresses].find(([, held]) => held.equals(input))?.[0]
    assert.ok(address)
    return instruction("set_base", { address: address.slice(1) }, "carry: queue remains open")
  })
  const processor = new Processor({ memory, model, head: second })

  await processor.step()
  assert.equal(processor.registers.base.equals(input), true)
  const result = memory.read(processor.snapshot())
  const request = result?.body.kind === "result" ? memory.read(result.body.call) : undefined
  assert.equal(request?.parents.some((parent) => parent.equals(input)), true)
  const restored = new Processor({ memory, model, head: processor.snapshot() })
  assert.equal(restored.registers.base.equals(input), true)
  assert.equal(restored.registers.head.equals(processor.registers.head), true)
})

test("SET_BASE refuses the standing base because a cursor instruction must change the aperture", async () => {
  const { memory, genesis, input } = boot()
  const model = new TableModel((context) => {
    const address = [...context.addresses].find(([, held]) => held.equals(genesis))?.[0]
    assert.ok(address)
    return instruction("set_base", { address }, "carry: still here")
  })
  const processor = new Processor({ memory, model, head: input })

  await processor.step()

  assert.equal(processor.registers.base.equals(genesis), true)
  const result = memory.read(processor.snapshot())
  const fault = result?.body.kind === "result" ? result.body.content.find((part) => part.kind === "json") : undefined
  assert.match(JSON.stringify(fault), /target is already the current base/)
})

test("STORE and LOAD are append-only pairs and unknown address words trap as data", async () => {
  const { memory, input } = boot()
  const model = new TableModel((_context, at) => {
    if (at === 0) return instruction("store", { text: "durable note" })
    if (at === 1) return instruction("store", { text: "guessed #aaaaaaaaaaaa" })
    return halt()
  })
  const processor = new Processor({ memory, model, head: input })

  await processor.step()
  const storedPair = memory.read(processor.snapshot())
  assert.equal(storedPair?.body.kind, "result")
  assert.equal(storedPair?.body.kind === "result" && storedPair.body.content.some((part) => part.kind === "block"), true)

  await processor.step()
  const trapped = memory.read(processor.snapshot())
  assert.equal(trapped?.body.kind, "result")
  const fault = trapped?.body.kind === "result" ? trapped.body.content.find((part) => part.kind === "json") : undefined
  assert.match(JSON.stringify(fault), /address_not_found/)
})

test("LOAD reads every block admitted to the finite address table", async () => {
  const { memory, childSystem, input } = boot()
  const model = new TableModel((context) => {
    const address = [...context.addresses].find(([, held]) => held.equals(childSystem))?.[0]
    assert.ok(address)
    return instruction("load", { from: address.slice(1) })
  })
  const processor = new Processor({ memory, model, head: input })

  await processor.step()

  const result = memory.read(processor.snapshot())
  assert.equal(result?.body.kind, "result")
  assert.equal(result?.body.kind === "result" && result.body.content.some((part) => part.kind === "block" && part.block.equals(childSystem)), true)
  const request = result?.body.kind === "result" ? memory.read(result.body.call) : undefined
  assert.equal(request?.parents.some((parent) => parent.equals(childSystem)), true)
  assert.match(JSON.stringify(processor.context().messages), /child doctrine/)
})

test("LOAD pages a textual payload instead of mistaking its descriptor for the body", async () => {
  const { memory, genesis } = boot()
  const body = "source ".repeat(800)
  const payload = await Payload.write(memory, [new TextEncoder().encode(body)], "text/html", "world")
  const input = memory.append(BlockDraft.input([{ kind: "block", block: payload.descriptor }], genesis, genesis))
  const model = new TableModel(() => instruction("load", { from: `#${payload.descriptor.digest.slice(0, 12)}` }))
  const processor = new Processor({ memory, model, head: input })

  await processor.step()

  const result = processor.context().messages.findLast((message) => message.role === "tool")
  const block = result?.blocks.find((held) => held.type === "tool_result")
  assert.ok(block?.type === "tool_result")
  assert.match(block.content, /"offset":0/)
  assert.match(block.content, /"next":4000/)
  assert.match(block.content, /"remaining":1600/)
  assert.match(block.content, /source source/)
})

test("the run budget ends as a durable watchdog record", async () => {
  const { memory, input } = boot()
  const model = new TableModel(() => instruction("store", { text: "tick" }))
  const processor = new Processor({ memory, model, head: input })

  const result = await processor.run({ maxSteps: 2 })

  assert.equal(result.steps, 2)
  assert.equal(result.halted, true)
  const terminal = memory.read(result.head)
  assert.equal(terminal?.body.kind, "output")
  assert.equal(terminal?.body.kind === "output" ? terminal.body.completion.stop : undefined, "watchdog")
})

test("an available tool request and its answer both become memory", async () => {
  const definition = { name: "echo", description: "echo one value", parameters: { type: "object" } } as const
  const { memory, input } = boot([definition])
  const model = new TableModel((_context, at) => at === 0 ? instruction("echo", { value: "outside" }) : halt("after I/O"))
  const processor = new Processor({ memory, model, head: input })
  const tool: Tool = {
    definition,
    invoke: (args) => Promise.resolve([{ kind: "json", value: { ok: true, echoed: args } }]),
  }
  const tools = new Tools([tool])

  const waiting = await processor.step()
  assert.equal(waiting.requests?.[0]?.tool, "echo")
  await tools.service(processor, waiting.requests as NonNullable<typeof waiting.requests>)
  assert.equal(memory.read(processor.snapshot())?.body.kind, "result")
  const ended = await processor.step()
  assert.equal(ended.halted, true)
})
