import assert from "node:assert/strict"
import test from "node:test"
import { ScriptedModel } from "../adapters/models/scripted-model.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { Address } from "../memory/address.ts"
import { exportBundle, importBundle } from "../memory/bundle.ts"
import { closure, difference, referrers } from "../memory/graph.ts"
import type { Memory } from "../memory/memory.ts"
import { contextDescriptorData } from "../processor/context-descriptor.ts"
import { inspectionTools, type InspectionLimits } from "../processor/inspection.ts"
import { appendValue, ToolSet } from "../processor/invocation.ts"
import { Processor } from "../processor/processor.ts"
import { appendEvent, readEvent } from "../processor/record.ts"
import { reference } from "../processor/references.ts"
import { decodeJson, encodeJson, type Json } from "../utils/json.ts"
import { encodeUtf8 } from "../utils/utf8.ts"

type Page = { scope: Json; offset: number; items: Record<string, Json>[]; next?: number }
const value = (memory: Memory, address: Address): Page => decodeJson(memory.get(address)!.data()) as Page
const descriptor = (memory: Memory): Address => {
  const system = memory.append(encodeUtf8("Inspect the record."), [])
  return memory.append(contextDescriptorData({ name: "main", description: "main", parameters: { type: "object" } }, 0), [system])
}
const query = async (memory: Memory, name: string, args: Json, options: { bytes?: number; limits?: InspectionLimits; signal?: AbortSignal } = {}): Promise<Address> => {
  const tools = new ToolSet(memory, inspectionTools(options.bytes ?? 4096, options.limits))
  const tool = tools.named(name)!
  const argument = appendValue(memory, args)
  return tool.execute(memory, { tool: tool.address, request: argument, slot: 0, argument }, options.signal)
}
const execute = async (processor: Processor, memory: Memory, head: Address) => {
  const state = processor.state(head)
  assert.equal(state.status, "waiting")
  const pending = state.tools[0]!
  const result = await pending.execute(memory, pending)
  return { result, head: processor.result(head, pending.request, pending.slot, result) }
}

test("graph difference and referrers are scoped set operations over shared immutable data", () => {
  const memory = volatileMemory()
  const shared = appendValue(memory, "shared")
  const left = appendValue(memory, { left: reference(shared) })
  const right = appendValue(memory, { right: reference(shared) })
  const outside = appendValue(memory, { unrelated: reference(shared) })
  const before = appendValue(memory, [reference(left)])
  const after = appendValue(memory, [reference(left), reference(right)])
  assert.deepEqual(difference(memory, before, after), { added: [right, after], removed: [before] })
  assert.deepEqual(difference(memory, after, after), { added: [], removed: [] })
  assert.deepEqual(new Set([...referrers(memory, after, shared)].map(String)), new Set([left, right].map(String)))
  assert.ok(memory.get(before))
  assert.ok(!closure(memory, after).some(block => block.address.equals(outside)))
})

test("history pages match a fixed predecessor line and never descend into children or cross their frame", async () => {
  const memory = volatileMemory()
  const root = descriptor(memory)
  const origin = appendEvent(memory, { kind: "origin", target: root, argument: appendValue(memory, {}) })
  const old = appendEvent(memory, { kind: "input", predecessor: origin, content: [{ kind: "text", text: "limit 64" }] })
  const request = appendEvent(memory, { kind: "output", predecessor: old, items: [{ kind: "invoke", tool: root, argument: appendValue(memory, {}) }] })
  const frame = appendEvent(memory, { kind: "frame", request, slot: 0 })
  const child = appendEvent(memory, { kind: "input", predecessor: frame, content: [{ kind: "text", text: "child secret" }] })
  const selected = appendEvent(memory, { kind: "selection", predecessor: request, head: child })
  const head = appendEvent(memory, { kind: "input", predecessor: selected, content: [{ kind: "text", text: "limit 96" }] })
  const first = value(memory, await query(memory, "history", { head: reference(head), text: "limit", limit: 1 }))
  assert.equal(first.items[0]!.address, reference(head))
  assert.equal(first.next, 1)
  const second = value(memory, await query(memory, "history", { head: reference(head), text: "limit", offset: first.next! }))
  assert.equal(second.items[0]!.address, reference(old))
  assert.equal(second.next, undefined)
  const own = value(memory, await query(memory, "history", { head: reference(child) }))
  assert.deepEqual(own.items.map(row => row.address), [child, frame].map(reference))
  assert.deepEqual(value(memory, await query(memory, "history", { head: reference(head), text: "child secret" })).items, [])
})

