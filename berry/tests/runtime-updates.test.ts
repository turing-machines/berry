import assert from "node:assert/strict"
import test from "node:test"
import { mkdtempSync, rmSync, readFileSync, writeFileSync, readdirSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Composition, BerryServer, ModelCatalog, FileSystem, RuntimeCompatibility } from "../public.ts"
import { World } from "../world/world.ts"
import type { Machine } from "../machine.ts"
import { Address } from "../memory/address.ts"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"

const catalog = ModelCatalog.fromText(`providers:
  fixture:
    protocol: openai
    auth_env: UNUSED
models:
  fixture:
    provider: fixture
    wire: fixture
    max_output: 128
`)

test("update barrier preserves history, refuses new admission and releases through the public host API", async t => {
  const directory = mkdtempSync(join(tmpdir(), "berry-update-"))
  const state = join(directory, "state"), workspace = join(directory, "workspace")
  const runtime = new Composition({ catalog, environment: { BERRY_DIR: state, BERRY_WORKSPACE: workspace, BERRY_MODEL: "fixture", LOG: "off" },
    files: new FileSystem({ root: workspace, create: true }), computer: { spawn: async () => { throw new Error("unused") } },
    models: { create: () => ({ generate: async () => ({ items: [{ kind: "text", text: "saved" }], finishReason: "stop" }) }) } })
  await runtime.ready
  const server = new BerryServer({ runtime })
  t.after(async () => { await server.close(); await runtime.shutdown(); rmSync(directory, { recursive: true, force: true }) })
  await runtime.ready
  assert.deepEqual(await runtime.prepareUpdate(), { ready: true }, "an untouched machine can update")
  runtime.cancelUpdate()
  await runtime.world.input([{ kind: "text", text: "keep my history" }])
  await server.listen(0)
  const head = runtime.world.head.toString(), identity = runtime.identity
  const format = readFileSync(join(state, "runtime-format.json"), "utf8")
  const files = readdirSync(join(state, "blocks"))
  assert.equal(new RuntimeCompatibility(state).inspect().head, head)
  const root = fileURLToPath(new URL("..", import.meta.url))
  const probe = spawnSync(process.execPath, ["--permission", `--allow-fs-read=${root}`, `--allow-fs-read=${state}`, join(root, "composition", "runtime-probe.ts"), state], { env: {}, encoding: "utf8", timeout: 10_000 })
  assert.equal(probe.status, 0, probe.stderr)
  assert.deepEqual(JSON.parse(probe.stdout), { version: 1, compatible: true, storage: 4, head })
  assert.deepEqual(readdirSync(join(state, "blocks")), files)
  assert.deepEqual(await runtime.prepareUpdate(), { ready: true })
  assert.equal(runtime.activity.busy, true, "idle parking cannot retire a runtime held for an update")
  await assert.rejects(async () => (await runtime.world.accept([{ kind: "text", text: "not admitted" }])), /preparing to restart/)
  const base = `http://127.0.0.1:${server.address()!.port}`
  const rejected = await fetch(base + "/send", { method: "POST", body: "{}" })
  assert.equal(rejected.status, 503)
  await rejected.body?.cancel()
  assert.equal(runtime.world.head.toString(), head)
  runtime.cancelUpdate()
  await runtime.world.input([{ kind: "text", text: "continue" }])
  assert.equal(runtime.identity, identity)
  assert.equal(readFileSync(join(state, "runtime-format.json"), "utf8"), format)
  assert.notEqual(runtime.world.head.toString(), head)
})

