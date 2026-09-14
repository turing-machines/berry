import assert from "node:assert/strict"
import test from "node:test"
import { GeminiToolSchema } from "../adapters/models/gemini/tool-schema.ts"
import { SEND_DEFINITION } from "../world/message-tool.ts"
import type { Json } from "../utils/json.ts"

test("Gemini declarations preserve arbitrary machine values through a typed native encoding", () => {
  const codec = new GeminiToolSchema(SEND_DEFINITION.parameters, true)
  assert.equal(codec.schema.properties?.to?.type, "STRING")
  assert.equal(codec.schema.properties?.value?.type, "STRING")
  for (const value of [null, false, 0, "task", '"quoted"', "sha256:123456789abc", [1, null], { task: "research", count: 2 }]) {
    const args = { to: "caller", value }
    const native = codec.encode(args)
    assert.deepEqual(codec.decode(native), args)
    assert.deepEqual(args.value, value, "projection does not mutate machine data")
  }
  assert.throws(() => codec.decode({ to: "caller", value: { task: "unencoded" } }), /JSON text/)
  assert.deepEqual(codec.decode({ to: "caller", value: "Find news. Return a brief report." }), { to: "caller", value: "Find news. Return a brief report." })
  for (const value of ["Find news, then send a report.", "1. First story\n2. More news, with links: https://example.com/a,b", "{unfinished", "[a, b]"]) {
    assert.deepEqual(codec.decode({ to: "caller", value }), { to: "caller", value }, "prose must not be repaired into an array or object")
  }
})

test("Gemini nested values and unconstrained root arguments round-trip without schema keywords leaking", () => {
  const codec = new GeminiToolSchema({ type: "object", additionalProperties: false, properties: {
    mode: { const: "read" }, entries: { type: "array", items: { type: "object", additionalProperties: false,
      properties: { value: {}, options: { type: "object", additionalProperties: { type: "number" } } } } },
  } }, true)
  const args: Json = { mode: "read", entries: [{ value: null, options: { retries: 2 } }] }
  assert.deepEqual(codec.decode(codec.encode(args)), args)
  assert.deepEqual(codec.schema.properties?.mode?.enum, ["read"])
  assert.doesNotMatch(JSON.stringify(codec.schema.properties?.mode), /const|additionalProperties/)
  const root = new GeminiToolSchema({}, true)
  assert.equal(root.schema.type, "OBJECT")
  assert.deepEqual(root.decode(root.encode({ nested: [false, null, 1] })), { nested: [false, null, 1] })
})
