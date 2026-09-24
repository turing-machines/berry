import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomUUID, randomBytes } from "node:crypto"
import { cpSync, existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { once } from "node:events"
import test from "node:test"
import { Composition, ModelCatalog, DockerSandbox, DockerResources, sandboxName, type ComputerProcess, type Model } from "../public.ts"

test("standalone Docker sandbox runs without Cloud and ends execution when its owner closes", async t => {
  const endpoint = new URL(process.env.DOCKER_HOST ?? execFileSync("docker", ["context", "inspect", "--format", "{{.Endpoints.docker.Host}}"], { encoding: "utf8", timeout: 5000 }).trim())
  assert.equal(endpoint.protocol, "unix:", "this adapter requires an explicit local Unix Docker socket")
  const docker = (args: string[]) => execFileSync("docker", ["--host", endpoint.href, ...args], { encoding: "utf8", timeout: 5000 })
  const image = docker(["image", "inspect", "node:24-slim", "--format", "{{.Id}}"] ).trim()
  const sandbox = new DockerSandbox({ socket: endpoint.pathname, image, runtime: "runc", command: ["node", "-e", "setInterval(()=>{},1000)"] })
  const id = randomUUID()
  t.after(() => sandbox.stop(id))
  await sandbox.ready()
  await sandbox.create(id, { memoryMiB: 256, cpuMillis: 500, pids: 32, scratchMiB: 32 })
  const guard = await sandbox.start(id)
  t.after(() => { guard.stdin.end(); guard.kill("SIGTERM") })
  guard.stdin.write(`renew ${Date.now() + 15_000}\n`)
  assert.equal(await sandbox.running(id), true)
  const info = (await sandbox.control.call("GET", `/containers/${sandboxName(id)}/json`)).data as { Config: { Labels: Record<string, string> }; HostConfig: { Runtime: string; NetworkMode: string; ReadonlyRootfs: boolean } }
  assert.deepEqual(info.Config.Labels, { "berry.sandbox": id }, "the adapter has no account, machine or placement vocabulary")
  assert.equal(info.HostConfig.Runtime, "runc")
  assert.equal(info.HostConfig.NetworkMode, "none")
  assert.equal(info.HostConfig.ReadonlyRootfs, true)
  const probe = JSON.parse(docker(["exec", "--user", "65534:65534", sandboxName(id), "node", "-e", `
    const fs=require('fs');
    fs.writeFileSync('/workspace/demo.txt','local Docker adapter');
    let control=false; try{process.kill(1,0);control=true}catch{}
    console.log(JSON.stringify({uid:process.getuid(),text:fs.readFileSync('/workspace/demo.txt','utf8'),control,
      memory:fs.readFileSync('/sys/fs/cgroup/memory.max','utf8').trim(),
      pids:fs.readFileSync('/sys/fs/cgroup/pids.max','utf8').trim()}));
  `]))
  assert.equal(probe.uid, 65534)
  assert.equal(probe.text, "local Docker adapter")
  assert.equal(probe.control, false)
  assert.equal(probe.memory, "268435456")
  assert.equal(probe.pids, "32")
  const usage = await sandbox.usage(id)
  assert.ok(usage.memoryBytes > 0 && usage.memoryBytes < 256 * 1048576, "a light container uses less than its hard RAM ceiling")
  assert.ok(usage.cpuMilliseconds > 0)
  assert.ok(Math.abs(Date.now() - usage.observedAt.getTime()) < 10000)
  const exited = once(guard, "exit", { signal: AbortSignal.timeout(5000) })
  guard.stdin.end()
  await exited
  assert.equal(await sandbox.running(id), false)
  await sandbox.stop(id)
  await assert.rejects(sandbox.usage(id), /observation unavailable/)
})

test("Docker resource pair reuses local adapters for files, stdin, exit, reattachment and cancellation", async t => {
  const endpoint = new URL(process.env.DOCKER_HOST ?? execFileSync("docker", ["context", "inspect", "--format", "{{.Endpoints.docker.Host}}"], { encoding: "utf8", timeout: 5000 }).trim())
  assert.equal(endpoint.protocol, "unix:")
  const docker = (args: string[], timeout = 5000) => execFileSync("docker", ["--host", endpoint.href, ...args], { encoding: "utf8", timeout, stdio: ["ignore", "pipe", "pipe"] })
  const directory = mkdtempSync(join(tmpdir(), "berry-docker-image-"))
  const tag = `berry-bridge-test:${randomUUID()}`
  t.after(() => { rmSync(directory, { recursive: true, force: true }); docker(["image", "rm", "--force", tag]) })
  mkdirSync(join(directory, "app", "adapters"), { recursive: true })
  cpSync(new URL("../dist/adapters", import.meta.url), join(directory, "app", "adapters"), { recursive: true })
  cpSync(new URL("../dist/utils", import.meta.url), join(directory, "app", "utils"), { recursive: true })
  cpSync(new URL("../node_modules/jsonrepair", import.meta.url), join(directory, "app", "node_modules", "jsonrepair"), { recursive: true })
  writeFileSync(join(directory, "app", "slow-bridge.mjs"), 'await new Promise(resolve => setTimeout(resolve, 750)); await import("./adapters/computer/docker/docker-bridge.js")\n')
  writeFileSync(join(directory, "app", "package.json"), '{"type":"module"}')
  docker(["image", "inspect", "node:24-slim"])
  writeFileSync(join(directory, "Dockerfile"), "FROM node:24-slim\nCOPY app /opt/berry\n")
  docker(["build", "--network=none", "--tag", tag, directory], 60_000)
  const image = docker(["image", "inspect", tag, "--format", "{{.Id}}"] ).trim()
  const sandbox = new DockerSandbox({ socket: endpoint.pathname, image, runtime: "runc", command: ["node", "-e", "setInterval(()=>{},1000)"] })
  const id = randomUUID()
  t.after(() => sandbox.stop(id))
  await sandbox.ready()
  await sandbox.create(id, { memoryMiB: 512, cpuMillis: 1000, pids: 64, scratchMiB: 64 })
  const guard = await sandbox.start(id)
  const timer = setInterval(() => guard.stdin.write(`renew ${Date.now() + 15_000}\n`), 3000)
  t.after(() => { clearInterval(timer); guard.stdin.end(); guard.kill("SIGTERM") })
  const lifetime = new AbortController()
  const resources = await DockerResources.open(sandbox, id, "/opt/berry/adapters/computer/docker/docker-bridge.js", lifetime.signal)
  // The container surveys itself as its lines run, as the unprivileged user on a read-only root.
  assert.match(resources.description, /^Bash with pipefail inside the Linux container\. Use \$NAME for environment variables and Bash syntax\. This computer, as surveyed when this machine was born: Lines run as nobody \(uid 65534\), not root and without sudo, and \/usr is read-only: apt-get and installs into the system are refused\. .*node v24\./)
  const request = () => `${randomBytes(32).toString("hex")}:0`
  const launch = (command: string, signal = lifetime.signal) => resources.spawn({ request: request(), command }, signal)
  const output = async (process: ComputerProcess) => {
    let text = ""
    let exit
    for await (const event of process.events()) { if (event.kind === "stdout") text += Buffer.from(event.bytes).toString(); if (event.kind === "exit") exit = event }
    process.release()
    return { text, exit }
  }
  const bytes = Buffer.from("file tool bytes")
  await resources.files.write("/workspace/input.txt", { kind: "file", size: bytes.length, read: () => bytes })
  const latency = { cold: [] as number[], warm: [] as number[] }
  for (let index = 0; index < 12; index++) {
    const freshLifetime = new AbortController()
    const began = performance.now()
    try {
      const fresh = await DockerResources.open(sandbox, id, "/opt/berry/adapters/computer/docker/docker-bridge.js", freshLifetime.signal)
      assert.equal((await fresh.files.read("/workspace/input.txt"))?.kind, "file")
      latency.cold.push(performance.now() - began)
    } finally { freshLifetime.abort() }
    const warm = performance.now()
    assert.equal((await resources.files.read("/workspace/input.txt"))?.kind, "file")
    latency.warm.push(performance.now() - warm)
  }
  t.diagnostic(JSON.stringify({ fileReadLatencyMs: latency }))
  // A slow capsule must not stall the shared executor's timers or another resource port.
  const slowLifetime = new AbortController()
  const slow = await DockerResources.open(sandbox, id, "/opt/berry/slow-bridge.mjs", slowLifetime.signal)
  let ticks = 0
  let completed = false
  const heartbeat = setInterval(() => { ticks++ }, 10)
  const reading = Promise.resolve(slow.files.read("/workspace/input.txt")).then(value => { completed = true; return value })
  try {
    assert.equal((await resources.files.read("/workspace/input.txt"))?.kind, "file")
    assert.equal(completed, false, "an unrelated file read completes while the slow port is waiting")
    assert.equal((await reading)?.kind, "file")
    assert.ok(ticks >= 5, "physical I/O leaves the event loop available")
    const pending = Promise.resolve(slow.files.read("/workspace/input.txt"))
    slowLifetime.abort()
    await assert.rejects(pending, /abort/i)
  } finally { clearInterval(heartbeat); slowLifetime.abort(); await reading.catch(() => {}) }
  const reader = await launch("cat /workspace/input.txt; printf ' changed' >> /workspace/input.txt")
  await reader.close()
  assert.equal((await output(reader)).text, "file tool bytes")
  const file = await resources.files.read("/workspace/input.txt")
  assert.ok(file?.kind === "file")
  assert.equal(Buffer.from(await file.read()).toString(), "file tool bytes changed")
  assert.ok((await resources.files.survey!(100)).files.some(file => file.path === "input.txt"))
  const echo = await launch("cat")
  assert.equal(await echo.write(Buffer.from("stdin works\n")), 12)
  await echo.close()
  const echoed = await output(echo)
  assert.equal(echoed.text, "stdin works\n")
  assert.equal(echoed.exit?.code, 0)
  const failed = await launch("false | true")
  await failed.close()
  assert.equal((await output(failed)).exit?.code, 1, "pipefail comes from HostComputer")
  const blocked = await launch("sleep 20")
  const writing = blocked.write(new Uint8Array(1_048_576)).then(() => {}, () => {})
  await blocked.stop()
  await writing
  await output(blocked)
  const original = { request: request(), command: "printf once >> /workspace/count; sleep 20" }
  const detached = await resources.spawn(original, lifetime.signal)
  await detached.close()
  assert.ok(await detached.status?.(), "liveness is observed inside the container")
  detached.release()
  const reopened = await DockerResources.open(sandbox, id, "/opt/berry/adapters/computer/docker/docker-bridge.js", lifetime.signal)
  assert.ok((await reopened.attached()).includes(original.request), "a new runtime can discover surviving processes")
  const attached = await reopened.attach(original.request, lifetime.signal)
  assert.ok(attached)
  assert.equal(attached.attached, true)
  await assert.rejects(attached.write(Buffer.from("x")))
  await attached.stop()
  await output(attached)
  const count = await resources.files.read("/workspace/count")
  assert.ok(count?.kind === "file")
  assert.equal(Buffer.from(await count.read()).toString(), "once")
  const replay = await resources.spawn({ command: original.command, request: original.request }, lifetime.signal)
  assert.equal(replay.attached, true, "reordered launch keys still identify the original effect")
  await output(replay)
  assert.equal(Buffer.from(await (await resources.files.read("/workspace/count") as { read(): Uint8Array | Promise<Uint8Array> }).read()).toString(), "once")
  await assert.rejects(resources.spawn({ ...original, command: "echo different" }, lifetime.signal), /different launch/)
  assert.equal(await sandbox.running(id), true, "a refused launch cannot stop another command's capsule")
  assert.equal(await resources.attach(request(), lifetime.signal), undefined)
  const cancel = new AbortController()
  const running = await launch("sleep 20", cancel.signal)
  cancel.abort()
  await output(running)
  assert.equal(await sandbox.running(id), true, "releasing a confirmed cancelled command preserves the capsule")

  // Exercise the same stock machine tools used by Desktop, with only the resource pair replaced.
  const environment = { BERRY_DIR: join(directory, "state"), BERRY_WORKSPACE: join(directory, "must-not-exist"), BERRY_MODEL: "fixture", LOG: "off" }
  const catalog = ModelCatalog.fromText("providers:\n  fixture:\n    protocol: openai\n    auth_env: UNUSED_FIXTURE_KEY\nmodels:\n  fixture:\n    provider: fixture\n    wire: fixture\n    max_output: 128\n")
  let step = 0
  const model: Model = { generate: async context => {
    for (const message of context.messages.slice(-2)) for (const part of message.content) {
      if (part.kind === "text" && /"error"\s*:/.test(part.text)) t.diagnostic(`step ${step} receipt: ${part.text.slice(-1200)}`)
    }
    const call = (tool: string, args: Record<string, string>) => ({ items: [{ kind: "call" as const, tool, arguments: args }], finishReason: "tool" as const })
    switch (step++) {
      case 0: return call("write_file", { path: "/workspace/report.txt", text: "tool content" })
      case 1: return call("exec", { command: "printf ' changed inside Docker' >> /workspace/report.txt" })
      case 2: return call("read_file", { path: "/workspace/report.txt" })
      default:
        if (!/tool content changed inside Docker/.test(JSON.stringify(context.messages.slice(-4)))) {
          try { t.diagnostic(docker(["exec", sandboxName(id), "cat", "/sys/fs/cgroup/pids.events", "/sys/fs/cgroup/memory.events"])) }
          catch { t.diagnostic("capsule resource diagnostics unavailable") }
        }
        assert.match(JSON.stringify(context.messages.slice(-4)), /tool content changed inside Docker/)
        return { items: [{ kind: "text", text: "Docker resource pair verified" }], finishReason: "stop" }
    }
  } }
  const runtime = new Composition({ environment, catalog, models: { create: () => model }, computer: resources, files: resources.files })
  await runtime.ready
  try {
    await runtime.ready
    // The chat lists no work skill since 2026-09-20, work being a task's: a deployment that works on the root line
    // reads the skill by its prelude, as the benches do.
    await runtime.prelude([{ skill: "computer-work" }])
    await runtime.world.input([{ kind: "text", text: "Write, change and read one file" }])
    assert.equal(step, 4)
    assert.equal(existsSync(environment.BERRY_WORKSPACE), false, "no fallback host workspace")
    const generation = runtime.generation
    const detached = await launch("printf secret > /tmp/reset-secret; setsid sleep 120 >/dev/null 2>&1 &")
    await detached.close()
    await output(detached)
    await runtime.reset()
    assert.notEqual(runtime.generation, generation)
    assert.equal(await resources.files.read("/workspace/report.txt"), undefined)
    assert.equal(await resources.files.read("/tmp/reset-secret"), undefined)
    assert.equal(await resources.files.read("/tmp/berry-claims"), undefined)
    assert.equal(await sandbox.running(id), true, "reset preserves the guardian and placement lease")
    const after = await launch("printf 'fresh runtime'; ps -eo args | sed -n '/^sleep 120$/p'")
    await after.close()
    assert.equal((await output(after)).text, "fresh runtime")
  } finally { await runtime.shutdown() }
  lifetime.abort()
  await assert.rejects(async () => await resources.files.read("/workspace/input.txt"))
  await assert.rejects(launch("true"))
  await sandbox.stop(id)
})
