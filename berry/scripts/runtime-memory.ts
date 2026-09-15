import assert from "node:assert/strict"
import { fork, type ChildProcess } from "node:child_process"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads"
import { parseJson } from "../utils/parse-json.cjs"
import { RuntimeUsage, type RuntimeObservation } from "../adapters/resources/runtime-usage.ts"

type Group = { root: string; count: number; turns: number }
type Observation = { pid: number; machines: number; ms: number; heapUsed: number; identities: string[]; usage: RuntimeObservation }

// Compare stock compositions; only the physical executor changes. No paid
// provider, browser, network request, user directory or tenant shell is used.
async function group(options: Group): Promise<Observation> {
  const usage = new RuntimeUsage()
  const { Composition, ModelCatalog, FileSystem, FileIo } = await import("../public.ts")
  const io = new FileIo()
  const catalog = ModelCatalog.fromText("providers: { fixture: { protocol: openai, auth_env: UNUSED } }\nmodels: { fixture: { provider: fixture, wire: fixture, max_output: 128 } }")
  const runtimes: InstanceType<typeof Composition>[] = []
  const began = performance.now()
  try {
    for (let index = 0; index < options.count; index++) {
      const workspace = join(options.root, String(index), "workspace")
      const runtime = new Composition({ catalog,
        environment: { BERRY_DIR: join(options.root, String(index), "state"), BERRY_WORKSPACE: workspace, BERRY_MODEL: "fixture", BERRY_WEB: "off", LOG: "off" },
        files: new FileSystem({ root: workspace, create: true, io }),
        computer: { spawn: async () => { throw new Error("Capacity fixtures cannot launch tenant commands") } },
        models: { create: () => ({ generate: async () => ({ items: [{ kind: "text", text: "Fixture result. ".repeat(32) }], finishReason: "stop" }) }) },
      })
  await runtime.ready
      runtimes.push(runtime)
      await runtime.ready
    }
    await Promise.all(runtimes.map(async (runtime, index) => {
      for (let turn = 0; turn < options.turns; turn++) {
        await runtime.world.input([{ kind: "text", text: `Machine ${index}, turn ${turn}: ` + "Synthetic memory observation. ".repeat(64) }])
      }
    }))
    await delay(2000)
    const value = { pid: process.pid, machines: options.count, ms: Math.round(performance.now() - began), heapUsed: process.memoryUsage().heapUsed, identities: runtimes.map(runtime => runtime.identity), usage: usage.sample() }
    const stopped = new Promise<void>(resolve => {
      if (parentPort) parentPort.once("message", () => resolve())
      else process.once("message", () => resolve())
    })
    if (parentPort) parentPort.postMessage(value)
    else process.send!(value)
    await stopped
    return value
  } finally { usage.close(); await Promise.all(runtimes.map(runtime => runtime.shutdown())) }
}

if (!isMainThread || process.argv[2] === "child") {
  const options = (!isMainThread ? workerData : parseJson(process.argv[3]!, { repair: false })) as Group
  try { await group(options) }
  finally { parentPort?.close(); if (process.connected) process.disconnect() }
} else {
  const [mode, countText = "8", turnsText = "12", extra] = process.argv.slice(2)
  const count = Number(countText), turns = Number(turnsText)
  assert.ok(["processes", "pooled", "threads"].includes(mode ?? "") && Number.isInteger(count) && count >= 1 && count <= 32 && Number.isInteger(turns) && turns >= 0 && turns <= 100 && !extra,
    "Usage: runtime-memory.ts processes|pooled|threads [1..32 machines] [0..100 turns]")
  const root = await mkdtemp(join(tmpdir(), "berry-runtime-memory-"))
  const children: { worker: Worker | ChildProcess; done: Promise<void> }[] = []
  const began = performance.now()
  let timeout: ReturnType<typeof setTimeout> | undefined
  try {
    const ready: Promise<Observation>[] = []
    const size = mode === "pooled" ? 4 : 1
    for (let offset = 0; offset < count; offset += size) {
      const options = { root: join(root, String(offset)), count: Math.min(size, count - offset), turns }
      const worker = mode === "threads"
        ? new Worker(new URL(import.meta.url), { workerData: options, execArgv: [], env: {}, resourceLimits: { maxOldGenerationSizeMb: 192 } })
        : fork(new URL(import.meta.url), ["child", JSON.stringify(options)], { execArgv: [`--max-old-space-size=${192 * options.count}`], env: {}, silent: true })
      worker.stdout?.resume(); worker.stderr?.resume()
      const done = new Promise<void>(resolve => { worker.once("exit", () => resolve()); worker.once("error", () => resolve()) })
      children.push({ worker, done })
      ready.push(new Promise<Observation>((resolve, reject) => {
        worker.once("message", resolve)
        worker.once("error", reject)
        worker.once("exit", () => reject(new Error("Executor exited before its observation")))
      }))
    }
    const observations = await Promise.race([Promise.all(ready), new Promise<never>((_, reject) => {
      timeout = setTimeout(() => reject(new Error("Runtime memory benchmark exceeded 120 seconds")), 120_000)
    })])
    assert.equal(new Set(observations.flatMap(value => value.identities)).size, count, "each composition owns a distinct machine")
    const processes = await Promise.all([...new Set([process.pid, ...observations.map(value => value.pid)])].map(async pid => {
      let pssKiB: number | null = null, rssKiB: number | null = null
      try {
        const stat = await readFile(`/proc/${pid}/smaps_rollup`, "utf8")
        pssKiB = Number(/^Pss:\s+(\d+)/m.exec(stat)?.[1]); rssKiB = Number(/^Rss:\s+(\d+)/m.exec(stat)?.[1])
      } catch { /* PSS is a Linux observation; do not substitute summed RSS. */ }
      return { pid, pssKiB, rssKiB }
    }))
    console.log(JSON.stringify({ mode, count, turns, ms: Math.round(performance.now() - began), node: process.version,
      heapUsed: observations.reduce((sum, value) => sum + value.heapUsed, 0), processes,
      pssKiB: processes.every(value => value.pssKiB !== null) ? processes.reduce((sum, value) => sum + value.pssKiB!, 0) : null,
      groupMs: observations.map(value => value.ms), executors: observations.map(value => ({ machines: value.machines, ...value.usage })) }))
  } finally {
    clearTimeout(timeout)
    for (const { worker } of children) {
      if (worker instanceof Worker) worker.postMessage("stop")
      else if (worker.connected) worker.send("stop", () => {})
    }
    const kill = setTimeout(() => { for (const { worker } of children) { if (worker instanceof Worker) void worker.terminate(); else worker.kill("SIGKILL") } }, 10_000)
    await Promise.all(children.map(child => child.done))
    clearTimeout(kill)
    await rm(root, { recursive: true, force: true })
  }
}
