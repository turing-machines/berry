import test from "node:test"
import assert from "node:assert/strict"
import { Address } from "../memory/address.ts"
import { BlockCodec, BlockDraft } from "../memory/block.ts"
import { Bundle } from "../memory/bundle.ts"
import { CanonicalCodec } from "../memory/codec.ts"
import { MemoryGraph } from "../memory/graph.ts"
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
  assert.equal(Address.parse(Address.derive("record", left).value).value, Address.derive("record", right).value)
  assert.notEqual(Address.derive("record", left).value, Address.derive("leaf", left).value)
  assert.deepEqual(CanonicalCodec.valueSchema, { type: ["null", "boolean", "number", "string", "array", "object"] })
})

test("Memory derives identity, is idempotent, and refuses a missing parent", () => {
  const memory = Memory.volatile()
  const draft = BlockDraft.data(words("value"), "world")
  const first = memory.append(draft)
  const second = memory.append(draft)

  assert.equal(first.value, second.value)
  assert.equal(memory.read(first)?.content[0]?.kind, "text")
  const absent = Address.derive("record", new Uint8Array([1, 2, 3]))
  assert.throws(() => memory.append(new BlockDraft({ kind: "data", content: words("bad") }, "world", [absent])), (error) => error instanceof MemoryFault && error.code === "parents_missing")
})

test("record and leaf domains share one address space without sharing identity", () => {
  const memory = Memory.volatile()
  const bytes = new TextEncoder().encode("raw bytes")
  const leaf = memory.writeBytes(bytes)
  const record = memory.append(BlockDraft.data(words("raw bytes"), "world"))

  assert.notEqual(leaf.value, record.value)
  assert.deepEqual(memory.readBytes(leaf), bytes)
  assert.equal(memory.read(leaf), undefined)
  assert.throws(() => memory.readBytes(record), (error) => error instanceof MemoryFault && error.code === "wrong_kind")
})

test("a closure is parent-before-child and range reads no global order", () => {
  const memory = Memory.volatile()
  const root = memory.append(BlockDraft.data(words("root"), "world"))
  const middle = memory.append(BlockDraft.input(words("middle"), root, root))
  const head = memory.append(BlockDraft.output({ stop: "halt", content: words("head") }, { head: middle, base: root, tag: root }))
  const graph = new MemoryGraph(memory)
  const closure = graph.closure([head])

  assert.deepEqual(closure.entries.map((entry) => entry.address.value), [root.value, middle.value, head.value])
  assert.deepEqual(graph.range([root], [head]).entries.map((entry) => entry.address.value), [middle.value, head.value])
  assert.deepEqual(graph.tips([root, middle, head]).map((address) => address.value), [head.value])
})

test("Bundle is the deterministic byte form of a graph closure", () => {
  const source = Memory.volatile()
  const leaf = source.writeBytes(new Uint8Array([7, 8, 9]))
  const descriptor = source.append(BlockDraft.bytes("application/octet-stream", 3, [{ leaf, size: 3 }], "world"))
  const root = source.append(BlockDraft.data([{ kind: "block", block: descriptor }], "world"))
  const encoded = Bundle.capture(source, [root]).encode()
  const decoded = Bundle.decode(encoded)
  const target = Memory.volatile()

  const roots = decoded.install(target)

  assert.equal(roots[0]?.value, root.value)
  assert.equal(target.read(root)?.address.value, root.value)
  assert.deepEqual(target.readBytes(leaf), new Uint8Array([7, 8, 9]))
  assert.deepEqual(Bundle.capture(target, roots).encode(), encoded)
  const damaged = encoded.slice()
  damaged[damaged.length - 1] = (damaged[damaged.length - 1] as number) ^ 1
  assert.throws(() => Bundle.decode(damaged))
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
  const closure = new MemoryGraph(memory).closure([payload.descriptor])
  assert.equal(closure.entries.filter((entry) => entry.domain === "leaf").length, 2)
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
    has(address: Address): boolean {
      return this.held.has(address)
    }
  }
  const storage = new LyingStorage()
  const memory = new Memory(storage)
  const address = memory.append(BlockDraft.data(words("trusted"), "world"))
  storage.corrupt = true

  assert.throws(() => memory.read(address), (error) => error instanceof MemoryFault && error.code === "read_law")
  assert.throws(() => memory.has(address), (error) => error instanceof MemoryFault && error.code === "read_law")
})

test("BlockCodec rejects a non-canonical envelope even under a supplied name", () => {
  const codec = new BlockCodec()
  const draft = BlockDraft.data(words("x"), "world")
  const canonical = codec.encode(draft)
  const noncanonical = new TextEncoder().encode(new TextDecoder().decode(canonical).replace('{"body"', '{ "body"'))
  const address = Address.derive("record", noncanonical)

  assert.throws(() => codec.decode(address, noncanonical))
})
