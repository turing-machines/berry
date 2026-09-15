import assert from "node:assert/strict"
import test from "node:test"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { LinuxWriterLocks } from "../adapters/storage/linux-writer-lock.ts"
import { WRITER_LOCK_FILE } from "../adapters/storage/writer-lock.ts"

test("per-directory writer locks exclude both same-process and external writers", { skip: process.platform !== "linux", timeout: 10_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "berry-writer-")), locks = new LinuxWriterLocks()
  t.after(() => rm(root, { recursive: true, force: true }))
  const a = await locks.acquire(join(root, "alice")), b = await locks.acquire(join(root, "bob"))
  t.after(async () => { await a.close(); await b.close() })
  await assert.rejects(locks.acquire(join(root, "alice")), /already held/)
  const probe = spawn("/usr/bin/flock", ["--exclusive", "--nonblock", "--conflict-exit-code", "75", join(root, "alice", WRITER_LOCK_FILE), "/usr/bin/true"])
  assert.equal((await once(probe, "exit"))[0], 75)
  await a.close()
  const next = await locks.acquire(join(root, "alice"))
  await next.close()
  await assert.rejects(locks.acquire(join(root, "bob")), /already held/)
})

test("OS releases a writer killed without cleanup", { skip: process.platform !== "linux", timeout: 10_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "berry-writer-crash-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
    import { LinuxWriterLocks } from ${JSON.stringify(new URL("../adapters/storage/linux-writer-lock.ts", import.meta.url).href)}
    const writer = await new LinuxWriterLocks().acquire(process.argv[1])
    process.stdout.write("ready")
    setInterval(() => { void writer }, 1000)
  `, root], { stdio: ["ignore", "pipe", "pipe"] })
  t.after(() => { child.kill("SIGKILL") })
  const exited = once(child, "exit")
  await once(child.stdout!, "data")
  await assert.rejects(new LinuxWriterLocks().acquire(root), /already held/)
  child.kill("SIGKILL")
  await exited
  const next = await new LinuxWriterLocks().acquire(root)
  await next.close()
})

test("writer refuses lock symlinks and pre-cancelled acquisition", { skip: process.platform !== "linux" }, async t => {
  const root = await mkdtemp(join(tmpdir(), "berry-writer-path-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  await writeFile(join(root, "other"), "")
  await symlink(join(root, "other"), join(root, WRITER_LOCK_FILE))
  await assert.rejects(new LinuxWriterLocks().acquire(root), /ELOOP/)
  await assert.rejects(new LinuxWriterLocks().acquire(join(root, "cancelled"), AbortSignal.abort()))
})
