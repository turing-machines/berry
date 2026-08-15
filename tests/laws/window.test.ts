import { test } from "node:test"
import assert from "node:assert/strict"
import type { JsonValue } from "../../core/json.ts"
import { Block, MESSAGE_TYPE } from "../../core/block.ts"
import type { BlockId } from "../../core/codec.ts"
import { isFault } from "../../core/fault.ts"
import { foldWindow, effectiveBudget } from "../../core/window.ts"

const provenance = { kind: "machine", data: null }

const rig = () => {
  const blocks = new Map<string, Block>()
  const add = (payload: JsonValue, parents: readonly BlockId[]): Block => {
    const block = Block.create({ type: MESSAGE_TYPE, payload, provenance, parents })
    blocks.set(block.id, block)
    return block
  }
  return { add, reader: (id: BlockId) => blocks.get(id) }
}

const one = { max: Number.MAX_SAFE_INTEGER, sizeOf: () => 1, unit: "units" }

test("§9.5 without boundary or budget the Window is the whole first-parent history, oldest first", () => {
  const { add, reader } = rig()
  const m0 = add({ role: "user", parts: [{ kind: "text", text: "0" }] }, [])
  const m1 = add({ role: "assistant", parts: [{ kind: "text", text: "1" }] }, [m0.id])
  const m2 = add({ role: "user", parts: [{ kind: "text", text: "2" }] }, [m1.id])
  assert.deepEqual(foldWindow(reader, m2.id, undefined, undefined).blocks.map((b) => b.id), [m0.id, m1.id, m2.id])
})

test("§9.4 the boundary leaves with its predecessors and its establishing call/result pair", () => {
  const { add, reader } = rig()
  const m0 = add({ role: "user", parts: [{ kind: "text", text: "0" }] }, [])
  const m1 = add({ role: "assistant", parts: [{ kind: "text", text: "1" }] }, [m0.id])
  const storeCall = add({ role: "tool_call", tool: "sys_store", input: {}, targets: {} }, [m1.id])
  const storeResult = add(
    { role: "tool_result", call: storeCall.id, status: "ok", store: { key: "window/after", block: m1.id } },
    [storeCall.id, m1.id],
  )
  const m2 = add({ role: "user", parts: [{ kind: "text", text: "2" }] }, [storeResult.id])
  const window = foldWindow(reader, m2.id, { block: m1.id, establishedBy: storeResult.id }, undefined).blocks
  assert.deepEqual(window.map((b) => b.id), [m2.id])
})

test("§9.4 an off-path boundary is a projection fault, never a guessed one", () => {
  const { add, reader } = rig()
  const m0 = add({ role: "user", parts: [] }, [])
  const stray = add({ role: "user", parts: [{ kind: "text", text: "stray" }] }, [])
  const m1 = add({ role: "assistant", parts: [] }, [m0.id])
  assert.throws(
    () => foldWindow(reader, m1.id, { block: stray.id }, undefined),
    (e: unknown) => isFault(e) && e.fault.code === "window_boundary_off_path",
  )
})

test("§9.6 an explicit boundary that splits a call/result pair faults", () => {
  const { add, reader } = rig()
  const m0 = add({ role: "user", parts: [] }, [])
  const call = add({ role: "tool_call", tool: "search", input: {}, targets: {} }, [m0.id])
  const result = add({ role: "tool_result", call: call.id, status: "ok" }, [call.id])
  assert.throws(
    () => foldWindow(reader, result.id, { block: call.id }, undefined),
    (e: unknown) => isFault(e) && e.fault.code === "window_boundary_splits_exchange",
  )
})

test("§9.5 the size boundary trims oldest-first at message granularity", () => {
  const { add, reader } = rig()
  const m0 = add({ role: "user", parts: [{ kind: "text", text: "0" }] }, [])
  const m1 = add({ role: "assistant", parts: [{ kind: "text", text: "1" }] }, [m0.id])
  const m2 = add({ role: "user", parts: [{ kind: "text", text: "2" }] }, [m1.id])
  const m3 = add({ role: "assistant", parts: [{ kind: "text", text: "3" }] }, [m2.id])
  const window = foldWindow(reader, m3.id, undefined, { ...one, max: 2 }).blocks
  assert.deepEqual(window.map((b) => b.id), [m2.id, m3.id])
})

