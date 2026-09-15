import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync, symlinkSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { RuntimePool, MachineHost, Composition, ModelCatalog, type MachineHostOptions, type Model } from "../public.ts"
import type { StatePage } from "../server/wire.ts"
import { LinuxWriterLocks } from "../adapters/storage/linux-writer-lock.ts"
import { WRITER_LOCK_FILE } from "../adapters/storage/writer-lock.ts"

const catalog = ModelCatalog.fromText("providers:\n  fixture: { protocol: openai, auth_env: UNUSED }\nmodels:\n  fixture: { provider: fixture, wire: fixture, max_output: 128 }\n")
const latch = () => {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}
const setup = (t: TestContext, resident = 2, starting = 2) => {
  const root = mkdtempSync(join(tmpdir(), "berry-pool-"))
  const pool = new RuntimePool({ resident, starting })
  t.after(async () => { await pool.close(); rmSync(root, { recursive: true, force: true }) })
  return { root, pool }
}
const options = (root: string, name: string, generate: Model["generate"] = async () => ({ items: [{ kind: "text", text: `answer-${name}` }], finishReason: "stop" })): MachineHostOptions => ({
  access: { authorize: request => request.headers.authorization === `Bearer ${name}` ? { allowed: true } : { allowed: false, status: 403 } },
  runtime: { catalog, models: { create: () => ({ generate }) }, environment: {
    BERRY_DIR: join(root, name, "state"), BERRY_WORKSPACE: join(root, name, "files"), BERRY_MODEL: "fixture", BERRY_COMPUTER_UNSAFE: "1", LOG: "off",
    ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
  } },
})
const request = (host: MachineHost, owner: string, route: string, body?: unknown) => fetch(`http://127.0.0.1:${host.address()!.port}${route}`, {
  headers: { authorization: `Bearer ${owner}`, "content-type": "application/json" },
  ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
})
const idle = async (host: MachineHost, owner: string) => {
  const deadline = Date.now() + 5000
  for (;;) {
    const state = await (await request(host, owner, "/state")).json() as StatePage
    if (!state.busy) return state
    if (Date.now() > deadline) throw new Error("pooled machine did not settle")
    await delay(10)
  }
}

test("two pooled machines isolate access, work, reset, files and durable remount", { timeout: 15000 }, async t => {
  const { root, pool } = setup(t)
  const began = latch(), ended = latch()
  const a = options(root, "alice", async (_context, signal) => {
    began.resolve()
    try { await delay(60000, undefined, { signal }) }
    finally { ended.resolve() }
    throw new Error("cancelled")
  })
  const b = options(root, "bob")
  for (const name of ["alice", "bob"]) {
    mkdirSync(join(root, name, "files"), { recursive: true })
    writeFileSync(join(root, name, "files", "private.txt"), name)
  }
  const [alice, bob] = await Promise.all([pool.mount("alice", a), pool.mount("bob", b)])
  assert.equal(pool.size, 2)
  assert.equal((await request(bob, "alice", "/state")).status, 403)
  assert.equal((await request(alice, "alice", "/send", { content: [{ kind: "text", text: "private-alice-task" }] })).status, 202)
  await began.promise
  assert.equal((await request(bob, "bob", "/send", { content: [{ kind: "text", text: "private-bob-task" }] })).status, 202)
  const bobState = await idle(bob, "bob")
  const feed = await (await request(bob, "bob", "/compile")).text()
  assert.match(feed, /answer-bob/)
  assert.doesNotMatch(feed, /private-alice-task/)
  assert.equal((await alice.prepareUpdate()).ready, false)
  const aliceState = await (await request(alice, "alice", "/state")).json() as StatePage
  assert.equal((await request(alice, "alice", "/reset", { generation: aliceState.generation })).status, 200)
  await ended.promise
  assert.equal(existsSync(join(root, "alice", "files", "private.txt")), false)
  assert.equal(readFileSync(join(root, "bob", "files", "private.txt"), "utf8"), "bob")
  assert.equal((await idle(bob, "bob")).head, bobState.head)
  await bob.close()
  assert.equal(pool.size, 1)
  const restored = await pool.mount("bob", b)
  assert.equal((await idle(restored, "bob")).head, bobState.head)
  await assert.rejects(bob.listen(), /closed/)
  assert.equal(pool.sample().pid, process.pid)
})

test("pool reserves startup capacity before construction and fences aliases and overlapping directories", async t => {
  const { root, pool } = setup(t, 2, 1)
  const a = options(root, "alice")
  const pending = pool.mount("alice", a)
  await assert.rejects(pool.mount("bob", options(root, "bob")), /admission is full/)
  assert.equal(existsSync(join(root, "bob")), false)
  await pending
  await assert.rejects(pool.mount("alice", a), /already mounted/)
  symlinkSync(join(root, "alice"), join(root, "alias"), "junction")
  await assert.rejects(pool.mount("alias", options(root, "alias")), /overlap/)
  await assert.rejects(pool.mount("nested", { ...a, runtime: { ...a.runtime, environment: { ...a.runtime.environment, BERRY_DIR: join(root, "alice", "state", "child") } } }), /overlap/)
  await pool.mount("bob", options(root, "bob"))
  await assert.rejects(pool.mount("charlie", options(root, "charlie")), /admission is full/)
})

