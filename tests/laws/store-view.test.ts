import { test } from "node:test"
import assert from "node:assert/strict"
import type { JsonValue } from "../../core/json.ts"
import { Block, MESSAGE_TYPE } from "../../core/block.ts"
import type { BlockId } from "../../core/codec.ts"
import { storeKeyFrom } from "../../core/names.ts"
import { classifyKey, foldStoreEntry, foldStoreView, inCanonicalKeyOrder } from "../../core/store.ts"

const provenance = { kind: "machine", data: null }

const rig = () => {
  const blocks = new Map<string, Block>()
  const add = (payload: JsonValue, parents: readonly BlockId[]): Block => {
    const block = Block.create({ type: MESSAGE_TYPE, payload, provenance, parents })
    blocks.set(block.id, block)
    return block
  }
  /** A content block a record can point at — the fold speaks identities
   * only (§8.1), so the content is inert scenery here. */
  const content = (mark: number): Block => add({ role: "assistant", parts: [{ kind: "text", text: `content ${mark}` }] }, [])
  const put = (tip: BlockId, key: string, block: BlockId | null, tool = "sys_store"): Block => {
    const call = add({ role: "tool_call", tool, input: {}, targets: {} }, [tip])
    return add({ role: "tool_result", call: call.id, status: "ok", store: { key, block } }, [call.id])
  }
  return { add, content, put, reader: (id: BlockId) => blocks.get(id) }
}

test("§8.4 a pure fold along parents[0]: later results shadow earlier, null removes", () => {
  const { add, content, put, reader } = rig()
  const root = add({ role: "user", parts: [] }, [])
  const [a, b] = [content(1), content(2)]
  const first = put(root.id, "memory/x", a.id)
  const second = put(first.id, "memory/x", b.id)
  assert.equal(foldStoreView(reader, second.id).get(storeKeyFrom("memory/x"))?.block, b.id)
  const cleared = put(second.id, "memory/x", null)
  assert.equal(foldStoreView(reader, cleared.id).get(storeKeyFrom("memory/x")), undefined)
})

test("§8.4 merge parents import nothing — the walk never leaves the first-parent path", () => {
  const { add, content, put, reader } = rig()
  const rootA = add({ role: "user", parts: [] }, [])
  const rootB = add({ role: "user", parts: ["other"].map((t) => ({ kind: "text", text: t })) }, [])
  const boundB = put(rootB.id, "memory/b", content(1).id)
  const merge = add({ role: "assistant", parts: [] }, [rootA.id, boundB.id])
  assert.equal(foldStoreView(reader, merge.id).get(storeKeyFrom("memory/b")), undefined)
})

test("§8.4 a field named store on any other result is inert", () => {
  const { add, content, put, reader } = rig()
  const root = add({ role: "user", parts: [] }, [])
  const stray = put(root.id, "memory/stray", content(1).id, "search")
  assert.equal(foldStoreView(reader, stray.id).get(storeKeyFrom("memory/stray")), undefined)
})

test("§8.3 non-success changes no view", () => {
  const { add, content, put, reader } = rig()
  const root = add({ role: "user", parts: [] }, [])
  const kept = content(1)
  const settled = put(root.id, "memory/kept", kept.id)
  const call = add({ role: "tool_call", tool: "sys_store", input: {}, targets: {} }, [settled.id])
  const failed = add({ role: "tool_result", call: call.id, status: "cancelled", fault: { code: "interrupted" } }, [call.id])
  assert.equal(foldStoreView(reader, failed.id).get(storeKeyFrom("memory/kept"))?.block, kept.id)
})

test("§9.1 recognized keys and the inert rest", () => {
  assert.deepEqual(classifyKey(storeKeyFrom("context")), { kind: "context" })
  assert.deepEqual(classifyKey(storeKeyFrom("tools/search")), { kind: "tool", tool: "search" })
  assert.deepEqual(classifyKey(storeKeyFrom("tools/Bad")), { kind: "tool-malformed" })
  assert.deepEqual(classifyKey(storeKeyFrom("window/after")), { kind: "window-after" })
  assert.deepEqual(classifyKey(storeKeyFrom("model/config")), { kind: "model-config" })
  for (const inert of ["window/before", "model/params", "memory/anything", "context/extra", "prompts/anything", "head"]) {
    assert.deepEqual(classifyKey(storeKeyFrom(inert)), { kind: "free" })
  }
})

