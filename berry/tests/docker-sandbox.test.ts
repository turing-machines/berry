import assert from "node:assert/strict"
import test from "node:test"
import { createServer } from "node:http"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { once } from "node:events"
import { runInNewContext } from "node:vm"
import { randomUUID } from "node:crypto"
import { DockerSandbox, DockerWorkspace, sandboxResources } from "../public.ts"
import { GUARDIAN } from "../adapters/docker-guardian.ts"

test("worker admission refuses missing resource walls, weaker runtimes and implicit image volumes", async t => {
  const directory = mkdtempSync(join(tmpdir(), "berry-worker-controls-"))
  const socket = join(directory, "docker.sock")
  let mode = "weak"
  let mutations = 0
  const server = createServer((request, response) => {
    if (request.method !== "GET") mutations++
    response.setHeader("content-type", "application/json")
    if (request.url === "/info") response.end(JSON.stringify({ CgroupVersion: "2", MemoryLimit: true, SwapLimit: mode !== "swap", CpuCfsQuota: true, PidsLimit: true, Runtimes: mode === "weak" ? { runc: {} } : { runsc: {} } }))
    else response.end(JSON.stringify({ Config: mode === "volumes" ? { Volumes: { "/unbounded": {} } } : {} }))
  })
  server.listen(socket)
  await once(server, "listening")
  t.after(async () => { await new Promise<void>(resolve => server.close(() => resolve())); rmSync(directory, { recursive: true, force: true }) })
  const options = { socket, image: `sha256:${"a".repeat(64)}`, command: ["node"], runtime: "runsc" as const }
  for (const state of ["weak", "swap", "volumes"]) { mode = state; await assert.rejects(new DockerSandbox(options).ready()) }
  mode = "valid"
  await new DockerSandbox(options).ready()
  assert.equal(mutations, 0, "unsupported hosts cannot create containers")
  assert.throws(() => new DockerSandbox({ ...options, image: "node:latest" }))
  assert.throws(() => new DockerSandbox({ ...options, socket: "relative.sock" }))
  for (const change of [{ memoryMiB: 0 }, { cpuMillis: NaN }, { pids: 10000 }, { scratchMiB: 256 }]) assert.throws(() => sandboxResources({ memoryMiB: 256, cpuMillis: 500, pids: 32, scratchMiB: 32, ...change }))
})

test("persistent workspace admission checks identity and refuses shared-directory quota claims", async t => {
  const directory = mkdtempSync(join(tmpdir(), "berry-workspace-controls-"))
  const workspace = new DockerWorkspace(randomUUID(), 1_048_576)
  let volume: Record<string, unknown> = { Name: workspace.name, Driver: "local", Labels: { "berry.workspace": workspace.id } }
  const server = createServer((_, response) => { response.setHeader("content-type", "application/json"); response.end(JSON.stringify(volume)) })
  const socket = join(directory, "docker.sock")
  server.listen(socket)
  await once(server, "listening")
  t.after(async () => { await new Promise<void>(resolve => server.close(() => resolve())); rmSync(directory, { recursive: true, force: true }) })
  const sandbox = new DockerSandbox({ socket, image: `sha256:${"a".repeat(64)}`, command: ["node"], runtime: "runc" })
  await assert.rejects(workspace.check(sandbox.control), /dedicated block/)
  volume.Options = { type: "ext4", device: "/dev/fixture-volume" }
  await workspace.check(sandbox.control)
  volume.Options = { type: "ext4", device: "/dev/fixture-volume", o: "bind" }
  await assert.rejects(workspace.check(sandbox.control), /dedicated block/)
  volume = { ...volume, Labels: { "berry.workspace": randomUUID() } }
  await assert.rejects(workspace.check(sandbox.control), /differs/)
  assert.throws(() => new DockerWorkspace("../../host"))
  assert.throws(() => new DockerWorkspace(randomUUID(), Number.NaN))
})

test("guardian verifies real filesystem capacity before permitting user execution", () => {
  for (const [blocks, type, allowed] of [[256n, 0xef53n, true], [257n, 0xef53n, false], [256n, 0x1021994n, false]] as const) {
    let launched = false
    const run = () => runInNewContext(GUARDIAN, {
      require: (name: string) => name === "node:fs" ? { statfsSync: () => ({ blocks, bsize: 4096n, type }), chmodSync: () => {} } : {
        spawn: (_: string, __: string[], options: { env: Record<string, string> }) => { launched = true; assert.equal(options.env.BERRY_WORKSPACE_BYTES, undefined); return { on: () => {} } },
      },
      process: { env: { BERRY_WORKSPACE_BYTES: "1048576" }, argv: ["node", "command"], stdin: { setEncoding: () => {}, on: () => {} }, stdout: { write: () => {} }, on: () => {} },
      setTimeout: () => 1, clearTimeout: () => {},
    })
    if (allowed) run()
    else assert.throws(run, /workspace filesystem/)
    assert.equal(launched, allowed)
  }
})
