import assert from "node:assert/strict"
import test from "node:test"
import { ModelFactory } from "../adapters/model-factory.ts"
import { volatileMemory } from "../adapters/volatile-storage.ts"
import { effort } from "../composition/governor.ts"
import { ModelCatalog } from "../adapters/model-catalog.ts"
import { contextDescriptorData } from "../processor/context-descriptor.ts"
import { appendValue } from "../processor/invocation.ts"
import { Processor } from "../processor/processor.ts"
import { parseJson } from "../utils/parse-json.cjs"

test("governor recovery crosses Model and its queue as reasoning effort; adapters choose supported effort", async () => {
  const catalog = ModelCatalog.fromText(`
providers:
  router: {protocol: openrouter, auth_env: FIXTURE_KEY}
models:
  mandatory: {provider: router, wire: required, max_output: 4096, reasoning_floor: low}
  optional: {provider: router, wire: optional, max_output: 4096, reasoning_floor: none}
  unknown: {provider: router, wire: unknown, max_output: 4096}
`)
  const bodies: Record<string, unknown>[] = []
  const fetch: typeof globalThis.fetch = async (_url, init) => {
    const request = parseJson(init!.body as string) as Record<string, unknown>
    bodies.push(request)
    if (request.model === "required") assert.notDeepEqual(request.reasoning, { effort: "none" })
    return new Response(JSON.stringify({ id: "response", status: "completed", output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "done" }] }] }), { headers: { "content-type": "application/json" } })
  }
  const factory = new ModelFactory({ catalog, environment: { FIXTURE_KEY: "fixture" }, maxConcurrency: 1, maxAttempts: 1, timeoutMs: 1000, maxRequestBytes: 100_000, fetch })
  const memory = volatileMemory()
  const processor = new Processor(memory, { resultBytes: 4096 })
  const system = memory.append(new TextEncoder().encode("Answer."), [])
  const root = memory.append(contextDescriptorData({ name: "root", description: "root", parameters: { type: "object" } }, 0), [system])
  const origin = processor.origin(root, appendValue(memory, {}))
  const rejected = processor.step(processor.state(origin), { items: [], finishReason: "limit" })
  assert.equal(effort(memory, rejected).reasoningEffort, "none")
  const model = factory.create("mandatory", { reasoningEffort: "high" })
  await model.generate(processor.compile(origin), undefined, effort(memory, origin))
  await model.generate(processor.compile(rejected), undefined, effort(memory, rejected))
  await factory.create("optional").generate(processor.compile(rejected), undefined, { reasoningEffort: "none" })
  await factory.create("unknown", { reasoningEffort: "high" }).generate(processor.compile(rejected), undefined, { reasoningEffort: "none" })
  assert.deepEqual(bodies.map(body => body.reasoning), [{ effort: "high" }, { effort: "low" }, { effort: "none" }, undefined])
  assert.ok(bodies.every(body => body.max_output_tokens === 4096), "recovery keeps the visible output budget")
})