test("an incompatible stored format is refused before identity or graph mutation", t => {
  const directory = mkdtempSync(join(tmpdir(), "berry-new-format-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  writeFileSync(join(directory, "runtime-format.json"), '{"storage":999}')
  assert.throws(() => new Composition({ environment: { BERRY_DIR: directory } }), /compatible Berry version/)
  assert.deepEqual(readdirSync(directory), ["runtime-format.json"])
  assert.equal(readFileSync(join(directory, "runtime-format.json"), "utf8"), '{"storage":999}')
  const root = fileURLToPath(new URL("..", import.meta.url))
  const probe = spawnSync(process.execPath, ["--permission", `--allow-fs-read=${root}`, `--allow-fs-read=${directory}`, join(root, "composition", "runtime-probe.ts"), directory], { env: {}, encoding: "utf8", timeout: 10_000 })
  assert.equal(probe.status, 1)
  assert.deepEqual(JSON.parse(probe.stdout), { version: 1, compatible: false })
  assert.deepEqual(readdirSync(directory), ["runtime-format.json"])
})

for (const storage of [1, 2, 3]) test(`retained obligations upgrade storage ${storage} without changing prior graph data`, t => {
  const directory = mkdtempSync(join(tmpdir(), "berry-format-upgrade-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const marker = join(directory, "runtime-format.json")
  writeFileSync(marker, JSON.stringify({ storage }))
  const compatibility = new RuntimeCompatibility(directory)
  assert.equal(compatibility.inspect().storage, 4)
  assert.equal(readFileSync(marker, "utf8"), JSON.stringify({ storage }), "inspection never upgrades the writer")
  compatibility.open()
  assert.equal(readFileSync(marker, "utf8"), '{"storage":4}', "an older writer must refuse retained obligations it cannot execute")
  assert.deepEqual(readdirSync(directory), ["runtime-format.json"])
})

test("a finishing session blocks activation until its asynchronous result has settled", async () => {
  let finish!: (value: boolean) => void
  const machine = { finish: () => new Promise<boolean>(resolve => { finish = resolve }) } as unknown as Machine
  const world = new World(machine, { maxSteps: 1 })
  const address = Address.hash(new Uint8Array())
  const pending = world.finish(address, address, { resume: false })
  assert.equal(world.busy, true)
  assert.equal(world.quiesce(), false)
  finish(false)
  await pending
  assert.equal(world.busy, false)
  assert.equal(world.quiesce(), true)
  await assert.rejects(world.finish(address, address), /preparing to restart/)
})

// Staging, 2026-09-24: every deployment stopped the service while each machine's disk was inspected, and the
// inspection folded each selection's line again from its origin, so a task of n steps cost n² reads.
test("compatibility inspection reads each line once: a long task costs what its steps are, not their square", async t => {
  const fs = await import("node:fs")
  const { Memory } = await import("../memory/memory.ts")
  const { FileStorage, FileHead } = await import("../adapters/storage/file-storage.ts")
  const { Processor } = await import("../processor/processor.ts")
  const { contextDescriptorData } = await import("../processor/context-descriptor.ts")
  const { edgeSet } = await import("../memory/block.ts")
  const { encodeJson } = await import("../utils/json.ts")
  const reads = (steps: number): number => {
    const directory = mkdtempSync(join(tmpdir(), "berry-inspection-"))
    t.after(() => rmSync(directory, { recursive: true, force: true }))
    const memory = new Memory(new FileStorage(join(directory, "blocks")))
    const descriptor = (name: string): Address => {
      const entry = memory.append(new TextEncoder().encode(name), [])
      const edges = edgeSet([entry])
      return memory.append(contextDescriptorData({ name, description: name, parameters: { type: "object" } }, edges.findIndex(edge => edge.equals(entry))), edges)
    }
    const processor = new Processor(memory, { resultBytes: 1_000_000 })
    const origin = processor.origin(descriptor("root"), memory.append(encodeJson({}), []))
    let session = processor.origin(descriptor("task"), memory.append(encodeJson({}), []), origin)
    let root = processor.selectSession(origin, session)
    for (let step = 0; step < steps; step++) {
      session = processor.input(session, [{ kind: "text", text: `step ${step}` }])
      root = processor.selectSession(root, session)
    }
    assert.ok(new FileHead(directory).compareExchange(undefined, root))
    let count = 0
    new RuntimeCompatibility(directory, path => { count++; return fs.existsSync(path) ? fs.readFileSync(path) : undefined }).inspect()
    return count
  }
  const short = reads(20), long = reads(60)
  assert.ok(long < short * 4, `inspection reads ${short} for 20 steps and ${long} for 60: linear, not quadratic`)
})
