import { test } from "node:test"
import assert from "node:assert/strict"
import type { JsonValue } from "../../core/json.ts"
import { Block, MESSAGE_TYPE } from "../../core/block.ts"
import type { BlockId } from "../../core/codec.ts"
import { bindingKeyFrom } from "../../core/names.ts"
import { classifyKey, foldBindingView, inCanonicalKeyOrder } from "../../core/binding-view.ts"

const provenance = { kind: "machine", data: null }

const rig = () => {
  const blocks = new Map<string, Block>()
  const add = (payload: JsonValue, parents: readonly BlockId[]): Block => {
    const block = Block.create({ type: MESSAGE_TYPE, payload, provenance, parents })
    blocks.set(block.id, block)
    return block
  }
  const bind = (tip: BlockId, record: JsonValue, tool = "sys_bind"): Block => {
    const call = add({ role: "tool_call", tool, input: {}, targets: {} }, [tip])
    return add({ role: "tool_result", call: call.id, status: "ok", binding: record }, [call.id])
  }
  return { add, bind, reader: (id: BlockId) => blocks.get(id) }
}

test("§9.2 a pure fold along parents[0]: later results shadow earlier, null removes", () => {
  const { add, bind, reader } = rig()
  const root = add({ role: "user", parts: [] }, [])
  const first = bind(root.id, { key: "memory/x", value: 1 })
  const second = bind(first.id, { key: "memory/x", value: 2 })
  assert.equal(foldBindingView(reader, second.id).get(bindingKeyFrom("memory/x"))?.value, 2)
  const cleared = bind(second.id, { key: "memory/x", value: null })
  assert.equal(foldBindingView(reader, cleared.id).get(bindingKeyFrom("memory/x")), undefined)
})

test("§9.2 merge parents import nothing — the walk never leaves the first-parent path", () => {
  const { add, bind, reader } = rig()
  const rootA = add({ role: "user", parts: [] }, [])
  const rootB = add({ role: "user", parts: ["other"].map((t) => ({ kind: "text", text: t })) }, [])
  const boundB = bind(rootB.id, { key: "memory/b", value: true })
  const merge = add({ role: "assistant", parts: [] }, [rootA.id, boundB.id])
  assert.equal(foldBindingView(reader, merge.id).get(bindingKeyFrom("memory/b")), undefined)
})

test("§9.2 a field named binding on any other result is inert", () => {
  const { add, bind, reader } = rig()
  const root = add({ role: "user", parts: [] }, [])
  const stray = bind(root.id, { key: "memory/stray", value: 1 }, "search")
  assert.equal(foldBindingView(reader, stray.id).get(bindingKeyFrom("memory/stray")), undefined)
})

test("§9.3 non-success changes no view", () => {
  const { add, bind, reader } = rig()
  const root = add({ role: "user", parts: [] }, [])
  const settled = bind(root.id, { key: "memory/kept", value: "v" })
  const call = add({ role: "tool_call", tool: "sys_bind", input: {}, targets: {} }, [settled.id])
  const failed = add({ role: "tool_result", call: call.id, status: "cancelled", fault: { code: "interrupted" } }, [call.id])
  assert.equal(foldBindingView(reader, failed.id).get(bindingKeyFrom("memory/kept"))?.value, "v")
})

test("§9.5 recognized keys and the inert rest", () => {
  assert.deepEqual(classifyKey(bindingKeyFrom("prefix/task")), { kind: "prefix" })
  assert.deepEqual(classifyKey(bindingKeyFrom("tools/search")), { kind: "tool", tool: "search" })
  assert.deepEqual(classifyKey(bindingKeyFrom("tools/Bad")), { kind: "tool-malformed" })
  assert.deepEqual(classifyKey(bindingKeyFrom("window/after")), { kind: "window-after" })
  assert.deepEqual(classifyKey(bindingKeyFrom("model/config")), { kind: "model-config" })
  for (const inert of ["window/before", "model/params", "memory/anything", "prefix"]) {
    assert.deepEqual(classifyKey(bindingKeyFrom(inert)), { kind: "inert" })
  }
})

test("§9.2 fold equivalence: random interleavings of set, shadow and clear fold to the reference view; merge parents import nothing", () => {
  // deterministic PRNG so the witness replays byte-identically
  let seed = 0x5eed01
  const rand = (): number => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    return seed / 0x7fffffff
  }
  for (let round = 0; round < 25; round += 1) {
    const { add, bind, reader } = rig()
    const keys = ["memory/a", "memory/b", "prefix/c", "notes/d"]
    // the reference fold: a plain map replayed in chain order
    const reference = new Map<string, number>()
    let tip = add({ role: "user", parts: [] }, []).id
    // a side fragment merged in along the way must import nothing
    const side = bind(add({ role: "user", parts: [] }, []).id, { key: "memory/foreign", value: "imported" })
    for (let i = 0; i < 30; i += 1) {
      const key = keys[Math.floor(rand() * keys.length)] as string
      if (rand() < 0.25) {
        tip = bind(tip, { key, value: null }).id
        reference.delete(key)
      } else {
        const value = Math.floor(rand() * 100)
        tip = bind(tip, { key, value }).id
        reference.set(key, value)
      }
      if (rand() < 0.15) {
        tip = add({ role: "assistant", parts: [] }, [tip, side.id]).id // a merge: parents[1] carries the foreign fragment
      }
    }
    const view = foldBindingView(reader, tip)
    assert.equal(view.get(bindingKeyFrom("memory/foreign")), undefined) // merge parents import nothing
    const folded = new Map([...view].map(([key, binding]) => [key as string, binding.value]))
    assert.deepEqual(folded, reference)
  }
})

test("§9.7 canonical key byte order, never insertion order", () => {
  const { add, bind, reader } = rig()
  const root = add({ role: "user", parts: [] }, [])
  const z = bind(root.id, { key: "prefix/zulu", value: "z" })
  const a = bind(z.id, { key: "prefix/alpha", value: "a" })
  const keys = inCanonicalKeyOrder(foldBindingView(reader, a.id)).map((b) => b.key)
  assert.deepEqual(keys, ["prefix/alpha", "prefix/zulu"])
})
