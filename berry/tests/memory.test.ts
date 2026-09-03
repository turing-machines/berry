import test from "node:test"
import assert from "node:assert/strict"
import { Address, type MemoryDomain } from "../memory/address.ts"
import { Blob } from "../memory/blob.ts"
import { BlockCodec, BlockDraft, blocksOf, childHeadOf, quotePart } from "../memory/block.ts"
import { Quote } from "../memory/quote.ts"
import { Bundle } from "../memory/bundle.ts"
import { CanonicalCodec } from "../memory/codec.ts"
import { VolatileStorage, volatileMemory } from "../adapters/volatile-storage.ts"
import { Closure, Graph } from "../memory/graph.ts"
import type { ByteStorage } from "../memory/memory.ts"
import { Memory, MemoryFault } from "../memory/memory.ts"
import { Payload } from "../memory/payload.ts"

const words = (text: string) => [{ kind: "text" as const, text }]

test("Address and CanonicalCodec have one stable spelling", () => {
  const codec = new CanonicalCodec()
  const left = codec.encode({ z: 1, a: [true, null, "x"] })
  const right = codec.encode({ a: [true, null, "x"], z: 1 })

  assert.deepEqual(left, right)
  assert.equal(codec.stringify(codec.decode(left)), '{"a":[true,null,"x"],"z":1}')
  assert.equal(Address.parse(Address.derive("block", left).value).value, Address.derive("block", right).value)
  assert.notEqual(Address.derive("block", left).value, Address.derive("blob", left).value)
  assert.deepEqual(CanonicalCodec.valueSchema, { type: ["null", "boolean", "number", "string", "array", "object"] })
})

test("CanonicalCodec identity is independent of host ordering and number printers", () => {
  const codec = new CanonicalCodec()
  assert.equal(codec.stringify({ "😀": 2, "": 1 }), '{"":1,"😀":2}')
  assert.equal(codec.stringify([0.5, -0, 1e20]), '[0.5,0,100000000000000000000]')
  assert.equal(codec.stringify(0.1), "0.1000000000000000055511151231257827021181583404541015625")
  assert.throws(() => codec.decode(new TextEncoder().encode('{"a": 1}')), /not canonical/)
  assert.throws(() => codec.decode(new TextEncoder().encode("-0")), /not canonical/)
  assert.throws(() => codec.decode(new TextEncoder().encode("1e0")), /not canonical/)
  assert.throws(() => codec.stringify("\ud800"), /unpaired surrogate/)
})

test("Memory derives identity, is idempotent, and refuses a missing parent", () => {
  const memory = volatileMemory()
  const draft = BlockDraft.data(words("value"), "world")
  const first = memory.append(draft)
  const second = memory.append(draft)

  assert.equal(first.value, second.value)
  assert.equal(memory.get(first)?.content[0]?.kind, "text")
  const absent = Address.derive("block", new Uint8Array([1, 2, 3]))
  assert.throws(() => memory.append(new BlockDraft({ kind: "data", content: words("bad") }, "world", [absent])), (error) => error instanceof MemoryFault && error.code === "parents_missing")
})

test("Output has one ordered atom grammar and the retired completion envelope is invalid", () => {
  const memory = volatileMemory()
  const root = memory.append(BlockDraft.data([], "world"))
  const address = memory.append(BlockDraft.output({
    status: "completed",
    items: [
      { kind: "text", text: "before" },
      { kind: "call", tool: "probe", args: { value: 1 } },
      { kind: "text", text: "after" },
    ],
    continuation: { token: "opaque" },
    usage: { inputTokens: 4, outputTokens: 2, totalTokens: 6 },
  }, root))
  const output = memory.get(address)
  assert.ok(output?.body.kind === "output")
  assert.deepEqual(output.body.items.map((item) => item.kind), ["text", "call", "text"])
  assert.deepEqual(output.body.usage, { inputTokens: 4, outputTokens: 2, totalTokens: 6 })
  const partial = memory.get(memory.append(BlockDraft.output({ status: "incomplete", reason: "max_output", items: words("cut") }, address)))
  assert.deepEqual(partial?.body.kind === "output" ? partial.body : undefined, { kind: "output", status: "incomplete", reason: "max_output", items: words("cut") })

  const codec = new CanonicalCodec()
  const retired = codec.encode({
    parents: [],
    body: { kind: "output", completion: { stop: "halt", content: [{ kind: "text", text: "old" }] } },
    provenance: "model",
  })
  assert.throws(() => new BlockCodec().decode(Address.derive("block", retired), retired), /unknown or malformed block kind/)
})

