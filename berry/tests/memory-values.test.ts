import assert from "node:assert/strict"
import test from "node:test"
import { Address } from "../memory/address.ts"
import { Block } from "../memory/block.ts"
import { Memory } from "../memory/memory.ts"
import { VolatileStorage } from "../adapters/storage/volatile-storage.ts"
import { exportBundle, importBundle } from "../memory/bundle.ts"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { FileStorage, FileHead } from "../adapters/storage/file-storage.ts"

test("Address owns Buffer and offset-view bytes, including bytes returned from a hash", () => {
  const source = Buffer.alloc(64, 7)
  const address = new Address(source.subarray(16, 48))
  const text = "07".repeat(32)
  source.fill(0)
  address.bytes().fill(1)
  assert.equal(address.toString(), text)
  const hashed = Address.hash(new Uint8Array([1, 2, 3]))
  const digest = hashed.toString()
  hashed.bytes().fill(0)
  assert.equal(hashed.toString(), digest)
})

test("Block owns one immutable canonical value across Buffer construction, decode and all projections", () => {
  const a = new Address(Buffer.alloc(32, 17)), b = new Address(Buffer.alloc(32, 34))
  const source = Buffer.from([3, 4, 5])
  const block = new Block(source, [b, a, a])
  const expected = Buffer.concat([Buffer.from([0, 0, 0, 2]), Buffer.alloc(32, 17), Buffer.alloc(32, 34), source])
  const address = Address.hash(expected)
  assert.deepEqual(Buffer.from(block.bytes()), expected)
  assert.equal(block.dataSize, 3)
  assert.ok(block.address.equals(address))
  source.fill(0)
  block.bytes().fill(0)
  block.data().fill(0)
  block.address.bytes().fill(0)
  block.edges[0]!.bytes().fill(0)
  assert.deepEqual(Buffer.from(block.bytes()), expected)
  const carrier = Buffer.concat([Buffer.from([99]), expected, Buffer.from([88])])
  const decoded = Block.decode(carrier.subarray(1, carrier.length - 1))
  carrier.fill(0)
  assert.ok(decoded.equals(block))
  assert.ok(decoded.address.equals(address))
  assert.equal(new Block(new Uint8Array([3, 4, 6]), [a, b]).equals(block), false)
  assert.equal(new Block(new Uint8Array([3, 4, 5]), [a]).equals(block), false)
})

test("Block decoding still rejects truncated, duplicate and unsorted edge tables", () => {
  assert.throws(() => Block.decode(Buffer.alloc(3)), /truncated/)
  assert.throws(() => Block.decode(Buffer.from([0, 0, 0, 1])), /edge table is truncated/)
  for (const second of [17, 16]) {
    const bytes = Buffer.concat([Buffer.from([0, 0, 0, 2]), Buffer.alloc(32, 17), Buffer.alloc(32, second)])
    assert.throws(() => Block.decode(bytes), /canonical set/)
  }
})

test("immutable Block identity does not cache storage integrity or presence", () => {
  const encoded = Buffer.from([0, 0, 0, 0, 21, 22])
  const original = Buffer.from(encoded)
  const address = Address.hash(encoded)
  let present = true
  const memory = new Memory({ read: () => present ? encoded : undefined, write: () => {} })
  const block = memory.get(address)!
  encoded[5] = 0
  assert.deepEqual([...block.data()], [21, 22])
  assert.ok(block.address.equals(address))
  assert.throws(() => memory.get(address), /do not hash/)
  assert.throws(() => memory.append(new Uint8Array([21, 22]), []), /do not hash/)
  encoded.set(original)
  assert.ok(memory.get(address)!.equals(block))
  present = false
  assert.equal(memory.get(address), undefined)
  assert.throws(() => memory.append(new Uint8Array([1]), []), /did not preserve/)
})

test("storage snapshots and bundle round trips preserve addresses and bytes", () => {
  const storage = new VolatileStorage()
  const encoded = Buffer.from([0, 0, 0, 0, 9])
  const address = Address.hash(encoded)
  storage.write(address, encoded)
  encoded.fill(0)
  storage.read(address)!.fill(0)
  const memory = new Memory(storage)
  assert.deepEqual([...memory.get(address)!.data()], [9])
  const head = memory.append(new Uint8Array([10]), [address])
  const wire = exportBundle(memory, head)
  const restored = new Memory(new VolatileStorage())
  assert.ok(importBundle(restored, wire).equals(head))
  assert.deepEqual(exportBundle(restored, head), wire)
})

test("durable graph reads preserve ownership, detect later corruption and reopen the same selected head", async t => {
  const root = await mkdtemp(join(tmpdir(), "berry-memory-value-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const storage = new FileStorage(join(root, "blocks"))
  const memory = new Memory(storage)
  const leaf = memory.append(Buffer.from([1, 2, 3]), [])
  const head = memory.append(Buffer.from([4, 5]), [leaf])
  const heads = new FileHead(root)
  assert.equal(heads.compareExchange(undefined, head), true)
  const reopened = new Memory(new FileStorage(join(root, "blocks")))
  const selected = new FileHead(root).read()!
  assert.ok(selected.equals(head))
  const first = reopened.get(leaf)!
  first.data().fill(0)
  first.bytes().fill(0)
  first.address.bytes().fill(0)
  assert.deepEqual([...first.data()], [1, 2, 3])
  assert.deepEqual([...reopened.get(leaf)!.data()], [1, 2, 3])
  assert.deepEqual(exportBundle(reopened, selected), exportBundle(memory, head))
  await writeFile(join(root, "blocks", leaf.toString()), Buffer.from([0, 0, 0, 0, 9]))
  assert.throws(() => reopened.get(leaf), /do not hash/)
  assert.throws(() => reopened.append(Buffer.from([6]), [leaf]), /do not hash/)
  assert.ok(new FileHead(root).read()!.equals(head))
  assert.equal(storage.read(Address.hash(new Uint8Array([99]))), undefined)
})
