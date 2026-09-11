import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import test from "node:test"
import { DockerSandbox, sandboxName } from "../public.ts"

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
  const exited = once(guard, "exit", { signal: AbortSignal.timeout(5000) })
  guard.stdin.end()
  await exited
  assert.equal(await sandbox.running(id), false)
  await sandbox.stop(id)
})
