import assert from "node:assert/strict"
import test from "node:test"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BerryServer, Composition, ModelCatalog } from "../public.ts"
import { LogConfig, Logger } from "../utils/log.ts"
import type { AccessPolicy } from "../server/access.ts"

// A key's value crosses the keys' door inward only (Stan staging trace 2026-09-23: the chat told the person to paste
// an API key into the chat or `store` it, where the append-only record would have kept it for good).
const CANARY = "canary-3f9c2b7e1d5a8c4f6b0e9d2a"

const catalog = ModelCatalog.fromText(`providers:
  test: { protocol: openai, auth_env: UNUSED }
models:
  test: { provider: test, wire: test, max_output: 128 }
`)

const fixture = async (t: { after(fn: () => Promise<void>): void }, access?: AccessPolicy) => {
  const root = mkdtempSync(join(tmpdir(), "berry-secrets-routes-"))
  mkdirSync(join(root, "workspace"))
  const runtime = new Composition({ environment: { BERRY_DIR: join(root, "state"), BERRY_WORKSPACE: join(root, "workspace"), BERRY_MODEL: "test", BERRY_COMPUTER_UNSAFE: "1", LOG: "off" }, catalog,
    models: { create: () => ({ generate: async () => { throw new Error("no generation in this test") } }) } })
  await runtime.ready
  const lines: string[] = []
  const logger = new Logger("server", new LogConfig("trace"), { write: line => { lines.push(line) } })
  const server = new BerryServer({ runtime, logger, ...(access === undefined ? {} : { access }) })
  t.after(async () => { await server.close(); await runtime.shutdown(); rmSync(root, { recursive: true, force: true }) })
  await server.listen(0)
  const base = `http://127.0.0.1:${server.address()!.port}`
  const put = (name: string, body: unknown) => fetch(`${base}/secrets/${name}`, { method: "PUT", headers: { "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) })
  return { runtime, base, lines, put }
}

test("the keys' door refuses without the transport's access, before any byte of a body is read", async t => {
  const f = await fixture(t, { authorize: () => ({ allowed: false, status: 401 }) })
  assert.equal((await fetch(`${f.base}/secrets`)).status, 401)
  assert.equal((await f.put("API_TOKEN", { value: CANARY, uses: [] })).status, 401)
  assert.equal((await fetch(`${f.base}/secrets/API_TOKEN`, { method: "DELETE" })).status, 401)
  assert.deepEqual(await f.runtime.secrets.names(), [], "nothing was stored")
})

test("a key is given, listed by name and hint, allowed elsewhere without its value, used, and forgotten; no answer and no log line holds it", async t => {
  const f = await fixture(t)
  const preflight = await fetch(`${f.base}/secrets/API_TOKEN`, { method: "OPTIONS" })
  assert.match(preflight.headers.get("access-control-allow-methods") ?? "", /PUT.*DELETE/, "a cross-origin Glass may PUT and DELETE")
  const missing = await f.put("API_TOKEN", { uses: ["https://api.example.com"] })
  assert.equal(missing.status, 400)
  assert.equal(((await missing.json()) as { fault: { code: string } }).fault.code, "secret_value_required", "a new key is given with its value")
  const given = await f.put("API_TOKEN", { value: CANARY, uses: ["https://api.example.com/v1/items"] })
  assert.equal(given.status, 200)
  assert.equal(given.headers.get("cache-control"), "no-store")
  const entry = await given.json() as { name: string; uses: string[]; hint: string }
  assert.deepEqual([entry.name, entry.uses, entry.hint], ["API_TOKEN", ["https://api.example.com"], CANARY.slice(-4)], "a page's path is kept as its origin")
  const listed = await fetch(`${f.base}/secrets`)
  const text = await listed.text()
  assert.equal(listed.headers.get("cache-control"), "no-store")
  assert.ok(!text.includes(CANARY) && !text.includes(CANARY.slice(0, 12)), "the listing never carries a value")
  const page = JSON.parse(text) as { vendor: string; secrets: { name: string; hint: string }[] }
  assert.equal(page.vendor, "sealed-file")
  assert.deepEqual(page.secrets.map(secret => [secret.name, secret.hint]), [["API_TOKEN", CANARY.slice(-4)]])
  const widened = await f.put("API_TOKEN", { uses: ["https://api.example.com", "exec"] })
  assert.equal(widened.status, 200, "a standing key's places change without its value")
  assert.equal(await f.runtime.secrets.resolve("API_TOKEN", "exec"), CANARY, "and the value stands, sealed again with its new uses")
  await assert.rejects(f.runtime.secrets.resolve("API_TOKEN", "https://elsewhere.example"), /may be used at/)
  assert.equal((await fetch(`${f.base}/secrets/API_TOKEN`, { method: "DELETE" })).status, 204)
  assert.equal((await fetch(`${f.base}/secrets/API_TOKEN`, { method: "DELETE" })).status, 204, "forgetting a forgotten key is no fault")
  assert.deepEqual(((await (await fetch(`${f.base}/secrets`)).json()) as { secrets: unknown[] }).secrets, [])
  assert.ok(f.lines.length > 0, "the door's routes were logged")
  assert.ok(!f.lines.some(line => line.includes(CANARY)), "no log line holds the value")
})

test("a body that is not the door's JSON is refused in fixed words, never with a word of what it held", async t => {
  const f = await fixture(t)
  for (const body of [`{"value": "${CANARY}", "uses": [`, `{"value": "${CANARY}", "uses": ["https://x.example"], "extra": 1}`, `["${CANARY}"]`, `{"value": 7, "uses": []}`]) {
    const refused = await f.put("API_TOKEN", body)
    const text = await refused.text()
    assert.equal(refused.status, 400, body)
    assert.ok(!text.includes(CANARY), `the refusal quotes nothing it was sent: ${text}`)
    assert.match(text, /secret_refused/)
  }
  const named = await f.put("api-token", { value: CANARY, uses: [] })
  assert.equal(((await named.json()) as { fault: { code: string } }).fault.code, "secret_name_invalid")
  const place = await f.put("API_TOKEN", { value: CANARY, uses: ["http://plain.example.com"] })
  assert.equal(place.status, 400, "a key never goes over plain http to another host")
  assert.ok(!(await place.text()).includes(CANARY))
  assert.deepEqual(await f.runtime.secrets.names(), [])
  assert.ok(!f.lines.some(line => line.includes(CANARY)), "no log line holds a value, even of a refused body")
})
