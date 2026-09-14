import assert from "node:assert/strict"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { Memory } from "../memory/memory.ts"
import { FileStorage, FileHead } from "../adapters/storage/file-storage.ts"
import { RuntimeUsage } from "../adapters/resources/runtime-usage.ts"
import type { MachineCheckpoint } from "../adapters/storage/machine-checkpoint.ts"

// An optional module URL permits a saved pre-change adapter to run against the
// same graph/value code and fixture. No live machine or provider is involved.
const [moduleUrl, extra] = process.argv.slice(2)
assert.ok(!extra, "Usage: runtime-checkpoint.ts [checkpoint adapter module URL]")
const adapter: { MachineCheckpoint: typeof MachineCheckpoint } = await import(moduleUrl ?? new URL("../adapters/storage/machine-checkpoint.ts", import.meta.url).href)
const root = await mkdtemp(join(tmpdir(), "berry-checkpoint-bench-"))
async function measure<T>(action: () => Promise<T>) {
  const usage = new RuntimeUsage()
  let last = performance.now(), maxTimerGapMs = 0, ticks = 0
  const timer = setInterval(() => { const now = performance.now(); maxTimerGapMs = Math.max(maxTimerGapMs, now - last); last = now; ticks++ }, 5)
  try {
    await delay(30)
    usage.sample()
    const start = performance.now()
    const result = await action()
    const ms = performance.now() - start
    await delay(30)
    return { result, ms, maxTimerGapMs, ticks, usage: usage.sample() }
  } finally { clearInterval(timer); usage.close() }
}
try {
  const state = join(root, "state"), workspace = join(root, "workspace")
  await mkdir(state); await mkdir(workspace)
  const memory = new Memory(new FileStorage(join(state, "blocks")))
  const data = new Uint8Array(128 * 1024).fill(61)
  let head = memory.append(data, [])
  for (let index = 1; index < 128; index++) head = memory.append(data, [head])
  assert.ok(new FileHead(state).compareExchange(undefined, head))
  await writeFile(join(workspace, "payload"), new Uint8Array(4 * 1024 * 1024).fill(23))
  const checkpoint = new adapter.MachineCheckpoint({ bytes: 64 * 1024 * 1024, entries: 1000 })
  const signal = AbortSignal.timeout(60_000)
  const capture = await measure(() => checkpoint.capture(state, workspace, join(root, "saved"), signal))
  const restore = await measure(() => checkpoint.restore(join(root, "saved"), capture.result.manifestHash, join(root, "restored"), signal))
  assert.deepEqual(restore.result, capture.result)
  assert.ok(new FileHead(join(root, "restored", "state")).read()?.equals(head))
  console.log(JSON.stringify({ at: new Date().toISOString(), node: process.version, platform: process.platform,
    adapter: moduleUrl ?? "current", graphBlocks: 128, graphDataBytes: data.length, workspaceBytes: 4 * 1024 * 1024,
    capture, restore,
  }, null, 2))
} finally { await rm(root, { recursive: true, force: true }) }
