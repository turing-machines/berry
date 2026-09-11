import assert from "node:assert/strict"
import test from "node:test"
import { createServer } from "node:http"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { once } from "node:events"
import { DockerSandbox, sandboxResources } from "../public.ts"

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
