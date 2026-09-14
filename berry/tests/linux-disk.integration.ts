import assert from "node:assert/strict"
import test from "node:test"
import { randomUUID } from "node:crypto"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, unlinkSync, openSync, closeSync, writeSync, fsyncSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { LinuxDiskPool } from "../adapters/resources/linux-disk.ts"
import { DockerSandbox, sandboxName } from "../adapters/computer/docker/docker-sandbox.ts"
import { DockerWorkspace } from "../adapters/computer/docker/docker-workspace.ts"
import { FileStorage, FileHead } from "../adapters/storage/file-storage.ts"
import { Memory } from "../memory/memory.ts"

test("one kernel-bounded disk isolates state, reserves bytes/inodes and preserves committed graph at ENOSPC", async t => {
  const socket = process.env.DOCKER_HOST ?? "unix:///var/run/docker.sock"
  const docker = (args: string[]) => execFileSync("docker", ["--host", socket, ...args], { encoding: "utf8", timeout: 20_000, stdio: ["ignore", "pipe", "pipe"] }).trim()
  const image = docker(["image", "inspect", "node:24-slim", "--format", "{{.Id}}"])
  const rootCommand = ["/usr/bin/docker", "--host", socket, "run", "--rm", "--interactive", "--privileged", "--pid=host", "--network=none", image,
    "nsenter", "--target", String(process.pid), "--mount", `--root=/proc/${process.pid}/root`, "--wd=/"]
  const root = mkdtempSync(join(tmpdir(), "berry-disk-test-"))
  const pool = new LinuxDiskPool(join(root, "pool"), [...rootCommand, "/usr/bin/python3"], process.getuid!(), 65534)
  const id = randomUUID(), execution = randomUUID(), bytes = 64 * 1048576
  let capacity = bytes
  const workspace = new DockerWorkspace(id, bytes, "workspace")
  const sandbox = new DockerSandbox({ socket: new URL(socket).pathname, image, runtime: "runc", command: ["node", "-e", "setInterval(()=>{},1000)"] })
  t.after(async () => {
    await sandbox.stop(execution)
    const volume = await sandbox.control.call("DELETE", `/volumes/${workspace.name}`)
    assert.ok([204, 404].includes(volume.status))
    await pool.detach(id)
    execFileSync(rootCommand[0]!, [...rootCommand.slice(1), "/usr/bin/rm", "-r", "--", root], { timeout: 5000, stdio: "pipe" })
  })
  const disk = await pool.prepare(id, bytes)
  assert.ok(statSync(join(root, "pool", id, "disk.ext4")).blocks * 512 >= bytes, "disk is backed by real reserved host blocks")
  assert.deepEqual(await pool.prepare(id, bytes), disk)
  mkdirSync(join(disk.state, "blocks"))
  const storage = new FileStorage(join(disk.state, "blocks"), { bytes: 1048576, inodes: 128 })
  const memory = new Memory(storage)
  const first = memory.append(Buffer.from("durable before exhaustion"), [])
  const heads = new FileHead(disk.state)
  assert.equal(heads.compareExchange(undefined, first), true)
  const created = await sandbox.control.call("POST", "/volumes/create", { Name: workspace.name, Driver: "local", Labels: { "berry.workspace": id },
    DriverOpts: { type: "ext4", device: disk.device, o: "rw,nosuid,nodev,usrquota" } })
  assert.equal(created.status, 201)
  await sandbox.ready()
  await sandbox.create(execution, { memoryMiB: 128, cpuMillis: 500, pids: 32, scratchMiB: 32 }, workspace)
  const guard = await sandbox.start(execution)
  const renew = () => guard.stdin.write(`renew ${Date.now() + 15000}\n`)
  renew()
  const timer = setInterval(renew, 5000)
  t.after(() => { clearInterval(timer); guard.stdin.end(); guard.kill("SIGTERM") })
  const guest = (program: string) => JSON.parse(docker(["exec", "--user", "65534:65534", sandboxName(execution), "node", "-e", program]))
  assert.deepEqual(guest(`const fs=require('fs');fs.writeFileSync('/workspace/kept.txt','kept');console.log(JSON.stringify(['/workspace/../state','/state',${JSON.stringify(disk.state)}].map(p=>fs.existsSync(p))))`), [false, false, false])
  const full = guest(`const fs=require('fs');const fd=fs.openSync('/workspace/fill','w');let code,bytes=0;
    try{for(let i=0;i<128;i++){bytes+=fs.writeSync(fd,Buffer.alloc(1048576,1))}fs.fsyncSync(fd)}catch(e){code=e.code}finally{fs.closeSync(fd)}
    console.log(JSON.stringify({code,bytes,kept:fs.readFileSync('/workspace/kept.txt','utf8')}))`)
  assert.equal(full.code, "ENOSPC")
  assert.ok(full.bytes < bytes)
  assert.equal(full.kept, "kept")
  const second = memory.append(Buffer.from("graph checkpoint survives guest byte exhaustion"), [first])
  assert.equal(heads.compareExchange(first, second), true)
  guest("require('fs').unlinkSync('/workspace/fill');console.log('{}')")
  const inodes = guest(`const fs=require('fs');fs.mkdirSync('/workspace/inodes');let count=0,errno;
    try{for(;count<100000;count++)fs.closeSync(fs.openSync('/workspace/inodes/'+count,'w'))}catch(e){errno=e.errno}
    console.log(JSON.stringify({count,errno}))`)
  assert.equal(inodes.errno, -122, "Linux EDQUOT, including libuv builds without its symbolic name")
  assert.ok(inodes.count <= disk.guestInodes)
  const third = memory.append(Buffer.from("graph checkpoint survives guest inode exhaustion"), [second])
  assert.equal(heads.compareExchange(second, third), true)
  guest("require('fs').rmSync('/workspace/inodes',{recursive:true});console.log('{}')")
  const fill = join(disk.state, "host-fill")
  const fd = openSync(fill, "w")
  try { assert.throws(() => { for (let i = 0; i < 128; i++) writeSync(fd, Buffer.alloc(1048576, 1)); fsyncSync(fd) }, { code: "ENOSPC" }) }
  finally { closeSync(fd) }
  assert.throws(() => memory.append(Buffer.alloc(1048576), []), /storage_capacity_exhausted/)
  const unguarded = new Memory(new FileStorage(join(disk.state, "blocks")))
  assert.throws(() => unguarded.append(Buffer.alloc(1048576, 2), []), { code: "ENOSPC" })
  assert.throws(() => heads.compareExchange(third, second), { code: "ENOSPC" })
  assert.equal(readdirSync(join(disk.state, "heads")).filter(name => name.startsWith(".writing-")).length, 0)
  assert.equal(readdirSync(join(disk.state, "blocks")).filter(name => name.startsWith(".writing-")).length, 0)
  assert.equal(new FileHead(disk.state).read()?.toString(), third.toString())
  assert.equal(Buffer.from(memory.get(first)!.data()).toString(), "durable before exhaustion")
  unlinkSync(fill)
  const fourth = memory.append(Buffer.from("continued after freeing owned scratch"), [third])
  assert.equal(heads.compareExchange(third, fourth), true)
  clearInterval(timer)
  guard.stdin.end()
  await sandbox.stop(execution)
  capacity = 128 * 1048576
  const grown = await pool.prepare(id, capacity)
  assert.equal(grown.bytes, capacity)
  assert.equal(readFileSync(join(grown.workspace, "kept.txt"), "utf8"), "kept")
  assert.equal(new FileHead(grown.state).read()?.toString(), fourth.toString())
  await assert.rejects(pool.prepare(id, bytes), /shrinking requires explicit migration/)
  assert.equal((await sandbox.control.call("DELETE", `/volumes/${workspace.name}`)).status, 204)
  await pool.detach(id)
  assert.equal((await pool.prepare(id, capacity)).id, id)
  assert.equal(new FileHead(grown.state).read()?.toString(), fourth.toString())
  await pool.destroy(id)
  await pool.destroy(id)
  await assert.rejects(pool.prepare(id, capacity), /retired/)
})
