import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import { mkdtemp, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { RuntimeExecutor, RuntimeMount } from "../adapters/transport/runtime-executor.ts"

const setup = async (t: TestContext) => {
  const root = await mkdtemp(join(tmpdir(), "berry-executor-"))
  const executor = new RuntimeExecutor({ command: process.execPath, args: [new URL("../scripts/runtime-executor-fixture.ts", import.meta.url).pathname], capacity: { resident: 2, starting: 2 }, environment: { PATH: "/usr/bin:/bin" } })
  t.after(async () => { await executor.close(); await rm(root, { recursive: true, force: true }) })
  const mount = (machine: string, extra = {}) => executor.mount({ machine, revision: "1", incarnation: randomUUID() }, { root, id: machine, ...extra }, async () => null)
  return { executor, mount }
}
const base = async (mount: RuntimeMount) => `http://127.0.0.1:${(await mount.ready as { port: number }).port}`
const read = async (mount: RuntimeMount, owner: string, path = "/state") => fetch(await base(mount) + path, { headers: { authorization: `Bearer ${owner}` } })

test("successful unmount releases the parent's exit subscription before executor retirement", async () => {
  const listeners = new Set<() => void>()
  const create = () => new RuntimeMount(Promise.resolve(null), listener => {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  }, async () => null, async () => {})
  const resident = create()
  for (let n = 0; n < 100; n++) {
    const mount = create()
    await mount.close()
    assert.equal(listeners.size, 1, "closed mounts cannot accumulate until their executor exits")
  }
  for (const listener of listeners) listener()
  await resident.closed
  assert.equal(listeners.size, 0)
  await assert.rejects(resident.request(null), /closed/)
})

test("physical executor shares a process while mount close and reset preserve its neighbor", { skip: process.platform !== "linux", timeout: 15_000 }, async t => {
  const { executor, mount } = await setup(t)
  const alice = mount("alice"), bob = mount("bob")
  assert.throws(() => mount("charlie"), /admission/)
  await Promise.all([alice.ready, bob.ready])
  assert.equal((await read(bob, "alice")).status, 403)
  const state = await (await read(bob, "bob")).json()
  const a = await (await read(alice, "alice")).json() as { generation: string }
  assert.equal((await fetch(await base(alice) + "/reset", { method: "POST", headers: { authorization: "Bearer alice", "content-type": "application/json" }, body: JSON.stringify({ generation: a.generation }) })).status, 200)
  await alice.close()
  assert.equal(executor.size, 1)
  assert.deepEqual(await (await read(bob, "bob")).json(), state)
  const restored = mount("alice")
  await restored.ready
  assert.equal((await executor.sample() as { pid: number }).pid, executor.pid)
  await Promise.all([restored.close(), bob.close()])
  assert.equal(executor.size, 0)
})

test("closing an admitted startup joins cancellation without stopping another mount", { skip: process.platform !== "linux", timeout: 15_000 }, async t => {
  const { executor, mount } = await setup(t)
  const bob = mount("bob")
  await bob.ready
  const slow = mount("slow", { delayMs: 60_000 })
  const rejected = assert.rejects(slow.ready)
  await slow.close()
  await rejected
  assert.equal(executor.size, 1)
  assert.equal((await read(bob, "bob")).status, 200)
})

test("an uncertain unmount contains the executor before reporting closure to every owner", { skip: process.platform !== "linux", timeout: 15_000 }, async t => {
  const { executor, mount } = await setup(t)
  const alice = mount("alice", { failClose: true }), bob = mount("bob")
  await Promise.all([alice.ready, bob.ready])
  await alice.close()
  await Promise.all([executor.exited, bob.closed])
  assert.equal(executor.available, false)
  await assert.rejects(bob.request(null), /closed/)
})

test("repeated mount and unmount cycles in one executor release their heap and descriptors", { skip: process.platform !== "linux", timeout: 60_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "berry-executor-cycles-"))
  const executor = new RuntimeExecutor({ command: process.execPath, args: ["--expose-gc", new URL("../scripts/runtime-executor-fixture.ts", import.meta.url).pathname],
    capacity: { resident: 2, starting: 2 }, environment: { PATH: "/usr/bin:/bin" } })
  t.after(async () => { await executor.close(); await rm(root, { recursive: true, force: true }) })
  const cycle = async (name: string) => {
    const mount = executor.mount({ machine: name, revision: "1", incarnation: randomUUID() }, { root, id: name }, async () => null)
    await mount.ready
    assert.equal((await read(mount, name)).status, 200)
    await mount.close()
  }
  const descriptors = async () => (await readdir(`/proc/${executor.pid}/fd`)).length
  for (let n = 0; n < 3; n++) await cycle("warm")
  const before = await executor.sample() as { heapUsedBytes: number }
  const openBefore = await descriptors()
  for (let n = 0; n < 20; n++) await cycle(n % 2 ? "alice" : "bob")
  assert.equal(executor.size, 0)
  const after = await executor.sample() as { heapUsedBytes: number }
  const openAfter = await descriptors()
  t.diagnostic(`heap ${(before.heapUsedBytes / 1048576).toFixed(1)} -> ${(after.heapUsedBytes / 1048576).toFixed(1)} MiB, descriptors ${openBefore} -> ${openAfter} over twenty cycles`)
  assert.ok(after.heapUsedBytes - before.heapUsedBytes < 4 * 1048576, "twenty mount cycles retained more than 4 MiB of heap")
  assert.ok(openAfter <= openBefore + 4, "mount cycles leaked open descriptors")
})

test("an executor killed by its heap limit ends every mount as physical exit, not as a lost channel", { skip: process.platform !== "linux", timeout: 60_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "berry-executor-oom-"))
  const executor = new RuntimeExecutor({ command: process.execPath, args: ["--max-old-space-size=48", new URL("../scripts/runtime-executor-fixture.ts", import.meta.url).pathname],
    capacity: { resident: 2, starting: 2 }, environment: { PATH: "/usr/bin:/bin" } })
  const survivor = new RuntimeExecutor({ command: process.execPath, args: [new URL("../scripts/runtime-executor-fixture.ts", import.meta.url).pathname],
    capacity: { resident: 1, starting: 1 }, environment: { PATH: "/usr/bin:/bin" } })
  t.after(async () => { await executor.close(); await survivor.close(); await rm(root, { recursive: true, force: true }) })
  const mount = (owner: RuntimeExecutor, machine: string) => owner.mount({ machine, revision: "1", incarnation: randomUUID() }, { root, id: machine }, async () => null)
  const alice = mount(executor, "alice"), bob = mount(executor, "bob"), carol = mount(survivor, "carol")
  await Promise.all([alice.ready, bob.ready, carol.ready])
  const exhausted = alice.request({ kind: "exhaust" }).catch(error => error)
  await executor.exited
  await Promise.all([alice.closed, bob.closed])
  assert.equal(executor.available, false)
  assert.equal(executor.size, 2, "physical exit does not confirm any unmount; the registry is released only by close")
  // The request deadline may win while the OS collects a crash dump. Physical
  // exit and every mount's closure above are the recovery evidence, not which
  // rejection won that race.
  assert.ok(await exhausted instanceof Error, "the crashed executor cannot acknowledge the request")
  await assert.rejects(bob.request(null), /closed/)
  assert.equal((await read(carol, "carol")).status, 200, "another executor's mount is untouched")
  await executor.close()
})
