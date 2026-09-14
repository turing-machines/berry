import assert from "node:assert/strict"
import { mkdtemp, mkdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { FileSystem } from "../adapters/computer/file-system.ts"
import { RuntimeUsage } from "../adapters/resources/runtime-usage.ts"
import { FileIo } from "../adapters/resources/file-io.ts"

// Workspace I/O only: independent adapters share one event loop. No model,
// graph, browser or tenant directory participates in this capacity fixture.
const [countText = "8", turnsText = "8", sizeText = "8", admission = "shared", extra] = process.argv.slice(2)
const count = Number(countText), turns = Number(turnsText), mib = Number(sizeText)
assert.ok(!extra && ["shared", "separate"].includes(admission) && Number.isInteger(count) && count >= 1 && count <= 16
  && Number.isInteger(turns) && turns >= 1 && turns <= 32
  && Number.isInteger(mib) && mib >= 1 && mib <= 16,
"Usage: runtime-file-io.ts [1..16 workspaces] [1..32 turns] [1..16 MiB/file] [shared|separate admission]")
const io = new FileIo()
const root = await mkdtemp(join(tmpdir(), "berry-file-io-"))
const usage = new RuntimeUsage()
const latencies: number[] = [], probes: number[] = []
const samples: ReturnType<RuntimeUsage["sample"]>[] = []
const payload = new Uint8Array(mib * 1024 * 1024).fill(73)
const started = performance.now()
let timer: ReturnType<typeof setInterval> | undefined
let probing: Promise<void> | undefined
let probeFailure: unknown
let missedProbes = 0
const distribution = (values: number[]) => {
  values.sort((a, b) => a - b)
  const at = (quantile: number) => values[Math.max(0, Math.ceil(values.length * quantile) - 1)] ?? null
  return { count: values.length, p50: at(0.5), p95: at(0.95), p99: at(0.99), max: at(1) }
}
try {
  const files = await Promise.all(Array.from({ length: count }, async (_, index) => {
    const directory = join(root, String(index))
    await mkdir(directory)
    return new FileSystem({ root: directory, ...(admission === "shared" ? { io } : {}) })
  }))
  const probe = new FileSystem({ root, ...(admission === "shared" ? { io } : {}) })
  await probe.write("probe", { kind: "file", size: 0, read: () => new Uint8Array() })
  // Do not accumulate a second load queue if the probe itself is delayed.
  timer = setInterval(() => {
    if (probing) { missedProbes++; return }
    const began = performance.now()
    probing = probe.stat("probe").then(value => {
      assert.ok(value)
      probes.push(performance.now() - began)
    }).catch(error => { probeFailure = error }).finally(() => { probing = undefined })
  }, 10)
  const results = await Promise.allSettled(files.map(async adapter => {
    for (let turn = 0; turn < turns; turn++) {
      const began = performance.now()
      await adapter.write("payload", { kind: "file", size: payload.length, read: () => payload })
      const file = await adapter.read("payload")
      assert.ok(file?.kind === "file")
      const bytes = await file.read()
      assert.equal(Buffer.compare(bytes, payload), 0)
      latencies.push(performance.now() - began)
      samples.push(usage.sample())
    }
  }))
  for (const result of results) if (result.status === "rejected") throw result.reason
  clearInterval(timer)
  await probing
  if (probeFailure !== undefined) throw probeFailure
  samples.push(usage.sample())
  console.log(JSON.stringify({ at: new Date().toISOString(), node: process.version,
    platform: process.platform, count, turns, admission, fileBytes: payload.length,
    totalReadBytes: count * turns * payload.length, totalWrittenBytes: count * turns * payload.length,
    elapsedMs: performance.now() - started, operationMs: distribution(latencies),
    probeMs: distribution(probes), missedProbes,
    peakSampledRssBytes: Math.max(...samples.map(value => value.rssBytes)),
    peakSampledExternalBytes: Math.max(...samples.map(value => value.externalBytes)),
    samples,
  }, null, 2))
} finally {
  clearInterval(timer)
  await probing
  usage.close()
  await rm(root, { recursive: true, force: true })
}