test("value diff reports exact byte spans, binary previews and edge changes independently", async () => {
  const memory = volatileMemory()
  for (const [beforeBytes, afterBytes, offset, removed, added] of [
    [encodeUtf8("limit 64\n"), encodeUtf8("limit 96\n"), 6, 2, 2],
    [encodeUtf8("ab"), encodeUtf8("aXb"), 1, 0, 1],
    [encodeUtf8("aXb"), encodeUtf8("ab"), 1, 1, 0],
    [new Uint8Array([255, 0, 254]), new Uint8Array([255, 128, 254]), 1, 1, 1],
    [encodeUtf8("é"), encodeUtf8("ê"), 1, 1, 1],
  ] as const) {
    const before = memory.append(beforeBytes, [])
    const after = memory.append(afterBytes, [])
    const page = value(memory, await query(memory, "diff", { before: reference(before), after: reference(after) }))
    const row = page.items[0]!
    assert.equal(row.offset, offset)
    assert.equal((row.before as Record<string, Json>).bytes, removed)
    assert.equal((row.after as Record<string, Json>).bytes, added)
    const preview = (part: Json | undefined): Uint8Array => {
      const held = part as { text?: string; hex?: string }
      return held.text === undefined ? Buffer.from(held.hex!, "hex") : encodeUtf8(held.text)
    }
    assert.deepEqual([...preview(row.before)], [...beforeBytes.subarray(offset, offset + removed)])
    assert.deepEqual([...beforeBytes.subarray(0, offset), ...preview(row.after), ...beforeBytes.subarray(offset + removed)], [...afterBytes])
    assert.deepEqual(memory.get(before)!.data(), beforeBytes)
  }
  const edge = appendValue(memory, "edge")
  const before = memory.append(encodeUtf8("equal bytes"), [])
  const after = memory.append(encodeUtf8("equal bytes"), [edge])
  assert.deepEqual(value(memory, await query(memory, "diff", { before: reference(before), after: reference(after) })).items, [{ kind: "added", address: reference(edge) }])
  assert.deepEqual(value(memory, await query(memory, "diff", { before: reference(after), after: reference(after) })).items, [])
  const graph = value(memory, await query(memory, "diff", { before: reference(before), after: reference(after), mode: "graph" }))
  assert.deepEqual(graph.items, [{ kind: "added", address: reference(edge) }, { kind: "added", address: reference(after) }, { kind: "removed", address: reference(before) }])
})

test("ordinary stored annotations are discovered only in roots that retain them, including after Bundle replay", async () => {
  const memory = volatileMemory()
  const target = appendValue(memory, { limit: 64 })
  const note = appendValue(memory, { about: reference(target), note: "Superseded after measurement", evidence: reference(appendValue(memory, { limit: 96 })) })
  const root = appendValue(memory, [reference(note)])
  const outside = appendValue(memory, { about: reference(target), note: "outside this scope" })
  const args = { root: reference(root), target: reference(target) }
  const found = await query(memory, "referrers", args)
  assert.deepEqual(value(memory, found).items, [reference(note)])
  assert.ok(!memory.get(found)!.edges.some(edge => edge.equals(outside)))
  assert.deepEqual(value(memory, await query(memory, "referrers", { root: reference(target), target: reference(target) })).items, [])
  const replay = volatileMemory()
  importBundle(replay, exportBundle(memory, root))
  assert.ok((await query(replay, "referrers", args)).equals(found), "equal scope and query derive the same result")
})

