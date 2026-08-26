import test from "node:test"
import assert from "node:assert/strict"
import { Address } from "../memory/address.ts"
import { Blob } from "../memory/blob.ts"
import { BlockCodec, BlockDraft } from "../memory/block.ts"
import { Bundle } from "../memory/bundle.ts"
import { CanonicalCodec } from "../memory/codec.ts"
import { Closure, Graph } from "../memory/graph.ts"
import type { ByteStorage } from "../memory/memory.ts"
import { Memory, MemoryFault, VolatileStorage } from "../memory/memory.ts"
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

test("Memory derives identity, is idempotent, and refuses a missing parent", () => {
  const memory = Memory.volatile()
  const draft = BlockDraft.data(words("value"), "world")
  const first = memory.append(draft)
  const second = memory.append(draft)

  assert.equal(first.value, second.value)
  assert.equal(memory.get(first)?.content[0]?.kind, "text")
  const absent = Address.derive("block", new Uint8Array([1, 2, 3]))
  assert.throws(() => memory.append(new BlockDraft({ kind: "data", content: words("bad") }, "world", [absent])), (error) => error instanceof MemoryFault && error.code === "parents_missing")
})

test("Block and Blob share one address space without sharing identity", () => {
  const memory = Memory.volatile()
  const bytes = new TextEncoder().encode("raw bytes")
  const blob = memory.appendBlob(bytes)
  const block = memory.append(BlockDraft.data(words("raw bytes"), "world"))

  assert.notEqual(blob.value, block.value)
  assert.deepEqual(memory.getBlob(blob).bytes(), bytes)
  assert.equal(memory.get(blob), undefined)
  assert.throws(() => memory.getBlob(block), (error) => error instanceof MemoryFault && error.code === "wrong_kind")
})

test("Graph derives closure, reachability, difference and tips from local parent edges", () => {
  const memory = Memory.volatile()
  const root = memory.append(BlockDraft.data(words("root"), "world"))
  const middle = memory.append(BlockDraft.input(words("middle"), root, root))
  const head = memory.append(BlockDraft.output({ stop: "halt", content: words("head") }, { head: middle, base: root, tag: root }))
  const graph = new Graph(memory)
  const closure = graph.closure([head])

  assert.deepEqual(closure.entries.map((entry) => entry.address.value), [root.value, middle.value, head.value])
  assert.deepEqual(graph.parents(head).map((address) => address.value), [middle.value, root.value])
  assert.equal(graph.reachable(head, root), true)
  assert.equal(graph.reachable(root, head), false)
  assert.deepEqual(graph.difference([head], [root]).entries.map((entry) => entry.address.value), [middle.value, head.value])
  assert.deepEqual(graph.tips([root, middle, head]).map((address) => address.value), [head.value])
})

test("fork and merge are append compositions while meet is a graph query", () => {
  const memory = Memory.volatile()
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
  const memory = Memory.volatile()
  const ancestor = memory.append(BlockDraft.data(words("A"), "world"))
  const child = memory.append(BlockDraft.data([{ kind: "block", block: ancestor }], "world"))
  const unrelated = memory.append(BlockDraft.data(words("X"), "world"))
  const entry = (address: Address) => memory.inspect(address) as NonNullable<ReturnType<typeof memory.inspect>>

  assert.throws(() => new Closure([child], [entry(child), entry(ancestor)]), /precedes parent/)
  assert.throws(() => new Closure([child], [entry(ancestor), entry(child), entry(unrelated)]), /unreachable/)
  assert.throws(() => new Closure([child, child], [entry(ancestor), entry(child)]), /root occurs twice/)
})

test("Blob and graph projections cannot expose mutable memory bytes", () => {
  const memory = Memory.volatile()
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
  const source = Memory.volatile()
  const blob = source.appendBlob(new Uint8Array([7, 8, 9]))
  const descriptor = source.append(BlockDraft.bytes("application/octet-stream", 3, [{ leaf: blob, size: 3 }], "world"))
  const root = source.append(BlockDraft.data([{ kind: "block", block: descriptor }], "world"))
  const encoded = Bundle.capture(source, [root]).encode()
  const decoded = Bundle.decode(encoded)
  const target = Memory.volatile()

  const roots = decoded.install(target)

  assert.equal(roots[0]?.value, root.value)
  assert.equal(target.get(root)?.address.value, root.value)
  assert.deepEqual(target.getBlob(blob).bytes(), new Uint8Array([7, 8, 9]))
  assert.deepEqual(Bundle.capture(target, roots).encode(), encoded)
  const damaged = encoded.slice()
  damaged[damaged.length - 1] = (damaged[damaged.length - 1] as number) ^ 1
  assert.throws(() => Bundle.decode(damaged))
})

test("Bundle exchange requires at least one rooted value", () => {
  const memory = Memory.volatile()
  assert.throws(() => Bundle.capture(memory, []), /non-empty rooted closure/)
})

test("Payload chunks bytes inside the same closed Merkle memory", async () => {
  const memory = Memory.volatile()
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
    write(address: Address, bytes: Uint8Array): void {
      this.held.write(address, bytes)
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
