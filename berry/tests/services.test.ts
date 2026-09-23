import assert from "node:assert/strict"
import test from "node:test"
import { Services } from "../composition/services.ts"
import { DuckDuckGoSearch } from "../adapters/web/duckduckgo-search.ts"
import { ModelCatalog } from "../adapters/models/model-catalog.ts"
import type { Context } from "../model.ts"

const gateway = "https://cloud.example/api/inference"

test("account profile reads use the paired Cloud authority and reject malformed or oversized responses", async () => {
  const account = { id: "owner", name: "Alex", email: "alex@example.test" }
  let value: unknown = account
  const services = new Services({ default: { mode: "cloud", gateway, token: "account-token" } }, catalog(), async (url, init) => {
    assert.equal(String(url), "https://cloud.example/api/services/profile")
    assert.equal(init?.redirect, "error")
    assert.equal(init?.body, "{}")
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer account-token")
    return Response.json(value)
  })
  assert.deepEqual(await services.profile!.read(new AbortController().signal), account)
  value = { ...account, token: "must-not-enter-the-graph" }
  await assert.rejects(services.profile!.read(new AbortController().signal), /account profile/)
  value = "x".repeat(9000)
  await assert.rejects(services.profile!.read(new AbortController().signal))
  assert.equal(new Services({ default: { mode: "byok", environment: {} } }, catalog("https://provider.example", "OWN_KEY")).profile, undefined)
})
const catalog = (base = gateway, key = "BERRY_CLOUD_TOKEN", protocol = "openrouter") => ModelCatalog.fromText(JSON.stringify({
  providers: { p: { protocol, auth_env: key, base_url: base } },
  models: { m: { provider: "p", wire: "fixture", max_output: 128 } },
}))

test("Cloud authority fences every model and search; provider failure cannot fall back to BYOK", async () => {
  const requests: string[] = []
  const services = new Services({ default: { mode: "cloud", gateway, token: "account-token" } }, catalog(), async (url, init) => {
    requests.push(String(url))
    assert.equal(init?.redirect, "error")
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer account-token")
    return new Response("unavailable", { status: 503 })
  })
  await assert.rejects(services.search!.search({ query: "query", limit: 10 }, "operation"), /cloud_search_http_503/)
  assert.deepEqual(requests, [`${gateway}/search`])
  for (const wrong of [catalog("https://provider.example"), catalog(gateway, "PROVIDER_KEY"), catalog(gateway, "BERRY_CLOUD_TOKEN", "openai")]) {
    assert.throws(() => new Services({ default: { mode: "cloud", gateway, token: "account-token" } }, wrong), /outside_service_authority/)
  }
  assert.throws(() => new Services({ default: { mode: "cloud", gateway: "https://cloud.example/api/inference?redirect=elsewhere", token: "account-token" } }, catalog()), /invalid_cloud/)
  assert.throws(() => new Services({ default: { mode: "cloud", gateway, token: "account-token" }, embeddings: { mode: "byok", environment: {} } }, catalog()), /BYOK model is required/)
  // Embeddings are named, never implied by the Cloud road: an unoffered door is not asked, and a named one is the Cloud's.
  assert.equal(new Services({ default: { mode: "cloud", gateway, token: "account-token" } }, catalog()).embeddings, undefined)
  assert.equal(new Services({ default: { mode: "cloud", gateway, token: "account-token" }, embeddings: { mode: "cloud", gateway, token: "account-token" } }, catalog()).embeddings?.id, `remote:${gateway}/embeddings`)
  // A BYOK search without a key is not a fault: the machine searches through the engine that needs none.
  assert.ok(new Services({ default: { mode: "cloud", gateway, token: "account-token" }, search: { mode: "byok", environment: {} } }, catalog()).search instanceof DuckDuckGoSearch)
})

test("BYOK search uses only the operator's provider key and never the Berry account endpoint", async () => {
  let target
  const services = new Services({ default: { mode: "byok", environment: { SERPER_API_KEY: "own-key" } } }, catalog("https://provider.example", "OWN_KEY"), async (url, init) => {
    target = String(url)
    assert.equal(new Headers(init?.headers).get("x-api-key"), "own-key")
    assert.equal(new Headers(init?.headers).get("authorization"), null)
    return Response.json({ organic: [{ title: "Result", link: "https://source.example" }] })
  })
  assert.equal((await services.search!.search({ query: "query", limit: 10 }, "operation")).results.length, 1)
  assert.equal(target, "https://google.serper.dev/search")
  assert.throws(() => new Services({ default: { mode: "byok", environment: { BERRY_CLOUD_TOKEN: "account-token" } } }, catalog()), /require_cloud_service_authority/)
})

test("service overrides mix Cloud, self-host without a key, and provider BYOK without changing other bindings", async () => {
  const local = "http://127.0.0.1:12345/v1"
  const calls: string[] = []
  let active = 0
  let peak = 0
  const configured = ModelCatalog.fromText(JSON.stringify({
    providers: { cloud: { protocol: "openrouter", auth_env: "BERRY_CLOUD_TOKEN", base_url: gateway }, local: { protocol: "openai", auth_env: "LOCAL_KEY", base_url: local } },
    models: { remote: { provider: "cloud", wire: "remote", max_output: 128 }, local: { provider: "local", wire: "local", max_output: 128 } },
  }))
  const services = new Services({ default: { mode: "cloud", gateway, token: "account" },
    models: { local: { mode: "self-host", endpoint: local } },
    search: { mode: "byok", environment: { SERPER_API_KEY: "own-search-key" } },
    embeddings: { mode: "self-host", endpoint: "http://127.0.0.1:8600/embed" },
  }, configured, async (url, options) => {
    const endpoint = String(url)
    calls.push(endpoint)
    if (endpoint.includes("serper")) return Response.json({ organic: [] })
    if (endpoint.endsWith("/info")) return Response.json({ max_client_batch_size: 8 })
    if (endpoint.endsWith("/embed")) return Response.json([[1, 0]])
    assert.equal(new Headers(options?.headers).get("authorization"), endpoint.startsWith(local) ? null : "Bearer account")
    peak = Math.max(peak, ++active)
    await new Promise(resolve => setTimeout(resolve, 10))
    active--
    return Response.json({ id: "response", status: "completed", output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "done" }] }] })
  })
  const models = services.models({ maxConcurrency: 1, maxAttempts: 1, maxRequestBytes: 100_000, timeoutMs: 1000 })
  const context: Context = { request: "fixture", system: "Reply.", tools: [], messages: [], addresses: [] }
  await Promise.all([models.create("local").generate(context), models.create("remote").generate(context)])
  assert.equal(peak, 1, "different service bindings share one factory admission limit")
  await services.search!.search({ query: "query", limit: 10 }, "operation")
  assert.deepEqual(Array.from((await services.embeddings!.embed(["text"]))[0]!), [1, 0])
  assert.deepEqual(calls, [`${local}/responses`, `${gateway}/responses`, "https://google.serper.dev/search", "http://127.0.0.1:8600/info", "http://127.0.0.1:8600/embed"])
})