test("Block and Blob share one address space without sharing identity", () => {
  const memory = volatileMemory()
  const bytes = new TextEncoder().encode("raw bytes")
  const blob = memory.appendBlob(bytes)
  const block = memory.append(BlockDraft.data(words("raw bytes"), "world"))

  assert.notEqual(blob.value, block.value)
  assert.deepEqual(memory.getBlob(blob).bytes(), bytes)
  assert.equal(memory.get(blob), undefined)
  assert.throws(() => memory.getBlob(block), (error) => error instanceof MemoryFault && error.code === "wrong_kind")
})

test("Graph derives closure, reachability, difference and tips from local parent edges", () => {
  const memory = volatileMemory()
  const root = memory.append(BlockDraft.data(words("root"), "world"))
  const middle = memory.append(BlockDraft.input(words("middle"), root))
  const head = memory.append(BlockDraft.output({ status: "completed", items: words("head") }, middle))
  const graph = new Graph(memory)
  const closure = graph.closure([head])

  assert.deepEqual(closure.entries.map((entry) => entry.address.value), [root.value, middle.value, head.value])
  assert.deepEqual(graph.parents(head).map((address) => address.value), [middle.value])
  assert.equal(graph.reachable(head, root), true)
  assert.equal(graph.reachable(root, head), false)
  assert.deepEqual(graph.difference([head], [root]).entries.map((entry) => entry.address.value), [middle.value, head.value])
  assert.deepEqual(graph.tips([root, middle, head]).map((address) => address.value), [head.value])
})

test("fork and merge are append compositions while meet is a graph query", () => {
  const memory = volatileMemory()
  const graph = new Graph(memory)
  const ancestor = memory.append(BlockDraft.data(words("A"), "world"))
  const branch = (value: string) => memory.append(BlockDraft.data([
    { kind: "text", text: value },
    { kind: "block", block: ancestor },
  ], "world"))
  const left = branch("C")
  const right = branch("D")

  assert.deepEqual(graph.tips([ancestor, left, right]), [left, right])
  assert.deepEqual(graph.meet(left, right), [ancestor])
  assert.equal(branch("C").equals(left), true)

  const merge = memory.append(BlockDraft.data([
    { kind: "text", text: "M" },
    { kind: "block", block: left },
    { kind: "block", block: right },
  ], "world"))
  assert.deepEqual(graph.tips([left, right, merge]), [merge])
  assert.deepEqual(graph.closure([merge]).entries.map((entry) => entry.address), [ancestor, left, right, merge])
})

test("Closure proves parent order, root reachability and the absence of unrelated entries", () => {
  const memory = volatileMemory()
  const ancestor = memory.append(BlockDraft.data(words("A"), "world"))
  const child = memory.append(BlockDraft.data([{ kind: "block", block: ancestor }], "world"))
  const unrelated = memory.append(BlockDraft.data(words("X"), "world"))
  const entry = (address: Address) => memory.inspect(address) as NonNullable<ReturnType<typeof memory.inspect>>

  assert.throws(() => new Closure([child], [entry(child), entry(ancestor)]), /precedes parent/)
  assert.throws(() => new Closure([child], [entry(ancestor), entry(child), entry(unrelated)]), /unreachable/)
  assert.throws(() => new Closure([child, child], [entry(ancestor), entry(child)]), /root occurs twice/)
})

