import assert from "node:assert/strict"
import test from "node:test"
import { mkdtempSync, writeFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { LinuxResourcePool } from "../adapters/resources/linux-resource-pool.ts"

test("resource pool observations require finite kernel bounds, not a configured container ceiling", t => {
  const path = mkdtempSync(join(tmpdir(), "berry-resource-pool-"))
  t.after(() => rmSync(path, { recursive: true, force: true }))
  writeFileSync(join(path, "memory.current"), "104857600\n")
  writeFileSync(join(path, "memory.max"), "8589934592\n")
  writeFileSync(join(path, "cpu.max"), "400000 100000\n")
  const pool = new LinuxResourcePool(path)
  assert.deepEqual(pool.observe(), { memoryBytes: 104857600, memoryLimitBytes: 8589934592, cpuMillis: 4000 })
  assert.equal(pool.contains(process.pid), false, "a readable directory does not establish process membership")
  writeFileSync(join(path, "memory.max"), "max\n")
  assert.throws(() => pool.observe(), /finite kernel limits/)
  writeFileSync(join(path, "memory.max"), "8589934592\n")
  writeFileSync(join(path, "cpu.max"), "max 100000\n")
  assert.throws(() => pool.observe(), /finite kernel limits/)
})