test("shutdown joins an admitted startup and prevents publishing a late endpoint", async t => {
  const { root, pool } = setup(t)
  const entered = latch(), release = latch()
  const a = options(root, "alice")
  const mounting = pool.mount("alice", { ...a, runtime: { environment: a.runtime.environment, catalog,
    models: { create: () => ({ generate: async () => { throw new Error("unused model") } }) },
    computer: { spawn: async () => { throw new Error("unused") } },
    files: { read: async () => undefined, write: async () => {}, survey: async () => { entered.resolve(); await release.promise; return { files: [], partial: false } } },
  } })
  const rejected = assert.rejects(mounting, /closed/)
  await entered.promise
  let closed = false
  const closing = pool.close().then(() => { closed = true })
  await delay(10)
  assert.equal(closed, false)
  await assert.rejects(pool.mount("bob", options(root, "bob")), /closed/)
  release.resolve()
  await Promise.all([closing, rejected])
  assert.equal(pool.size, 0)
})

test("failed listener startup releases its slot only after cleanup", async t => {
  const { root, pool } = setup(t)
  const alice = await pool.mount("alice", options(root, "alice"))
  await assert.rejects(pool.mount("bob", options(root, "bob"), { port: alice.address()!.port }), /EADDRINUSE/)
  assert.equal(pool.size, 1)
  const bob = await pool.mount("bob", options(root, "bob"))
  assert.ok(bob.address())
})

test("uncertain cleanup retains the machine slot and fences replacement", async t => {
  const root = mkdtempSync(join(tmpdir(), "berry-pool-fault-"))
  const pool = new RuntimePool({ resident: 1, starting: 1 })
  const shutdown = Composition.prototype.shutdown
  t.mock.method(Composition.prototype, "shutdown", async function (this: Composition) {
    await shutdown.call(this)
    throw new Error("injected uncertain release")
  })
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const host = await pool.mount("alice", options(root, "alice"))
  await assert.rejects(host.close(), /cleanup failed/)
  assert.equal(pool.size, 1)
  await assert.rejects(pool.mount("alice", options(root, "alice")), /already mounted/)
  await assert.rejects(pool.close(), /cleanup failed/)
})

test("constructor failure cannot release an owner whose partial initialization is unknown", async t => {
  const root = mkdtempSync(join(tmpdir(), "berry-pool-construction-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const pool = new RuntimePool({ resident: 1, starting: 1 })
  const a = options(root, "alice")
  await assert.rejects(pool.mount("alice", { ...a, runtime: { ...a.runtime, models: { create: () => { throw new Error("injected construction failure") } } } }), /cleanup owner/)
  assert.equal(pool.size, 1)
  await assert.rejects(pool.mount("alice", a), /already mounted/)
  await assert.rejects(pool.close(), /cleanup failed/)
})

test("physical writer ownership precedes construction, survives reset and transfers only after close", { skip: process.platform !== "linux", timeout: 15_000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), "berry-pool-lock-"))
  const writers = new LinuxWriterLocks()
  const first = new RuntimePool({ resident: 2, starting: 2, writers })
  const second = new RuntimePool({ resident: 2, starting: 2, writers })
  t.after(async () => { await Promise.all([first.close(), second.close()]); rmSync(root, { recursive: true, force: true }) })
  const alice = await first.mount("alice", options(root, "alice"))
  const path = join(root, "alice", "state", WRITER_LOCK_FILE), inode = statSync(path).ino
  let constructed = false
  const competing = options(root, "alice")
  const attempt = () => second.mount("alice", { ...competing, runtime: { ...competing.runtime,
    models: { create: () => { constructed = true; throw new Error("second writer constructed") } },
  } })
  await assert.rejects(attempt(), /already held/)
  assert.equal(constructed, false)
  assert.equal(second.size, 0)
  const state = await idle(alice, "alice")
  assert.equal((await request(alice, "alice", "/reset", { generation: state.generation })).status, 200)
  assert.equal(statSync(path).ino, inode)
  await assert.rejects(attempt(), /already held/)
  await second.mount("bob", options(root, "bob"))
  await alice.close()
  assert.equal(first.size, 0)
  const restored = await second.mount("alice", options(root, "alice"))
  assert.ok(restored.address())
})

test("uncertain teardown cannot release its physical writer", async t => {
  const root = mkdtempSync(join(tmpdir(), "berry-pool-lock-fault-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  let releases = 0
  const pool = new RuntimePool({ resident: 1, starting: 1, writers: { acquire: async () => ({ close: async () => { releases++ } }) } })
  const shutdown = Composition.prototype.shutdown
  t.mock.method(Composition.prototype, "shutdown", async function (this: Composition) {
    await shutdown.call(this)
    throw new Error("injected shutdown fault")
  })
  const host = await pool.mount("alice", options(root, "alice"))
  await assert.rejects(host.close(), /cleanup failed/)
  await assert.rejects(pool.close(), /cleanup failed/)
  assert.equal(releases, 0)
})

test("pool shutdown cancels lock acquisition before machine construction", async t => {
  const root = mkdtempSync(join(tmpdir(), "berry-pool-lock-start-")), entered = latch()
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const pool = new RuntimePool({ resident: 1, starting: 1, writers: { acquire: async (_path, signal) => {
    entered.resolve()
    await delay(60_000, undefined, { signal })
    throw new Error("unreachable")
  } } })
  const rejected = assert.rejects(pool.mount("alice", options(root, "alice")), /aborted/)
  await entered.promise
  await pool.close()
  await rejected
  assert.equal(pool.size, 0)
  assert.equal(existsSync(join(root, "alice")), false)
})
