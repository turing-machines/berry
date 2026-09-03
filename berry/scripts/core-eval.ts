import assert from "node:assert/strict"
import { link } from "../link.ts"
import { Address } from "../memory/address.ts"
import { Block } from "../memory/block.ts"
import { exportBundle, importBundle } from "../memory/bundle.ts"
import { closure } from "../memory/graph.ts"
import { Memory, type ByteStorage, type MemoryTrace } from "../memory/memory.ts"
import type { Context, Generation, GenerationItem, Model } from "../processor/model.ts"
import { Processor, type ProcessorTrace } from "../processor/processor.ts"
import { readEvent } from "../processor/record.ts"
import { line } from "../processor/registers.ts"

class ProbeStorage implements ByteStorage {
  readonly bytes = new Map<string, Uint8Array>()

  read(address: Address): Uint8Array | undefined {
    return this.bytes.get(address.toString())?.slice()
  }

  write(address: Address, bytes: Uint8Array): void {
    this.bytes.set(address.toString(), bytes.slice())
  }

  replace(address: Address, bytes: Uint8Array): void {
    this.bytes.set(address.toString(), bytes.slice())
  }
}

type Step = (context: Context) => readonly GenerationItem[] | Generation

class ScriptedModel implements Model {
  readonly contexts: Context[] = []
  readonly #steps: Step[]

  constructor(steps: readonly Step[]) {
    this.#steps = [...steps]
  }

  generate(context: Context): Promise<Generation> {
    this.contexts.push(context)
    const step = this.#steps.shift()
    if (step === undefined) throw new Error("scripted model has no next response")
    const result = step(context)
    if (!Array.isArray(result)) return Promise.resolve(result as Generation)
    return Promise.resolve({ items: result, finishReason: result.some((item) => item.kind === "call") ? "tool" : "stop" })
  }
}

const bytes = (...values: number[]): Uint8Array => Uint8Array.from(values)

const joinBytes = (parts: readonly Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((size, part) => size + part.length, 0))
  let cursor = 0
  for (const part of parts) {
    out.set(part, cursor)
    cursor += part.length
  }
  return out
}

const bundleBlocks = (bundle: Uint8Array): readonly Uint8Array[] => {
  const view = new DataView(bundle.buffer, bundle.byteOffset, bundle.byteLength)
  const blocks: Uint8Array[] = []
  let cursor = 0
  while (cursor < bundle.length) {
    assert.ok(cursor + 4 <= bundle.length)
    const size = view.getUint32(cursor)
    assert.ok(cursor + 4 + size <= bundle.length)
    blocks.push(bundle.slice(cursor, cursor + 4 + size))
    cursor += 4 + size
  }
  return blocks
}

type Case = Readonly<{ name: string; run: () => void | Promise<void> }>

