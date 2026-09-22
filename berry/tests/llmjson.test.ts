import assert from "node:assert/strict"
import test from "node:test"
import { apply, fold, prepare, type Json, type Request, type Validate } from "../llmjson/index.ts"
import { schemaDefinition, validateSchema } from "../utils/schema.ts"

// This is the host adapter, not a dependency of the library. Another host can
// supply its own JSON Schema implementation and model without Berry imports.
const validate: Validate = (value, schema) => { schemaDefinition(schema); validateSchema(value, schema) }
const schema: Json = {
  type: "object", additionalProperties: false, required: ["name", "tags", "stock"],
  properties: {
    name: { type: "string" },
    tags: { type: "array", items: { type: "string" }, uniqueItems: true, maxItems: 3 },
    stock: { type: "object", additionalProperties: { type: "integer", minimum: 0 } },
  },
}
const request = (state: Json = { name: "Store", tags: ["local"], stock: { tea: 2, coffee: 3 } }): Request => ({
  schema, state, observation: "Rename to Corner Store. Add fresh. Sold the coffee; tea inventory is four.",
  instructions: "Maintain an inventory. Keep all quantities nonnegative.",
})
const revise = (state: Json, operations: unknown, stateSchema: Json = {}) => apply(prepare({ ...request(state), schema: stateSchema }, validate), { operations, reason: "Apply the observation." }, validate)

test("llmjson folds an observation through one structured generation and an atomic revision", async () => {
  const original = request()
  const controller = new AbortController()
  let calls = 0
  const result = await fold(original, { validate, generate: async (prepared, signal) => {
    calls++
    assert.equal(signal, controller.signal)
    assert.deepEqual(prepared.input, { schema, state: original.state, observation: original.observation })
    assert.match(prepared.instructions, /Maintain an inventory/)
    assert.match(prepared.instructions, /Operations run in order/)
    assert.ok(Object.isFrozen(prepared.input.state))
    const answer = { operations: [
      { op: "set", path: ["name"], value: "Corner Store" },
      { op: "splice", path: ["tags"], index: 1, deleteCount: 0, items: ["fresh"] },
      { op: "remove", path: ["stock", "coffee"] },
      { op: "set", path: ["stock", "tea"], value: 4 },
    ], reason: "Updated the name, tags and stock from the inventory report." }
    validate(answer, prepared.returns)
    return answer
  } }, controller.signal)
  assert.equal(calls, 1)
  assert.equal(result.changed, true)
  assert.deepEqual(result.state, { name: "Corner Store", tags: ["local", "fresh"], stock: { tea: 4 } })
  assert.deepEqual(original.state, { name: "Store", tags: ["local"], stock: { tea: 2, coffee: 3 } })
  assert.ok(Object.isFrozen(result.state))
  assert.ok(Object.isFrozen(result.operations[0]))
})

test("llmjson distinguishes explicit no-change and equal contents from invalid output", () => {
  const prepared = prepare(request(), validate)
  assert.equal(apply(prepared, { operations: [], reason: "The observation repeats the current inventory." }, validate).changed, false)
  assert.equal(apply(prepared, { operations: [{ op: "set", path: ["stock"], value: { coffee: 3, tea: 2 } }], reason: "Same values." }, validate).changed, false)
  for (const output of [undefined, null, "{broken", "{\"operations\":[]}", {}, [], { operations: [] }, { operations: [], reason: "" }, { operations: null, reason: "No changes." }, { operations: [], reason: "No changes.", changed: false }]) {
    assert.throws(() => apply(prepared, output, validate))
  }
})

test("llmjson rejects the whole revision when a later operation or final schema fails", () => {
  const prepared = prepare(request(), validate)
  const first = { op: "set", path: ["name"], value: "Changed" }
  for (const second of [
    { op: "remove", path: ["stock", "missing"] },
    { op: "set", path: ["stock", "tea"], value: -1 },
    { op: "set", path: ["unknown"], value: true },
    { op: "set", path: ["tags"], value: ["local", "local"] },
    { op: "set", path: ["tags"], value: ["a", "b", "c", "d"] },
    { op: "append", path: ["tags"], value: "fresh" },
    { op: "set", path: ["name"] },
    { op: "remove", path: ["name"], ignored: true },
  ]) assert.throws(() => apply(prepared, { operations: [first, second], reason: "Update inventory." }, validate))
  assert.deepEqual(prepared.input.state, request().state)
})

test("llmjson addresses nested JSON, applies operations in order and validates the final state", () => {
  assert.deepEqual(revise({}, [
    { op: "set", path: ["items"], value: [{ id: "a" }, { id: "b" }] },
    { op: "set", path: ["items", 0, "id"], value: "first" },
    { op: "splice", path: ["items"], index: 1, deleteCount: 1, items: [{ id: "second" }, { id: "third" }] },
    { op: "remove", path: ["items", 1, "id"] },
  ]).state, { items: [{ id: "first" }, {}, { id: "third" }] })
  // Temporary violations inside a proposal do not expose partial states.
  assert.equal(revise(1, [{ op: "set", path: [], value: "temporary" }, { op: "set", path: [], value: 2 }], { type: "integer" }).state, 2)
  assert.deepEqual(revise([1, 2], [{ op: "set", path: [0], value: 3 }, { op: "splice", path: [], index: 2, deleteCount: 0, items: [4] }]).state, [3, 2, 4])
  assert.deepEqual(revise({ value: null }, [{ op: "set", path: ["value"], value: null }]).state, { value: null })
  assert.deepEqual(revise({ value: null }, [{ op: "remove", path: ["value"] }]).state, {})
})