test("inspection pagination fits its data bound and grants only selected rows, without gaps or duplicates", async () => {
  const memory = volatileMemory()
  const target = appendValue(memory, "target")
  const notes = Array.from({ length: 12 }, (_, n) => appendValue(memory, { about: reference(target), n }))
  const root = appendValue(memory, notes.map(reference))
  const seen: string[] = []
  let offset = 0
  for (let count = 0; count < 20; count++) {
    const address = await query(memory, "referrers", { root: reference(root), target: reference(target), offset }, { bytes: 450 })
    const block = memory.get(address)!
    assert.ok(block.data().length <= 450)
    const page = value(memory, address)
    const items = page.items as unknown as string[]
    assert.deepEqual(new Set(block.edges.map(reference)), new Set([reference(root), reference(target), ...items]))
    seen.push(...items)
    if (page.next === undefined) break
    assert.ok(page.next > offset)
    offset = page.next
  }
  assert.equal(seen.length, notes.length)
  assert.deepEqual(new Set(seen), new Set(notes.map(reference)))
})

test("inspection refuses forged argument edges, invalid pagination, work overflow and cancellation", async () => {
  const memory = volatileMemory()
  const target = appendValue(memory, "target")
  const root = appendValue(memory, [reference(target)])
  const args = { root: reference(root), target: reference(target) }
  for (const extra of [{ offset: -1 }, { limit: 0 }, { limit: 101 }, { offset: 0.5 }, { offset: 99 }, { extra: true }]) await assert.rejects(query(memory, "referrers", { ...args, ...extra }))
  await assert.rejects(query(memory, "referrers", args, { limits: { blocks: 1, bytes: 4096 } }), /Block reads/)
  await assert.rejects(query(memory, "referrers", args, { limits: { blocks: 100, bytes: 1 } }), /bytes/)
  await assert.rejects(query(memory, "referrers", args, { signal: AbortSignal.abort(new Error("cancelled")) }), /cancelled/)
  await assert.rejects(query(memory, "referrers", args, { bytes: 1 }), /resultBytes/)
  const tool = new ToolSet(memory, inspectionTools(4096)).named("referrers")!
  const forged = memory.append(encodeJson(args), [root])
  await assert.rejects(async () => tool.execute(memory, { tool: tool.address, argument: forged, request: root, slot: 0 }), /does not carry as an edge/)
})

test("a receipt keeps history reachable after base moves, while unrelated roots and preview references remain invisible", async () => {
  const memory = volatileMemory()
  const processor = new Processor(memory, { resultBytes: 4096 })
  const unrelated = appendValue(memory, "private")
  let head = processor.origin(descriptor(memory), appendValue(memory, {}))
  const old = processor.input(head, [{ kind: "text", text: `old limit 64; unbound text ${reference(unrelated)}` }])
  const request = processor.step(processor.state(old), ScriptedModel.call("store", { value: "checkpoint" }))
  head = (await execute(processor, memory, request)).head
  head = processor.setBase(head, request)
  const context = processor.compile(head)
  assert.ok(context.addresses.includes(request.toString()), "receipt prints the exact request reference even beyond base")
  assert.ok(!context.addresses.includes(unrelated.toString()))
  const refused = processor.step(processor.state(head), ScriptedModel.call("history", { head: reference(unrelated) }))
  assert.equal(readEvent(memory, refused).kind, "rejection")
  const called = processor.step(processor.state(head), ScriptedModel.call("history", { head: reference(request), text: "old limit" }))
  const found = await execute(processor, memory, called)
  assert.equal(value(memory, found.result).items[0]!.address, reference(old))
  assert.ok(!memory.get(found.result)!.edges.some(edge => edge.equals(unrelated)))
  assert.ok(!processor.compile(found.head).addresses.includes(unrelated.toString()), "preview text cannot mint authority")
  const replay = volatileMemory()
  const restored = importBundle(replay, exportBundle(memory, found.head))
  const second = new Processor(replay, { resultBytes: 4096 })
  assert.deepEqual(second.compile(restored), processor.compile(found.head))
})

test("history on a Block that is no event refuses by what it is, never with the parser's words", async () => {
  // Stan staging trace 2026-09-23: history on a compiled descriptor answered "Unexpected token '\u0000'…".
  const memory = volatileMemory()
  const main = descriptor(memory)
  await assert.rejects(query(memory, "history", { head: reference(main) }), (error: Error) =>
    /is not an event \(it is the definition of main\)/.test(error.message) && /load/.test(error.message) && !/Unexpected token/.test(error.message))
  const plain = appendValue(memory, { note: "a value" })
  await assert.rejects(query(memory, "history", { head: reference(plain) }), (error: Error) => /is not an event\. Read it with load/.test(error.message))
})
