import assert from "node:assert/strict"
import test from "node:test"
import { ModelCatalog } from "../adapters/models/model-catalog.ts"
import { ModelFactory } from "../adapters/models/model-factory.ts"
import { MiMoResponsesDialect } from "../adapters/models/xiaomi/mimo-responses.ts"
import type { Context, ToolDefinition } from "../model.ts"

const store: ToolDefinition = { name: "store", description: "any value", parameters: { type: "object", additionalProperties: false, required: ["value"], properties: { value: {} } } }
const write: ToolDefinition = { name: "write_file", description: "typed", parameters: { type: "object", additionalProperties: false, required: ["path"], properties: { path: { type: "string" }, text: { type: "string" } } } }

test("MiMo declares an unconstrained value as JSON text and reads it back whole; typed parameters stand", () => {
  const dialect = new MiMoResponsesDialect().bind([store, write])
  assert.equal((dialect.parameters(store).properties as Record<string, Record<string, unknown>>).value?.type, "string", "the host cuts a value of several declared types at its first byte")
  assert.deepEqual(dialect.parameters(write), write.parameters)
  const value = { nonce: "B56F43B1", list: [1, 2] }
  assert.deepEqual(dialect.decode("store", { value: JSON.stringify(value) }), { value })
  assert.deepEqual(dialect.encode("store", { value }), { value: JSON.stringify(value) })
  assert.deepEqual(dialect.decode("write_file", { path: "a.txt", text: "x" }), { path: "a.txt", text: "x" })
})

test("the factory selects the MiMo dialect for a xiaomi wire on the router", async () => {
  const catalog = ModelCatalog.fromText(`providers:
  router: {protocol: openrouter, auth_env: K}
models:
  mimo: {provider: router, wire: xiaomi/mimo-v2.5, max_output: 128}
  plain: {provider: router, wire: other/model, max_output: 128}
`)
  const context: Context = { request: "fixture", system: "fixture", messages: [{ role: "user", content: [{ kind: "text", text: "store it" }] }], tools: [store], addresses: [] }
  const bodies: Record<string, unknown>[] = []
  const factory = new ModelFactory({ catalog, authority: () => ({ environment: { K: "fixture" } }), maxAttempts: 1, timeoutMs: 1000, maxRequestBytes: 100_000,
    fetch: async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
      const response = { id: "fixture", status: "completed", output: [{ type: "function_call", call_id: "c1", name: "store", arguments: JSON.stringify({ value: JSON.stringify({ nonce: "B56F43B1" }) }) }] }
      return new Response(JSON.stringify(response), { headers: { "content-type": "application/json" } })
    } })
  assert.deepEqual((await factory.create("mimo").generate(context)).items, [{ kind: "call", tool: "store", arguments: { value: { nonce: "B56F43B1" } } }])
  const offered = (bodies[0]!["tools"] as { parameters: { properties: Record<string, { type: unknown }> } }[])[0]!.parameters.properties.value!.type
  assert.equal(offered, "string", "the wire sees a string where the machine's schema is open")
  assert.deepEqual((await factory.create("plain").generate(context)).items, [{ kind: "call", tool: "store", arguments: { value: JSON.stringify({ nonce: "B56F43B1" }) } }], "other wires keep their values as written")
})
