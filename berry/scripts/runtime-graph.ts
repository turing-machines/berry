import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { Memory } from "../memory/memory.ts"
import { walk } from "../memory/graph.ts"
import { FileStorage } from "../adapters/storage/file-storage.ts"
import { VolatileStorage } from "../adapters/storage/volatile-storage.ts"
import { RuntimeUsage } from "../adapters/resources/runtime-usage.ts"

const [kind = "file", countText = "128", kibText = "256", roundsText = "4", extra] = process.argv.slice(2)
const count = Number(countText), kib = Number(kibText), rounds = Number(roundsText)
assert.ok(!extra && ["file", "volatile"].includes(kind) && Number.isInteger(count) && count >= 1 && count <= 512
  && Number.isInteger(kib) && kib >= 1 && kib <= 1024 && count * kib <= 128 * 1024
  && Number.isInteger(rounds) && rounds >= 1 && rounds <= 16,
"Usage: runtime-graph.ts file|volatile [1..512 blocks] [1..1024 KiB/block; total <=128 MiB] [1..16 walks]")
const root = await mkdtemp(join(tmpdir(), "berry-graph-bench-"))
const usage = new RuntimeUsage()
try {
  const storage = kind === "file" ? new FileStorage(root) : new VolatileStorage()
  let reads = 0, readBytes = 0, readMs = 0, writes = 0, writeMs = 0
  const memory = new Memory({
    read: address => {
      const start = performance.now()
      try { const bytes = storage.read(address); reads++; readBytes += bytes?.length ?? 0; return bytes }
      finally { readMs += performance.now() - start }
    },
    write: (address, bytes) => {
      const start = performance.now()
      try { writes++; storage.write(address, bytes) }
      finally { writeMs += performance.now() - start }
    },
  }, () => {}) // Include production's diagnostic observation path.
  const data = new Uint8Array(kib * 1024).fill(71)
  await delay(50)
  const start = performance.now()
  let head = memory.append(data, [])
  for (let index = 1; index < count; index++) head = memory.append(data, [head])
  const appendMs = performance.now() - start
  const passes: number[] = []
  for (let round = 0; round < rounds; round++) {
    const began = performance.now()
    let visited = 0, bytes = 0
    for (const block of walk(memory, head)) {
      assert.ok(memory.get(block.address))
      // These common projections must not change value identity or wire bytes.
      assert.ok(block.address.equals(block.address))
      bytes += block.bytes().length
      visited++
    }
    assert.equal(visited, count)
    assert.equal(bytes, count * (data.length + 4) + (count - 1) * 32)
    passes.push(performance.now() - began)
    await delay(25)
  }
  await delay(50)
  console.log(JSON.stringify({ at: new Date().toISOString(), node: process.version, platform: process.platform,
    kind, count, dataBytes: data.length, rounds, head: head.toString(), appendMs, walkMs: passes,
    reads, readBytes, readMs, writes, writeMs, usage: usage.sample(),
  }, null, 2))
} finally { usage.close(); await rm(root, { recursive: true, force: true }) }