const cases: readonly Case[] = [
  {
    name: "memory-standing-integrity",
    run: () => {
      const trace: MemoryTrace[] = []
      const storage = new ProbeStorage()
      const memory = new Memory(storage, (event) => trace.push(event))
      const leaf = memory.append(bytes(1, 2, 3), [])
      assert.ok(memory.append(bytes(1, 2, 3), []).equals(leaf))
      const parent = memory.append(bytes(4), [leaf, leaf])
      assert.equal(memory.get(parent)?.edges.length, 1)
      const absent = Address.hash(bytes(99))
      assert.throws(() => memory.append(bytes(5), [absent]), /edge does not stand/)
      storage.replace(leaf, new Block(bytes(9), []).bytes())
      assert.throws(() => memory.get(leaf), /do not hash/)
      assert.ok(trace.some((event) => event.kind === "memory.append" && event.outcome === "existing"))
      assert.ok(trace.some((event) => event.kind === "memory.fault" && event.operation === "get"))
    },
  },
  {
    name: "bundle-adversarial",
    run: () => {
      const memory = new Memory(new ProbeStorage())
      const leaf = memory.append(bytes(10), [])
      const root = memory.append(bytes(20), [leaf])
      const bundle = exportBundle(memory, root)
      const importedMemory = new Memory(new ProbeStorage())
      const imported = importBundle(importedMemory, bundle)
      assert.ok(imported.equals(root))
      assert.deepEqual(exportBundle(importedMemory, imported), bundle)
      assert.throws(() => importBundle(new Memory(new ProbeStorage()), new Uint8Array()), /empty/)
      assert.throws(() => importBundle(new Memory(new ProbeStorage()), bundle.slice(0, -1)), /truncated/)
      assert.throws(() => importBundle(new Memory(new ProbeStorage()), joinBytes([bundle, bundle])), /repeats block/)
      assert.throws(() => importBundle(new Memory(new ProbeStorage()), joinBytes([...bundleBlocks(bundle)].reverse())), /precedes edge/)
      const otherMemory = new Memory(new ProbeStorage())
      const other = otherMemory.append(bytes(30), [])
      const outside = exportBundle(otherMemory, other)
      assert.throws(() => importBundle(new Memory(new ProbeStorage()), joinBytes([bundle, outside])), /outside the root closure/)
    },
  },
  {
    name: "linker-closure",
    run: () => {
      assert.throws(() => link(new Memory(new ProbeStorage()), { root: "root", units: new Map([["root", [{ symbol: "absent" }]]]) }), /unresolved symbol/)
      assert.throws(() => link(new Memory(new ProbeStorage()), { root: "a", units: new Map([["a", [{ symbol: "b" }]], ["b", [{ symbol: "a" }]]]) }), /cannot contain a reference cycle/)
      const memory = new Memory(new ProbeStorage())
      const root = link(memory, {
        root: "root",
        units: new Map([
          ["root", [{ symbol: "left" }, { symbol: "right" }]],
          ["left", ["left", { symbol: "shared" }]],
          ["right", ["right", { symbol: "shared" }]],
          ["shared", ["shared"]],
        ]),
      })
      const graph = closure(memory, root)
      assert.equal(graph.length, 4)
      const incoming = graph.flatMap((block) => block.edges.map(String)).filter((edge, _, all) => all.indexOf(edge) !== all.lastIndexOf(edge))
      assert.equal(new Set(incoming).size, 1)
    },
  },
  {
    name: "processor-frames-windows-and-ordered-join",
    run: async () => {
      const observations: (MemoryTrace | ProcessorTrace)[] = []
      const memory = new Memory(new ProbeStorage(), (event) => observations.push(event))
      const root = link(memory, {
        root: "root",
        units: new Map([
          ["root", ["child=", { symbol: "child" }]],
          ["child", ["child"]],
        ]),
      })
      const child = memory.get(root)?.edges[0]
      assert.ok(child !== undefined)
      const model = new ScriptedModel([
        (context) => {
          assert.equal(context.messages.at(-1)?.content, "INHERITED_TOKEN")
          return [
            { kind: "call", tool: "load", arguments: { from: child.toString() } },
            { kind: "call", tool: "call", arguments: { system: child.toString(), base: "base", argument: { mode: "inherit" } } },
            { kind: "call", tool: "store", arguments: { data: "aa", edges: [child.toString()] } },
            { kind: "call", tool: "call", arguments: { system: child.toString(), base: "head", argument: { mode: "isolated" } } },
          ]
        },
        (context) => {
          assert.deepEqual(context.argument, { mode: "inherit" })
          assert.equal(context.messages.at(-1)?.content, "INHERITED_TOKEN")
          return [{ kind: "text", text: "INHERITED_OK" }]
        },
        (context) => {
          assert.deepEqual(context.argument, { mode: "isolated" })
          assert.equal(context.messages.length, 0)
          return [{ kind: "text", text: "ISOLATED_OK" }]
        },
      ])
      const processor = new Processor(memory, model, (event) => observations.push(event))
      const boot = processor.boot(root)
      const initial = processor.input(boot, [{ kind: "text", text: "INHERITED_TOKEN" }])
      const caller = await processor.step(initial)
      const receipts = line(memory, caller).flatMap(({ event }) => event.kind === "receipt" ? [event] : [])
      assert.equal(receipts.length, 2)
      assert.deepEqual(receipts.map((receipt) => {
        const frame = line(memory, receipt.frame).at(-1)?.event
        return frame?.kind === "frame" ? frame.slot : undefined
      }), [1, 3])
      const first = await processor.step(receipts[0]!.frame)
      const second = await processor.step(receipts[1]!.frame)
      assert.throws(() => processor.join(caller, receipts[0]!.frame), /not terminal/)
      assert.throws(() => processor.join(processor.boot(root), first), /does not contain the frame request/)
      assert.throws(() => processor.join(caller, second), /out of order/)
      const advanced = processor.input(caller, [{ kind: "text", text: "CALLER_ADVANCED" }])
      const joinedFirst = processor.join(advanced, first)
      const joinedSecond = processor.join(joinedFirst, second)
      assert.throws(() => processor.join(joinedSecond, second), /already has a result/)
      assert.ok(line(memory, joinedSecond).some(({ event }) => event.kind === "input" && event.content.some((part) => part.kind === "text" && part.text === "CALLER_ADVANCED")))
      assert.ok(observations.some((event) => event.kind === "processor.fork"))
      assert.ok(observations.some((event) => event.kind === "processor.join"))
      assert.ok(observations.some((event) => event.kind === "processor.fault"))
    },
  },
  {
    name: "processor-invisible-address",
    run: async () => {
      const observations: ProcessorTrace[] = []
      const memory = new Memory(new ProbeStorage())
      const root = link(memory, { root: "root", units: new Map([["root", ["root"]]]) })
      const invisible = Address.hash(bytes(77))
      const model = new ScriptedModel([() => [{ kind: "call", tool: "load", arguments: { from: invisible.toString() } }]])
      const processor = new Processor(memory, model, (event) => observations.push(event))
      const head = processor.boot(root)
      const before = closure(memory, head).length
      await assert.rejects(() => processor.step(head), /not visible/)
      assert.equal(closure(memory, head).length, before)
      assert.ok(observations.some((event) => event.kind === "processor.fault" && event.transition === "step"))
    },
  },
  {
    name: "processor-provider-stop",
    run: async () => {
      const memory = new Memory(new ProbeStorage())
      const root = link(memory, { root: "root", units: new Map([["root", ["root"]]]) })
      const model = new ScriptedModel([
        () => ({ items: [{ kind: "text", text: "PARTIAL" }], finishReason: "limit" }),
        (context) => {
          assert.equal(context.messages.at(-1)?.content, "PARTIAL")
          return { items: [{ kind: "text", text: "COMPLETE" }], finishReason: "stop" }
        },
      ])
      const processor = new Processor(memory, model)
      const partial = await processor.step(processor.boot(root))
      const partialEvent = readEvent(memory, partial)
      assert.equal(partialEvent.kind === "output" ? partialEvent.finishReason : undefined, "limit")
      const complete = await processor.step(partial)
      const completeEvent = readEvent(memory, complete)
      assert.equal(completeEvent.kind === "output" ? completeEvent.finishReason : undefined, "stop")
      assert.equal(model.contexts.length, 2)

      const childMemory = new Memory(new ProbeStorage())
      const parent = link(childMemory, { root: "root", units: new Map([["root", ["child=", { symbol: "child" }]], ["child", ["child"]]]) })
      const child = childMemory.get(parent)?.edges[0]
      assert.ok(child !== undefined)
      const inconsistent = new ScriptedModel([() => ({ items: [{ kind: "call", tool: "call", arguments: { system: child.toString(), base: "head" } }], finishReason: "stop" })])
      const guarded = new Processor(childMemory, inconsistent)
      await assert.rejects(() => guarded.step(guarded.boot(parent)), /finish reason stop has an instruction/)
    },
  },
]

let failed = false
for (const held of cases) {
  const started = Date.now()
  try {
    await held.run()
    console.log(JSON.stringify({ suite: "core", case: held.name, ok: true, milliseconds: Date.now() - started }))
  } catch (error) {
    failed = true
    console.log(JSON.stringify({ suite: "core", case: held.name, ok: false, milliseconds: Date.now() - started, error: error instanceof Error ? error.stack : String(error) }))
  }
}

console.log(JSON.stringify({ suite: "core", ok: !failed, cases: cases.length, passed: failed ? undefined : cases.length }))
if (failed) process.exitCode = 1