test("§8.4 fold equivalence: random interleavings of set, shadow and clear fold to the reference view; merge parents import nothing", () => {
  // deterministic PRNG so the witness replays byte-identically
  let seed = 0x5eed01
  const rand = (): number => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    return seed / 0x7fffffff
  }
  for (let round = 0; round < 25; round += 1) {
    const { add, content, put, reader } = rig()
    const keys = ["memory/a", "memory/b", "prefix/c", "notes/d"]
    const targets = Array.from({ length: 8 }, (_v, i) => content(i))
    // the reference fold: a plain map replayed in chain order
    const reference = new Map<string, string>()
    let tip = add({ role: "user", parts: [] }, []).id
    // a side fragment merged in along the way must import nothing
    const side = put(add({ role: "user", parts: [] }, []).id, "memory/foreign", content(99).id)
    for (let i = 0; i < 30; i += 1) {
      const key = keys[Math.floor(rand() * keys.length)] as string
      if (rand() < 0.25) {
        tip = put(tip, key, null).id
        reference.delete(key)
      } else {
        const target = targets[Math.floor(rand() * targets.length)] as Block
        tip = put(tip, key, target.id).id
        reference.set(key, target.id as string)
      }
      if (rand() < 0.15) {
        tip = add({ role: "assistant", parts: [] }, [tip, side.id]).id // a merge: parents[1] carries the foreign fragment
      }
    }
    const view = foldStoreView(reader, tip)
    assert.equal(view.get(storeKeyFrom("memory/foreign")), undefined) // merge parents import nothing
    const folded = new Map([...view].map(([key, entry]) => [key as string, entry.block as string]))
    assert.deepEqual(folded, reference)
  }
})

test("§8.4 the single-key fold agrees with the full view — shadowed, cleared, absent — and stops at the deciding record", () => {
  const { add, content, put, reader } = rig()
  const root = add({ role: "user", parts: [] }, [])
  const [a, b] = [content(1), content(2)]
  const first = put(root.id, "prefix/head", a.id)
  const shadowed = put(first.id, "prefix/head", b.id)
  const key = storeKeyFrom("prefix/head")
  assert.deepEqual(foldStoreEntry(reader, shadowed.id, key), foldStoreView(reader, shadowed.id).get(key))
  assert.equal(foldStoreEntry(reader, shadowed.id, key)?.block, b.id)
  assert.equal(foldStoreEntry(reader, put(shadowed.id, "prefix/head", null).id, key), undefined, "a cleared key answers undefined exactly as the full view omits it")
  assert.equal(foldStoreEntry(reader, shadowed.id, storeKeyFrom("memory/absent")), undefined)
  // the early stop is the point (§10.9 scans every open head each
  // composition): once the shadowing record decides, the walk never
  // reaches the older record or the root
  const visited = new Set<string>()
  const tracing = (id: BlockId) => {
    visited.add(id as string)
    return reader(id)
  }
  foldStoreEntry(tracing, shadowed.id, key)
  assert.ok(!visited.has(first.id as string) && !visited.has(root.id as string), "the walk stopped at the deciding record")
})

test("§9.3 canonical key byte order, never insertion order", () => {
  const { add, content, put, reader } = rig()
  const root = add({ role: "user", parts: [] }, [])
  const z = put(root.id, "prefix/zulu", content(1).id)
  const a = put(z.id, "prefix/alpha", content(2).id)
  const keys = inCanonicalKeyOrder(foldStoreView(reader, a.id)).map((b) => b.key)
  assert.deepEqual(keys, ["prefix/alpha", "prefix/zulu"])
})

test("§9.7 a store entry affects the NEXT Step: the fold answers from the captured tip, so a running request's composition never moves", () => {
  // The Step folds from the tip it CAPTURED (§16.1); an entry landing
  // after the capture changes the next fold, never the standing one —
  // the same reader over the same tip is one answer forever.
  const { add, content, put, reader } = rig()
  const root = add({ role: "user", parts: [] }, [])
  const held = content(1)
  const captured = put(root.id, "notes/plan", held.id)
  const before = foldStoreView(reader, captured.id)
  // A later entry lands PAST the captured tip while the pass runs.
  const later = content(2)
  put(captured.id, "notes/plan", later.id)
  const during = foldStoreView(reader, captured.id)
  assert.deepEqual(during, before, "the captured tip's fold is immutable — a running request cannot be modified")
  assert.equal(during.get(storeKeyFrom("notes/plan"))?.block, held.id)
})