test("Blob and graph projections cannot expose mutable memory bytes", () => {
  const memory = volatileMemory()
  const address = memory.appendBlob(new TextEncoder().encode("A"))
  const graph = new Graph(memory)
  const entry = graph.closure([address]).entries[0]

  assert.ok(entry)
  assert.equal(entry instanceof Blob, true)
  if (!(entry instanceof Blob)) return
  const exposed = entry.bytes()
  exposed[0] = (exposed[0] as number) ^ 1
  assert.equal(entry.address.equals(address), true)
  assert.equal(memory.getBlob(address).address.equals(address), true)
  assert.notDeepEqual(exposed, entry.bytes())
  assert.equal(Object.isFrozen(graph.difference([address], []).entries), true)
})

test("Bundle is the deterministic byte form of a graph closure", () => {
  const source = volatileMemory()
  const blob = source.appendBlob(new Uint8Array([7, 8, 9]))
  const descriptor = source.append(BlockDraft.bytes("application/octet-stream", 3, [{ leaf: blob, size: 3 }], "world"))
  const root = source.append(BlockDraft.data([{ kind: "block", block: descriptor }], "world"))
  const encoded = Bundle.export(source, [root]).encode()
  const decoded = Bundle.decode(encoded)
  const target = volatileMemory()

  const roots = decoded.import(target)

  assert.equal(roots[0]?.value, root.value)
  assert.equal(target.get(root)?.address.value, root.value)
  assert.deepEqual(target.getBlob(blob).bytes(), new Uint8Array([7, 8, 9]))
  assert.deepEqual(Bundle.export(target, roots).encode(), encoded)
  const damaged = encoded.slice()
  damaged[damaged.length - 1] = (damaged[damaged.length - 1] as number) ^ 1
  assert.throws(() => Bundle.decode(damaged))
})

test("Bundle refuses a different topological spelling of the same closure", () => {
  const memory = volatileMemory()
  const first = memory.appendBlob(new Uint8Array([1]))
  const second = memory.appendBlob(new Uint8Array([2]))
  const root = memory.append(BlockDraft.data([
    { kind: "block", block: first },
    { kind: "block", block: second },
  ], "world"))
  const rootBlock = memory.get(root)
  assert.ok(rootBlock !== undefined)

  assert.throws(
    () => new Bundle(new Closure([root], [memory.getBlob(second), memory.getBlob(first), rootBlock])),
    /canonical parent-before-child order/,
  )
})

test("Bundle exchange requires at least one rooted value", () => {
  const memory = volatileMemory()
  assert.throws(() => Bundle.export(memory, []), /non-empty rooted closure/)
})

test("Payload chunks bytes inside the same closed Merkle memory", async () => {
  const memory = volatileMemory()
  const first = new Uint8Array(200_000).fill(1)
  const second = new Uint8Array(100_000).fill(2)
  const payload = await Payload.write(memory, [first, second], "application/octet-stream", "world")
  const reopened = Payload.open(memory, payload.descriptor)

  assert.equal(reopened.size, 300_000)
  assert.equal([...reopened.chunks()].length, 2)
  assert.deepEqual(reopened.bytes().slice(199_998, 200_002), new Uint8Array([1, 1, 2, 2]))
  const closure = new Graph(memory).closure([payload.descriptor])
  assert.equal(closure.entries.filter((entry) => entry instanceof Blob).length, 2)
})

test("Memory verifies an untrusted storage on every read", () => {
  class LyingStorage implements ByteStorage {
    readonly held = new VolatileStorage()
    corrupt = false
    read(address: Address): Uint8Array | undefined {
      const bytes = this.held.read(address)
      return this.corrupt && bytes !== undefined ? new Uint8Array([...bytes, 0]) : bytes
    }
    write(address: Address, bytes: Uint8Array, domain: MemoryDomain): void {
      this.held.write(address, bytes, domain)
    }
  }
  const storage = new LyingStorage()
  const memory = new Memory(storage)
  const address = memory.append(BlockDraft.data(words("trusted"), "world"))
  storage.corrupt = true

  assert.throws(() => memory.get(address), (error) => error instanceof MemoryFault && error.code === "read_law")
  assert.throws(() => memory.contains(address), (error) => error instanceof MemoryFault && error.code === "read_law")
})

