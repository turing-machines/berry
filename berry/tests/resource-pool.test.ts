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

test("kernel stall shares and quota throttling are observed only when the kernel exposes them", t => {
  const path = mkdtempSync(join(tmpdir(), "berry-resource-pressure-"))
  t.after(() => rmSync(path, { recursive: true, force: true }))
  writeFileSync(join(path, "memory.current"), "104857600\n")
  writeFileSync(join(path, "memory.max"), "8589934592\n")
  writeFileSync(join(path, "cpu.max"), "400000 100000\n")
  writeFileSync(join(path, "cpu.pressure"), "some avg10=12.50 avg60=3.00 avg300=1.00 total=284791260\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0\n")
  writeFileSync(join(path, "io.pressure"), "some avg10=0.75 avg60=0.10 avg300=0.00 total=100\nfull avg10=0.25 avg60=0.00 avg300=0.00 total=10\n")
  const pool = new LinuxResourcePool(path)
  // A partially exposed PSI set is reported as absent rather than invented as zero.
  assert.equal(pool.observe().pressure, undefined)
  writeFileSync(join(path, "memory.pressure"), "some avg10=4.00 avg60=1.00 avg300=0.00 total=5\nfull avg10=1.50 avg60=0.00 avg300=0.00 total=1\n")
  assert.deepEqual(pool.observe().pressure, { cpuSomeAvg10: 12.5, memorySomeAvg10: 4, memoryFullAvg10: 1.5, ioSomeAvg10: 0.75 })
  assert.equal(pool.observe().throttling, undefined)
  writeFileSync(join(path, "cpu.stat"), "usage_usec 73235788000\nuser_usec 58403396000\nsystem_usec 14832392000\nnr_periods 5000\nnr_throttled 12\nthrottled_usec 340000\nnr_bursts 0\nburst_usec 0\n")
  assert.deepEqual(pool.observe().throttling, { periods: 5000, throttledPeriods: 12, throttledUsec: 340000 })
  writeFileSync(join(path, "cpu.pressure"), "some avg10=abc avg60=0.00 avg300=0.00 total=0\n")
  assert.throws(() => pool.observe(), /some pressure/)
  writeFileSync(join(path, "cpu.pressure"), "some avg10=0.00 avg60=0.00 avg300=0.00 total=0\n")
  writeFileSync(join(path, "cpu.stat"), "usage_usec 1\n")
  assert.throws(() => pool.observe(), /nr_periods/)
})
