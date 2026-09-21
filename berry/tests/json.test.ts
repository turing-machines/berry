import assert from "node:assert/strict"
import test from "node:test"
import { ResponsesModel } from "../adapters/models/responses/responses-model.ts"
import { OpenRouterModel } from "../adapters/models/openrouter/openrouter-model.ts"
import { VolatileHead } from "../adapters/storage/volatile-head.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { compileSeed } from "../composition/seed.ts"
import { parseJson } from "../utils/parse-json.cjs"
import { Machine } from "../machine.ts"
import { appendValue } from "../processor/invocation.ts"
import { decodeJson, encodeJson } from "../utils/json.ts"

test("shared JSON parsing repairs boundary syntax and preserves already valid values", () => {
  for (const text of ['{"value": hello}', "{value: 'hello',}", '```json\n{"value": hello}\n```', '{"value":/* comment */"hello"}']) {
    assert.deepEqual(parseJson(text), { value: "hello" })
  }
  assert.deepEqual(parseJson('{"results":[1 4 9],"total":14'), { results: [1, 4, 9], total: 14 })
  for (const value of [null, false, 0, -0, "14", "{value: hello}", [1, "4", 9], { value: `sha256:${"a".repeat(64)}`, text: "```json\n{broken}\n```" }]) {
    const text = JSON.stringify(value)
    assert.deepEqual(parseJson(text), JSON.parse(text))
  }
  assert.throws(() => parseJson(""))
  assert.throws(() => parseJson('{"value":"unterminated\\uZZZZ"}'))
  assert.throws(() => parseJson("First story, then another.", { repair: false }))
  assert.throws(() => parseJson("{value: 'hello'}", { repair: false }))
  assert.deepEqual(parseJson('{"value":null}', { repair: false }), { value: null })
})

test("repair never admits noncanonical standing JSON or changes immutable Block bytes", () => {
  const memory = volatileMemory()
  const encoder = new TextEncoder()
  for (const text of ['{"value": hello}', '{"value":"hello"', '{ "value": "hello" }', '{"value":1,"value":2}']) {
    const bytes = encoder.encode(text)
    const address = memory.append(bytes, [])
    assert.throws(() => decodeJson(memory.get(address)!.data()), /JSON is not canonical/)
    assert.deepEqual(memory.get(address)!.data(), bytes)
  }
  const value = decodeJson(encodeJson({ value: ["hello"] }))
  assert.deepEqual(value, { value: ["hello"] })
  assert.ok(Object.isFrozen(value))
})

test("both provider adapters execute the captured GLM store call after repairing its arguments", async () => {
  for (const provider of ["openai", "openrouter"] as const) {
    const memory = volatileMemory()
    let responses = 0
    const model = new (provider === "openrouter" ? OpenRouterModel : ResponsesModel)({ provider, maxRequestBytes: 8 * 1024 * 1024, key: "fixture", model: "fixture", maxOutput: 128, maxAttempts: 1, timeoutMs: 1_000,
      fetch: async () => {
        const first = responses++ === 0
        return new Response(JSON.stringify({ id: "repaired", status: "completed", output: first
          ? [{ type: "function_call", call_id: "store-hello", name: "store", arguments: '{"value": hello}' }]
          : [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "Stored successfully." }] }],
        }), { headers: { "content-type": "application/json" } })
      },
    })
    const bundle = compileSeed(new Map([["main", { name: "main", description: "store test", parameters: { type: "object" }, tools: [], body: "Store hello." }]]), "main")
    const machine = new Machine({ memory, heads: new VolatileHead(), resultBytes: 10_000, model: () => model })
    await machine.start(bundle, appendValue(memory, {}))
    await machine.run(4)
    assert.equal(machine.status, "terminal")
    assert.equal(responses, 2, "repair must not require another model generation")
    const results = machine.trace().events.flatMap(({ event }) => event.kind === "result" ? [event.value] : [])
    assert.deepEqual(results.map(String), [appendValue(memory, "hello").toString()])
  }
})

test("canonical JSON refuses unpaired surrogates and keeps well-formed pairs byte for byte", () => {
  for (const broken of ["\ud83d", "tail\udc00", "a\ud83dz"]) assert.throws(() => encodeJson({ text: broken }), /unpaired surrogate/)
  const paired = { text: "pair 😀 " + "x".repeat(70_000) }
  assert.deepEqual(decodeJson(encodeJson(paired)), paired)
})

test("byte equality answers only complete equality", async () => {
  const { equalBytes } = await import("../utils/bytes.ts")
  const bytes = encodeJson({ text: "y".repeat(100_000) })
  assert.equal(equalBytes(bytes, Uint8Array.from(bytes)), true)
  assert.equal(equalBytes(bytes, bytes.subarray(0, bytes.length - 1)), false)
  const changed = Uint8Array.from(bytes); changed[changed.length - 2] = changed[changed.length - 2]! ^ 1
  assert.equal(equalBytes(bytes, changed), false)
  assert.equal(equalBytes(new Uint8Array(), new Uint8Array()), true)
})
