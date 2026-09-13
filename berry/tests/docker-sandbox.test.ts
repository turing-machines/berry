import assert from "node:assert/strict"
import test from "node:test"
import { createServer } from "node:http"
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { once } from "node:events"
import { runInNewContext } from "node:vm"
import { randomUUID } from "node:crypto"
import { DockerResolver, DockerSandbox, DockerWorkspace, sandboxResources } from "../public.ts"
import { GUARDIAN } from "../adapters/computer/docker/docker-guardian.ts"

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
  for (const [runtime, blocks, type, allowed] of [
    ["runc", 256n, 0xef53n, true], ["runc", 257n, 0xef53n, false], ["runc", 256n, 0x1021994n, false],
    ["runc", 256n, 0x1021997n, false], ["runsc", 256n, 0x1021997n, true],
    ["runsc", 257n, 0x1021997n, false], ["runsc", 0n, 0x1021997n, false], ["runsc", 256n, 0x1021994n, false],
  ] as const) {
    let launched = false
    const run = () => runInNewContext(GUARDIAN, {
      require: (name: string) => name === "node:fs" ? { statfsSync: () => ({ blocks, bsize: 4096n, type }), chmodSync: () => {} } : {
        spawn: (_: string, __: string[], options: { env: Record<string, string> }) => { launched = true; assert.equal(options.env.BERRY_WORKSPACE_BYTES, undefined); assert.equal(options.env.BERRY_SANDBOX_RUNTIME, undefined); return { on: () => {} } },
      },
      process: { env: { BERRY_WORKSPACE_BYTES: "1048576", BERRY_SANDBOX_RUNTIME: runtime }, argv: ["node", "command"], stdin: { setEncoding: () => {}, on: () => {} }, stdout: { write: () => {} }, on: () => {} },
      setTimeout: () => 1, clearTimeout: () => {},
    })
    if (allowed) run()
    else assert.throws(run, /workspace filesystem/)
    assert.equal(launched, allowed)
  }
})

test("networked sandboxes consume only an explicit existing bridge and fixed DNS", async t => {
  const directory = mkdtempSync(join(tmpdir(), "berry-network-controls-"))
  const socket = join(directory, "docker.sock")
  const id = "b".repeat(64)
  let network: Record<string, unknown> = { Id: id, Driver: "bridge", Scope: "local" }
  let created: { HostConfig: { NetworkMode: string; Dns: string[]; CapAdd: string[]; Mounts: unknown[] } } | undefined
  const server = createServer(async (request, response) => {
    response.setHeader("content-type", "application/json")
    if (request.method === "GET") response.end(JSON.stringify(network))
    else {
      const parts: Buffer[] = []
      for await (const part of request) parts.push(part)
      created = JSON.parse(Buffer.concat(parts).toString())
      response.statusCode = 201
      response.end("{}")
    }
  })
  server.listen(socket)
  await once(server, "listening")
  t.after(async () => { await new Promise<void>(resolve => server.close(() => resolve())); rmSync(directory, { recursive: true, force: true }) })
  const resolver = new DockerResolver(directory, ["1.1.1.1"])
  await resolver.prepare()
  const options = { socket, image: `sha256:${"a".repeat(64)}`, command: ["node"], runtime: "runc" as const, network: { id, dns: ["1.1.1.1"], resolver: resolver.path } }
  const sandbox = new DockerSandbox(options)
  options.network.dns[0] = "127.0.0.1"
  const limits = { memoryMiB: 256, cpuMillis: 500, pids: 32, scratchMiB: 32 }
  await sandbox.create(randomUUID(), limits)
  assert.equal(created!.HostConfig.NetworkMode, id)
  assert.deepEqual(created!.HostConfig.Dns, ["1.1.1.1"])
  assert.deepEqual(created!.HostConfig.CapAdd, ["SETUID", "SETGID"])
  assert.deepEqual(created!.HostConfig.Mounts, [{ Type: "bind", Source: resolver.path, Target: "/etc/resolv.conf", ReadOnly: true }])
  for (const change of [{ Driver: "host" }, { Id: "c".repeat(64) }, { Scope: "swarm" }]) {
    network = { Id: id, Driver: "bridge", Scope: "local", ...change }
    created = undefined
    await assert.rejects(sandbox.create(randomUUID(), limits), /bridge/)
    assert.equal(created, undefined)
  }
  for (const invalid of [{ id: "host", dns: ["1.1.1.1"] }, { id, dns: [] }, { id, dns: ["resolver.example"] }]) {
    assert.throws(() => new DockerSandbox({ ...options, network: { ...invalid, resolver: resolver.path } }), /network/)
  }
  network = { Id: id, Driver: "bridge", Scope: "local" }
  chmodSync(resolver.path, 0o644)
  writeFileSync(resolver.path, "nameserver 8.8.8.8\noptions timeout:2 attempts:2\n")
  chmodSync(resolver.path, 0o444)
  await assert.rejects(sandbox.create(randomUUID(), limits), /resolver/)
  assert.equal(created, undefined, "changed resolver is rejected before Docker creation")
})

test("resolver artifacts publish atomically, reject corruption and never mount symlinks or writable files", async t => {
  const directory = mkdtempSync(join(tmpdir(), "berry-resolver-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const dns = ["1.1.1.1", "1.0.0.1"]
  const resolver = new DockerResolver(directory, dns)
  const umask = process.umask(0o077)
  try { await Promise.all([resolver.prepare(), resolver.prepare()]) }
  finally { process.umask(umask) }
  assert.equal(statSync(resolver.path).mode & 0o777, 0o444, "the capsule UID can read public configuration despite the host umask")
  assert.equal(readFileSync(resolver.path, "utf8"), "nameserver 1.1.1.1\nnameserver 1.0.0.1\noptions timeout:2 attempts:2\n")
  const alias = join(directory, "alias")
  symlinkSync(resolver.path, alias)
  await assert.rejects(DockerResolver.verify(alias, dns), /canonical/)
  chmodSync(resolver.path, 0o644)
  await assert.rejects(DockerResolver.verify(resolver.path, dns), /immutable/)
  writeFileSync(resolver.path, "unrelated host data")
  chmodSync(resolver.path, 0o444)
  await assert.rejects(resolver.prepare(), /resolver/)
  assert.equal(readFileSync(resolver.path, "utf8"), "unrelated host data", "existing content is never overwritten")
  assert.throws(() => new DockerResolver("relative", dns))
  assert.throws(() => new DockerResolver(directory, ["1.1.1.1\nsearch private"]))
})