test("llmjson never coerces paths, creates implicit parents or clamps array edits", () => {
  for (const operation of [
    { op: "set", path: ["missing", "name"], value: "New" },
    { op: "set", path: ["tags", "0"], value: "New" },
    { op: "set", path: ["tags", 1], value: "New" },
    { op: "set", path: ["tags", -1], value: "New" },
    { op: "set", path: ["tags", 0.5], value: "New" },
    { op: "set", path: ["name", "nested"], value: true },
    { op: "set", path: ["stock", 0], value: 1 },
    { op: "remove", path: [] },
    { op: "remove", path: ["tags", 0] },
    { op: "splice", path: ["stock"], index: 0, deleteCount: 0, items: [] },
    { op: "splice", path: ["tags"], index: 2, deleteCount: 0, items: [] },
    { op: "splice", path: ["tags"], index: 0, deleteCount: 2, items: [] },
    { op: "splice", path: ["tags"], index: 0, deleteCount: -1, items: [] },
    { op: "splice", path: ["tags"], index: 0.5, deleteCount: 0, items: [] },
  ]) assert.throws(() => revise(request().state, [operation]))
})

test("llmjson treats prototype-like names as own data and never follows inherited members", () => {
  const result = revise({}, [
    { op: "set", path: ["__proto__"], value: { count: 1 } },
    { op: "set", path: ["__proto__", "count"], value: 2 },
    { op: "set", path: ["constructor"], value: "stored" },
    { op: "set", path: ["a/b~c"], value: true },
  ])
  assert.deepEqual(result.state, { ["__proto__"]: { count: 2 }, constructor: "stored", "a/b~c": true })
  assert.equal(Object.getPrototypeOf(result.state), Object.prototype)
  assert.equal(Object.hasOwn(Object.prototype, "count"), false)
  for (const key of ["__proto__", "constructor", "toString"]) {
    assert.throws(() => revise({}, [{ op: "set", path: [key, "polluted"], value: true }]))
    assert.throws(() => revise({}, [{ op: "remove", path: [key] }]))
  }
})

test("llmjson captures caller values before awaiting the model and detaches its output", async () => {
  const state = { count: 1 }
  const observation = { count: 2 }
  const contract = { type: "object", properties: { count: { type: "number" } } }
  const output = { operations: [{ op: "set", path: ["count"], value: 2 }], reason: "New count." }
  const result = await fold({ state, schema: contract, observation, instructions: "Update count." }, { validate, generate: async prepared => {
    state.count = 50
    observation.count = 60
    contract.properties.count.type = "string"
    await Promise.resolve()
    assert.deepEqual(prepared.input.state, { count: 1 })
    assert.deepEqual(prepared.input.observation, { count: 2 })
    return output
  } })
  output.operations[0]!.value = 90
  assert.deepEqual(result.state, { count: 2 })
  assert.deepEqual(result.operations, [{ op: "set", path: ["count"], value: 2 }])
})

test("llmjson rejects non-JSON values instead of losing data during serialization", () => {
  const cycle: Record<string, unknown> = {}; cycle.self = cycle
  let accessed = false
  const accessor = { get name() { accessed = true; return "hidden" } }
  const sparse = Array(2)
  for (const state of [undefined, NaN, Infinity, 1n, new Date(), new Map(), cycle, accessor, sparse, { missing: undefined }, { [Symbol("hidden")]: true }]) {
    assert.throws(() => prepare({ ...request(), schema: {}, state: state as Json }, validate))
  }
  assert.equal(accessed, false)
  const shared = { name: "same" }
  assert.deepEqual(prepare({ ...request(), schema: {}, state: [shared, shared] }, validate).input.state, [shared, shared])
})

test("llmjson fails invalid inputs before generation and propagates provider failures without retry", async () => {
  let calls = 0
  const failure = new Error("Provider unavailable")
  const dependencies = { validate, generate: async () => { calls++; throw failure } }
  await assert.rejects(fold({ ...request(), state: {} }, dependencies), /missing required/)
  await assert.rejects(fold({ ...request(), schema: { unsupported: true } }, dependencies), /unsupported schema/)
  assert.equal(calls, 0)
  await assert.rejects(fold(request(), dependencies), error => error === failure)
  assert.equal(calls, 1)
})

test("llmjson refuses boolean and asynchronous validators instead of treating them as admission", () => {
  for (const invalid of [() => false, () => true, () => Promise.resolve(undefined)]) {
    assert.throws(() => prepare(request(), invalid as unknown as Validate), /validation must synchronously/)
  }
})

test("llmjson cancellation prevents generation or admission of a late result", async () => {
  const controller = new AbortController()
  const reason = new Error("Cancelled")
  controller.abort(reason)
  await assert.rejects(fold(request(), { validate, generate: async () => { assert.fail("must not generate") } }, controller.signal), error => error === reason)
  const active = new AbortController()
  await assert.rejects(fold(request(), { validate, generate: async () => {
    active.abort(reason)
    return { operations: [], reason: "No changes." }
  } }, active.signal), error => error === reason)
})
