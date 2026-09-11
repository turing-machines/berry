import assert from "node:assert/strict"
import test from "node:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { once } from "node:events"
import { WebSocket } from "ws"
import { Composition, BerryServer, ModelCatalog, type AccessPolicy, type Model } from "../public.ts"

const catalog = ModelCatalog.fromText(`providers:
  fixture:
    protocol: openai
    auth_env: UNUSED_FIXTURE_KEY
models:
  fixture:
    provider: fixture
    wire: fixture
    max_output: 128
`)

const fixture = (t: { after(fn: () => Promise<void>): void }, access?: AccessPolicy) => {
  const directory = mkdtempSync(join(tmpdir(), "berry-host-"))
  const environment = { BERRY_DIR: join(directory, "state"), BERRY_WORKSPACE: join(directory, "workspace"), BERRY_MODEL: "fixture", LOG: "off" }
  const model: Model = { generate: async () => ({ items: [{ kind: "text", text: "fixture complete" }], finishReason: "stop" }) }
  const runtime = new Composition({ environment, catalog, models: { create: () => model },
    computer: { spawn: async () => { throw new Error("fixture cannot execute commands") } } })
  const server = new BerryServer({ world: runtime.world, ...(access === undefined ? {} : { access }) })
  t.after(async () => { await runtime.world.interrupt(); await server.close(); await runtime.shutdown(); rmSync(directory, { recursive: true, force: true }) })
  return { runtime, server, environment }
}

test("host composition uses only supplied environment and isolates two durable machines", async t => {
  const a = fixture(t)
  const b = fixture(t)
  assert.deepEqual(a.runtime.environment.snapshot(), a.environment)
  assert.equal(a.runtime.environment.get("UNUSED_FIXTURE_KEY"), undefined)
  const before = b.runtime.world.head.toString()
  await a.runtime.world.input([{ kind: "text", text: "private input A" }])
  assert.equal(b.runtime.world.head.toString(), before)
  assert.notEqual(a.runtime.world.head.toString(), before)
  assert.ok(!JSON.stringify(b.runtime.world.compile()).includes("private input A"))
})

test("access policy runs before every data/control route and WebSocket upgrade", async t => {
  const requests: string[] = []
  const f = fixture(t, { authorize: request => {
    requests.push(`${request.upgrade ? "WS" : request.method} ${request.url}`)
    return { allowed: false, status: 401 }
  } })
  await f.server.listen(0)
  const base = `http://127.0.0.1:${f.server.address()!.port}`
  const before = f.runtime.world.head.toString()
  for (const path of ["/state", "/trace", "/compile", "/data?address=bad", "/site/invalid/index.html", "/screen/frame?address=bad", "/browsers", "/casts"]) {
    assert.equal((await fetch(base+path)).status, 401, path)
  }
  for (const path of ["/send", "/resume", "/interrupt", "/browser/open", "/cast/open", "/screen/input", "/model"]) {
    assert.equal((await fetch(base+path, { method: "POST", body: "{}" })).status, 401, path)
  }
  for (const path of ["/events", "/browser/unknown/drive", "/cast/unknown/view"]) {
    const wire = new WebSocket(base.replace("http", "ws")+path)
    const response = await new Promise<number>((resolve,reject) => {
      wire.once("unexpected-response", (_, incoming) => { incoming.resume(); resolve(incoming.statusCode!); wire.terminate() })
      wire.on("error", error => { if (wire.readyState !== WebSocket.CLOSING && wire.readyState !== WebSocket.CLOSED) reject(error) })
    })
    assert.equal(response,401)
  }
  assert.equal(f.runtime.world.head.toString(),before)
  assert.ok(requests.includes("WS /browser/unknown/drive"))
})

test("access failure is closed and revocation ends an admitted event stream", async t => {
  const lifetime = new AbortController()
  let unavailable = false
  const f = fixture(t, { authorize: () => {
    if (unavailable) throw new Error("identity backend unavailable")
    return { allowed: true, lifetime: lifetime.signal }
  } })
  await f.server.listen(0)
  const base = `http://127.0.0.1:${f.server.address()!.port}`
  const wire = new WebSocket(base.replace("http", "ws")+"/events")
  const message = once(wire, "message")
  await message
  const closed = once(wire, "close")
  lifetime.abort()
  await closed
  assert.equal((await fetch(base+"/state")).status,401)
  unavailable = true
  assert.equal((await fetch(base+"/state")).status,503)
})

test("transport releases host observers on HTTP, WebSocket and rejected upgrade paths", async t => {
  let active = 0
  const f = fixture(t, { authorize: () => {
    active++
    let released = false
    return { allowed: true, release: () => { if (!released) { released = true; active-- } } }
  } })
  await f.server.listen(0)
  const base = `http://127.0.0.1:${f.server.address()!.port}`
  const response = await fetch(base + "/state")
  await response.text()
  assert.equal(active, 0)
  const wire = new WebSocket(base.replace("http", "ws") + "/events")
  await once(wire, "open")
  assert.equal(active, 1)
  const closed = once(wire, "close")
  wire.close()
  await closed
  // Closing the client can precede the server's socket close event.
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(active, 0)
  const rejected = new WebSocket(base.replace("http", "ws") + "/browser/missing/drive")
  rejected.on("error", () => {})
  await new Promise<void>(resolve => rejected.once("close", () => resolve()))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(active, 0)
})

test("anonymous standalone mode cannot accidentally bind a public interface", async t => {
  const f = fixture(t)
  await assert.rejects(f.server.listen(0,"0.0.0.0"),/access policy/)
  await f.server.listen(0)
  assert.equal((await fetch(`http://127.0.0.1:${f.server.address()!.port}/state`)).status,200)
})
