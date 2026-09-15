import assert from "node:assert/strict"
import test from "node:test"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { processTree } from "../scripts/stress-process-tree.ts"

test("tree telemetry includes descendants and keeps an absent process unknown", { skip: process.platform !== "linux", timeout: 5000 }, async t => {
  const child = spawn(process.execPath, ["-e", "process.send('ready');setInterval(()=>{},1000)"], { stdio: ["ignore", "ignore", "ignore", "ipc"] })
  t.after(() => { child.kill() })
  await once(child, "message")
  const tree = await processTree(process.pid)
  for (const pid of [process.pid, child.pid]) {
    const row = tree.rows.find(row => row.pid === pid)
    assert.ok(row && row.pssKiB !== null && row.pssKiB > 0 && row.descriptors !== null && row.descriptors > 0)
  }
  const exited = once(child, "exit")
  child.kill()
  await exited
  const absent = await processTree(child.pid!)
  assert.equal(absent.partial, true)
  assert.equal(absent.rows[0]!.pssKiB, null)
})
