import assert from "node:assert/strict"
import test from "node:test"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { walk, walkAsync } from "../memory/graph.ts"

test("awaited graph traversal preserves canonical order and visits shared targets once", async () => {
  const memory = volatileMemory()
  const leaf = memory.append(new Uint8Array([1]), [])
  const a = memory.append(new Uint8Array([2]), [leaf])
  const b = memory.append(new Uint8Array([3]), [leaf])
  const root = memory.append(new Uint8Array([4]), [a, b])
  const seen: string[] = []
  let pauses = 0
  for await (const block of walkAsync(memory, root, async () => { pauses++ })) seen.push(block.address.toString())
  assert.deepEqual(seen, [...walk(memory, root)].map(block => block.address.toString()))
  assert.equal(pauses, 4)
  assert.equal(new Set(seen).size, 4)
})

test("a deep graph can be cancelled during descent before reading its entire chain", async () => {
  const memory = volatileMemory()
  let root = memory.append(new Uint8Array([1]), [])
  for (let i = 0; i < 500; i++) root = memory.append(new Uint8Array([2]), [root])
  let reads = 0, yielded = 0
  const controller = new AbortController()
  const reading = { get: (address: typeof root) => { reads++; return memory.get(address) } }
  await assert.rejects(async () => {
    for await (const _ of walkAsync(reading, root, async () => {
      if (reads === 7) controller.abort(new Error("stop descent"))
      controller.signal.throwIfAborted()
    })) yielded++
  }, /stop descent/)
  assert.equal(reads, 7)
  assert.equal(yielded, 0, "postorder starts only after descent; cancellation cannot depend on emitted values")
})
