import assert from "node:assert/strict"
import test from "node:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { request } from "node:http"
import { Composition, BerryServer, ModelCatalog, FileSystem, type Model } from "../public.ts"
import { eraseDirectory } from "../adapters/storage/erase-directory.ts"
import { HostComputer } from "../adapters/computer/host-computer.ts"

const catalog = ModelCatalog.fromText(`providers:
  test: { protocol: openai, auth_env: UNUSED }
models:
  test: { provider: test, wire: test, max_output: 128 }
`)

async function fixture(t: { after(fn: () => Promise<void>): void }, model: Model, remote = false) {
  const root = mkdtempSync(join(tmpdir(), "berry-reset-"))
  const state = join(root, "state"), workspace = join(root, "workspace")
  mkdirSync(workspace)
  writeFileSync(join(root, "account.json"), "account and subscription")
  const environment = { BERRY_DIR: state, BERRY_WORKSPACE: remote ? "/not-the-host-workspace" : workspace, BERRY_MODEL: "test", BERRY_COMPUTER_UNSAFE: "1", LOG: "off" }
  let blocked = false
  const options = { environment, catalog, models: { create: () => model }, ...(remote ? {
    files: new FileSystem({ root: workspace }),
    computer: { spawn: async () => { throw new Error("not used") }, reset: async () => { if (blocked) throw new Error("fixture erase unavailable"); await eraseDirectory(workspace) } },
  } : {}) }
  const runtime = new Composition(options)
  await runtime.ready
  const server = new BerryServer({ runtime })
  t.after(async () => { await runtime.shutdown(); await server.close(); rmSync(root, { recursive: true, force: true }) })
  return { root, state, workspace, runtime, server, options, block: (value: boolean) => { blocked = value } }
}

for (const remote of [false, true]) test(`full reset uses the same lifecycle with ${remote ? "remote" : "local"} resources`, async t => {
  let running!: () => void
  const started = new Promise<void>(resolve => { running = resolve })
  let stopped = false
  const f = (await fixture(t, { generate: async (_context, signal) => {
    assert.ok(signal)
    running()
    return new Promise((_, reject) => signal.addEventListener("abort", () => { stopped = true; reject(signal.reason) }, { once: true }))
  } }, remote))
  await f.server.listen(0)
  const base = `http://127.0.0.1:${f.server.address()!.port}`
  writeFileSync(join(f.workspace, "private.pdf"), "private bytes")
  mkdirSync(join(f.workspace, ".cache"))
  writeFileSync(join(f.workspace, ".cache", "private"), "cached")
  mkdirSync(join(f.state, "journal", "finished"), { recursive: true })
  writeFileSync(join(f.state, "journal", "finished", "out"), "private process output")
  const generation = f.runtime.generation, oldWorld = f.runtime.world
  await f.runtime.world.accept([{ kind: "text", text: "unique private conversation" }])
  await started
  const previous = oldWorld.head
  f.runtime.browsers.open("fixture", "https://example.com")
  // A request body begun before reset must not become input in the new generation.
  const slowResult = new Promise<number>(resolve => {
    const slow = request(base + "/send", { method: "POST", headers: { "content-type": "application/json" } }, reply => { reply.resume(); resolve(reply.statusCode!) })
    slow.write('{"content":')
    t.after(async () => { slow.destroy() })
    void (async () => {
      await new Promise(resolve => setTimeout(resolve, 30))
      const response = await fetch(base + "/reset", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ generation }) })
      assert.equal(response.status, 200, await response.text())
      slow.end('[{"kind":"text","text":"stale input"}]}')
    })()
  })
  assert.equal(await slowResult, 400)
  assert.ok(stopped)
  assert.notEqual(f.runtime.generation, generation)
  assert.equal(f.runtime.world.read(previous), undefined)
  await assert.rejects(async () => (await oldWorld.accept([{ kind: "text", text: "late" }])), /closed/)
  assert.deepEqual(readdirSync(f.workspace), [])
  assert.equal(existsSync(join(f.state, "journal", "finished")), false)
  assert.equal(existsSync(join(f.state, "reset-pending")), false)
  assert.deepEqual(f.runtime.browsers.list(), [])
  assert.equal(readFileSync(join(f.root, "account.json"), "utf8"), "account and subscription")
  const retry = await fetch(base + "/reset", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ generation }) })
  assert.equal(retry.status, 409)
  assert.doesNotMatch(JSON.stringify(await (await fetch(base + "/conversation")).json()), /unique private|stale input/)
})