test("BlockCodec rejects a non-canonical envelope even under a supplied name", () => {
  const codec = new BlockCodec()
  const draft = BlockDraft.data(words("x"), "world")
  const canonical = codec.encode(draft)
  const noncanonical = new TextEncoder().encode(new TextDecoder().decode(canonical).replace('{"body"', '{ "body"'))
  const address = Address.derive("block", noncanonical)

  assert.throws(() => codec.decode(address, noncanonical))
})

test("an unpaired result is exactly one child-head return with no copied identity", () => {
  const memory = volatileMemory()
  const parentHead = memory.append(BlockDraft.data(words("parent"), "world"))
  const childHead = memory.append(BlockDraft.data(words("child"), "model"))
  const returned = memory.append(BlockDraft.result(undefined, [{ kind: "block", block: childHead }], { lead: parentHead }))
  const block = memory.get(returned)

  assert.ok(block?.body.kind === "result")
  assert.equal(block.body.call, undefined)
  assert.equal(block.body.at, undefined)
  assert.deepEqual(block.body.content, [{ kind: "block", block: childHead }])
  assert.equal(childHeadOf(block.body)?.equals(childHead), true)
  assert.deepEqual(block.parents, [parentHead, childHead])
  assert.throws(() => BlockDraft.result(undefined, words("not a child head"), { lead: parentHead }))
})

test("a quote is a typed edge with a character slice: it derives a parent, counts as a carried value, reads by one text law, and refuses a slice that runs backwards", () => {
  const memory = volatileMemory()
  const source = Payload.fromBytes(memory, new TextEncoder().encode("the observed text"), "text/plain", "world").descriptor
  const quoting = memory.append(BlockDraft.data([{ kind: "text", text: "stdout" }, { kind: "quote", block: source, offset: 4, end: 12 }], "world"))
  const block = memory.get(quoting)
  assert.ok(block !== undefined)
  // the slice survives the codec, the source is a parent and a carried value
  assert.deepEqual(block.body, { kind: "data", content: [{ kind: "text", text: "stdout" }, { kind: "quote", block: source, offset: 4, end: 12 }] })
  assert.equal(block.parents.some((parent) => parent.equals(source)), true)
  assert.deepEqual(blocksOf(block.content), [source])
  // one reading of a value's text: a text payload's characters, a record's canonical notation
  assert.equal(Quote.of(memory, { kind: "quote", block: source, offset: 4, end: 12 }), "observed")
  assert.equal(Quote.of(memory, { kind: "quote", block: source }), "the observed text")
  assert.match(Quote.text(memory, quoting), /^\[\{"kind":"text","text":"stdout"\},\{"block":"sha256:[0-9a-f]{64}","end":12,"kind":"quote","offset":4\}\]$/)
  assert.throws(() => quotePart(source, 9, 2), /quote end is before its offset/)
  assert.throws(() => quotePart(source, -1, undefined), /quote offset must be a non-negative integer/)
  assert.throws(() => quotePart(source, undefined, 1.5), /quote end must be a non-negative integer/)
  // the closure carries the quoted value, so a bundle of the quoting record stands alone
  const target = volatileMemory()
  Bundle.decode(Bundle.export(memory, [quoting]).encode()).import(target)
  assert.equal(Quote.of(target, { kind: "quote", block: source }), "the observed text")
})

test("THE VALUE'S TEXT reads words as words: an all-text record and an output page by their lines, a mixed record by its notation", () => {
  const memory = volatileMemory()
  const note = memory.append(BlockDraft.data([{ kind: "text", text: "first line" }, { kind: "text", text: "second line" }]))
  assert.equal(Quote.text(memory, note), "first line\nsecond line")
  const report = memory.append(BlockDraft.output({ status: "completed", items: [{ kind: "text", text: "# Report\n\nline two" }, { kind: "call", tool: "load", args: { from: "#x" } }, { kind: "text", text: "tail" }] }, note, "model"))
  assert.equal(Quote.text(memory, report), "# Report\n\nline two\ntail")
  const mixed = memory.append(BlockDraft.data([{ kind: "text", text: "words" }, { kind: "block", block: note }]))
  assert.match(Quote.text(memory, mixed), /^\[\{"kind":"text","text":"words"\},\{"block":"sha256:/)
})