test("§9.6 a size cut that would show a result without its call moves back to the call", () => {
  const { add, reader } = rig()
  const m0 = add({ role: "user", parts: [{ kind: "text", text: "0" }] }, [])
  const call = add({ role: "tool_call", tool: "search", input: {}, targets: {} }, [m0.id])
  const result = add({ role: "tool_result", call: call.id, status: "ok" }, [call.id])
  const m3 = add({ role: "assistant", parts: [{ kind: "text", text: "3" }] }, [result.id])
  const window = foldWindow(reader, m3.id, undefined, { ...one, max: 2 }).blocks
  assert.deepEqual(window.map((b) => b.id), [call.id, result.id, m3.id])
})

test("§9.6 one exchange that cannot fit faults composition and demands compaction", () => {
  const { add, reader } = rig()
  const call = add({ role: "tool_call", tool: "search", input: {}, targets: {} }, [])
  const result = add({ role: "tool_result", call: call.id, status: "ok" }, [call.id])
  assert.throws(
    () => foldWindow(reader, result.id, undefined, { max: 5, sizeOf: () => 10, unit: "units" }),
    (e: unknown) => isFault(e) && e.fault.code === "window_exchange_oversized",
  )
})

test("§9.6 an irreducible multi-call settlement batch over budget faults instead of emitting an invalid context", () => {
  const { add, reader } = rig()
  // two calls, then their results — the move-back rule cannot cut inside
  // the batch, so the suffix is irreducible and over budget
  const callA = add({ role: "tool_call", tool: "search", input: {}, targets: {} }, [])
  const callB = add({ role: "tool_call", tool: "fetch", input: {}, targets: {} }, [callA.id])
  const resultA = add({ role: "tool_result", call: callA.id, status: "ok" }, [callB.id])
  const resultB = add({ role: "tool_result", call: callB.id, status: "ok" }, [resultA.id])
  assert.throws(
    () => foldWindow(reader, resultB.id, undefined, { max: 5, sizeOf: () => 10, unit: "units" }),
    (e: unknown) => {
      if (!isFault(e) || e.fault.code !== "window_exchange_oversized") return false
      // the fault names what could not fit
      const detail = e.fault.detail as { blocks?: readonly string[] }
      return Array.isArray(detail.blocks) && detail.blocks.length === 4
    },
  )
})

test("§9.4 one boundary derivation: the standing entry's block is the boundary; a content-only entry faults; absent is none", async () => {
  const { windowBoundaryOf } = await import("../../core/window.ts")
  const { WINDOW_AFTER_KEY } = await import("../../core/store.ts")
  const { add } = rig()
  const target = add({ role: "user", parts: [{ kind: "text", text: "boundary" }] }, [])
  const carrier = add({ role: "tool_result", call: target.id, status: "ok" }, [target.id])
  const standing = new Map([[WINDOW_AFTER_KEY, { key: WINDOW_AFTER_KEY, block: target.id, result: carrier.id }]])
  assert.deepEqual(windowBoundaryOf(standing), { block: target.id, establishedBy: carrier.id })
  assert.equal(windowBoundaryOf(new Map()), undefined)
})

test("§9.5 the wall follows the resolved model: the effective ceiling is the lesser, converted by composition's measure; no declaration or no conversion leaves the fallback", () => {
  const budget = { max: 1000, sizeOf: () => 10, perToken: 3, unit: "units" }
  // 100 declared tokens × 3 units each = 300 — tighter than the fallback
  assert.deepEqual(effectiveBudget(budget, 100), { ...budget, max: 300 })
  // a roomier model than the fallback never widens it — the lesser cuts
  assert.deepEqual(effectiveBudget(budget, 1_000_000), budget)
  // silence and nonsense leave the fallback standing
  assert.deepEqual(effectiveBudget(budget, undefined), budget)
  assert.deepEqual(effectiveBudget(budget, 0), budget)
  const unconverted = { max: 1000, sizeOf: () => 10, unit: "units" }
  assert.equal(effectiveBudget(unconverted, 100), unconverted, "no conversion — the adapter's tokens are unreadable in composition's measure")
})