test("failed erasure fences the runtime and its durable intent resumes on restart", async t => {
  const f = (await fixture(t, { generate: async () => ({ items: [], finishReason: "stop" }) }, true))
  f.block(true)
  writeFileSync(join(f.workspace, "private.txt"), "must disappear")
  await assert.rejects(f.runtime.reset(), /erase unavailable/)
  assert.equal(f.runtime.resetting, true)
  assert.ok(existsSync(join(f.state, "reset-pending")))
  await f.runtime.shutdown()
  f.block(false)
  const restored = new Composition(f.options)
  await restored.ready
  assert.equal(restored.resetting, false)
  assert.deepEqual(readdirSync(f.workspace), [])
  assert.ok(!existsSync(join(f.state, "reset-pending")))
  const generation = restored.generation
  await restored.shutdown()
  const reopened = new Composition(f.options)
  await reopened.ready
  assert.equal(reopened.generation, generation, "ordinary restart does not reset presentation")
  await reopened.shutdown()
})

test("erasing workspace contents unlinks a symlink without erasing its target", async () => {
  const root = mkdtempSync(join(tmpdir(), "berry-erase-"))
  try {
    const workspace = join(root, "workspace"), external = join(root, "external")
    mkdirSync(workspace); mkdirSync(external)
    writeFileSync(join(external, "keep"), "outside machine")
    symlinkSync(external, join(workspace, "link"), "junction")
    await eraseDirectory(workspace)
    assert.deepEqual(readdirSync(workspace), [])
    assert.ok(existsSync(join(external, "keep")))
    await assert.rejects(eraseDirectory("/"), /filesystem root/)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test("local reset reaps detached work by request ownership, not historical PID", { skip: process.platform !== "linux" }, async t => {
  const root = mkdtempSync(join(tmpdir(), "berry-process-reset-"))
  const host = new HostComputer({ root: join(root, "workspace"), journal: join(root, "journal"), isolated: false, environment: { HOME: root } })
  const work = await host.spawn({ request: "e".repeat(64) + ":0", command: "setsid sleep 90 >/dev/null 2>&1 & echo $!" }, new AbortController().signal)
  const other = new HostComputer({ root: join(root, "other"), journal: join(root, "other-journal"), isolated: false, environment: { HOME: root } })
  const otherWork = await other.spawn({ request: "e".repeat(64) + ":0", command: "sleep 90" }, new AbortController().signal)
  t.after(async () => { await work.stop(); await otherWork.stop(); otherWork.release(); await host.reset(); rmSync(root, { recursive: true, force: true }) })
  await work.close()
  let output = ""
  for await (const event of work.events()) if (event.kind === "stdout") output += Buffer.from(event.bytes).toString()
  const detached = Number(output.trim())
  assert.ok(detached > 0)
  work.release()
  const stale = join(root, "journal", "f".repeat(64) + ":0")
  mkdirSync(stale)
  writeFileSync(join(stale, "pid"), String(process.pid))
  await host.reset()
  assert.ok(otherWork.status?.(), "the same request in another machine stays alive")
  const status = existsSync(`/proc/${detached}/status`) ? readFileSync(`/proc/${detached}/status`, "utf8") : "State: Z"
  assert.match(status, /^State:\s+[ZX]/m)
  assert.deepEqual(readdirSync(join(root, "journal")), [])
  assert.deepEqual(readdirSync(join(root, "workspace")), [])
})
