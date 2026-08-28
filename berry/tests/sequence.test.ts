import assert from "node:assert/strict"
import { test } from "node:test"
import { volatileMemory } from "../adapters/volatile-storage.ts"
import { BlockDraft } from "../memory/block.ts"
import { Sequence } from "../memory/sequence.ts"

test("Sequence has one canonical address for one finite function", () => {
  const memory = volatileMemory()
  const alpha = memory.append(BlockDraft.data([{ kind: "text", text: "alpha" }], "world"))
  const beta = memory.append(BlockDraft.data([{ kind: "text", text: "beta" }], "world"))
  const first = new Sequence([alpha, beta, alpha]).write(memory)
  const same = new Sequence([alpha, beta, alpha]).write(memory)
  const reordered = new Sequence([alpha, alpha, beta]).write(memory)

  assert.equal(first.value, same.value)
  assert.notEqual(first.value, reordered.value)
  const block = memory.get(first)
  assert.ok(block)
  assert.deepEqual(block.content, [
    { kind: "json", value: { sequence: true } },
    { kind: "block", block: alpha },
    { kind: "block", block: beta },
    { kind: "block", block: alpha },
  ])
  assert.deepEqual(block.parents, [alpha, beta])
  assert.deepEqual(Sequence.from(block).values, [alpha, beta, alpha])
})

test("Sequence derives positions, permits repetition, and has one empty form", () => {
  const memory = volatileMemory()
  const value = memory.append(BlockDraft.data([{ kind: "text", text: "value" }], "world"))
  const sequence = new Sequence([value, value])
  const empty = new Sequence().write(memory)

  assert.equal(sequence.length, 2)
  assert.equal(sequence.get(0)?.equals(value), true)
  assert.equal(sequence.get(1)?.equals(value), true)
  assert.equal(sequence.get(-1), undefined)
  assert.equal(sequence.get(2), undefined)
  assert.deepEqual(memory.get(empty)?.content, [{ kind: "json", value: { sequence: true } }])
  assert.deepEqual(Sequence.from(memory.get(empty) as NonNullable<ReturnType<typeof memory.get>>).values, [])
})

test("Sequence refuses malformed manifests and non-extensional parents", () => {
  const memory = volatileMemory()
  const value = memory.append(BlockDraft.data([{ kind: "text", text: "value" }], "world"))
  const malformed = memory.append(BlockDraft.data([
    { kind: "json", value: { sequence: 1 } },
    { kind: "block", block: value },
  ], "world"))
  const mixed = memory.append(BlockDraft.data([
    { kind: "json", value: { sequence: true } },
    { kind: "text", text: "not a graph value" },
  ], "world"))
  const unrelated = memory.append(BlockDraft.data([]))
  const hiddenParent = memory.append(new BlockDraft({
    kind: "data",
    content: [{ kind: "json", value: { sequence: true } }, { kind: "block", block: value }],
  }, "world", [unrelated]))
  const ordinary = memory.append(BlockDraft.data([]))

  assert.throws(() => Sequence.from(memory.get(malformed) as NonNullable<ReturnType<typeof memory.get>>), /exactly/)
  assert.throws(() => Sequence.from(memory.get(mixed) as NonNullable<ReturnType<typeof memory.get>>), /block part/)
  assert.throws(() => Sequence.from(memory.get(hiddenParent) as NonNullable<ReturnType<typeof memory.get>>), /parents differ/)
  assert.throws(() => Sequence.from(memory.get(ordinary) as NonNullable<ReturnType<typeof memory.get>>), /manifest is invalid/)
  assert.equal(Sequence.of(memory.get(malformed)), undefined)
  assert.equal(Sequence.of(memory.get(mixed)), undefined)
  assert.equal(Sequence.of(memory.get(hiddenParent)), undefined)
})
