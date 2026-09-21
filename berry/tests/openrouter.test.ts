import assert from "node:assert/strict"
import test from "node:test"
import { readFileSync, readdirSync } from "node:fs"
import { OpenRouterModel } from "../adapters/models/openrouter/openrouter-model.ts"
import { ResponsesModel } from "../adapters/models/responses/responses-model.ts"
import type { Context } from "../model.ts"

const context: Context = { request: "routing", system: "Use the offered tool.", addresses: [], messages: [
  { role: "user", content: [{ kind: "text", text: "Report 42." }] },
], tools: [{ name: "report", description: "Report an answer.", parameters: { type: "object", properties: { answer: { type: "integer" } }, required: ["answer"] } }] }
const options = { key: "fixture", model: "fixture/model", maxOutput: 100, maxRequestBytes: 100_000, maxAttempts: 2, timeoutMs: 1000 }
const completion = { id: "done", status: "completed", output: [{ type: "function_call", call_id: "native", name: "report", arguments: '{"answer":42}' }] }

test("OpenRouter preserves the model and tool contract while allowing its router to select a fallback host", async () => {
  for (const upstream of [undefined, ["preferred", "secondary"]]) {
    const model = new OpenRouterModel({ ...options, ...(upstream === undefined ? {} : { upstream }), fetch: async (url, init) => {
      assert.equal(String(url), "https://openrouter.ai/api/v1/responses")
      const request = JSON.parse(String(init?.body))
      assert.deepEqual(request.provider, { ...(upstream === undefined ? {} : { order: upstream }), allow_fallbacks: true, require_parameters: true })
      assert.equal(request.model, options.model)
      assert.equal(request.models, undefined)
      assert.equal(request.tool_choice, undefined)
      assert.equal(request.tools[0].name, "report")
      return Response.json(completion)
    } })
    assert.deepEqual((await model.generate(context)).items, [{ kind: "call", tool: "report", arguments: { answer: 42 } }])
  }
})

test("an OpenRouter error in HTTP 200 is retried without exposing a partial generation", async () => {
  let requests = 0
  const model = new OpenRouterModel({ ...options, fetch: async () => {
    requests++
    return Response.json(requests === 1 ? { error: { code: 503, message: "Upstream unavailable" } } : completion)
  } })
  const result = await model.generate(context)
  assert.equal(requests, 2)
  assert.equal(result.items.length, 1)
  assert.equal(result.finishReason, "tool")
})

test("the shared Responses transport has no OpenRouter routing or vendor imports", async () => {
  for (const file of readdirSync(new URL("../adapters/models/responses/", import.meta.url))) {
    const source = readFileSync(new URL(`../adapters/models/responses/${file}`, import.meta.url), "utf8")
    assert.doesNotMatch(source, /["']openrouter["']|allow_fallbacks|require_parameters|from ["'].*(?:openrouter|minimax|xiaomi)\//)
  }
  const model = new ResponsesModel({ ...options, provider: "openai", fetch: async (url, init) => {
    assert.equal(String(url), "https://api.openai.com/v1/responses")
    const request = JSON.parse(String(init?.body))
    for (const field of ["provider", "plugins", "modalities"]) assert.equal(request[field], undefined)
    return Response.json(completion)
  } })
  assert.equal((await model.generate(context)).finishReason, "tool")
})
