import assert from "node:assert/strict"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { setTimeout as delay } from "node:timers/promises"
import { RuntimeExecutor } from "../adapters/transport/runtime-executor.ts"
import { parseJson } from "../utils/parse-json.cjs"

// Usage: runtime-executor-bench.ts [cohort] [machines] [rounds] [noisy]
// BENCH_NODE_ARGS adds executor Node flags such as `--cpu-prof --cpu-prof-dir=DIR`.
// `noisy` machines send four times as many inputs, each carrying 48 KiB of text,
// so their compilation and publication work competes with their quiet neighbors'
// short chat turns and idle state reads inside the same executor processes.
const [cohortText = "1", machinesText = "8", roundsText = "8", noisyText = "0"] = process.argv.slice(2)
const cohort = Number(cohortText), machines = Number(machinesText), rounds = Number(roundsText), noisy = Number(noisyText)
assert.ok(process.platform === "linux" && [cohort, machines, rounds].every(n => Number.isInteger(n) && n > 0 && n <= 32) && machines % cohort === 0
  && Number.isInteger(noisy) && noisy >= 0 && noisy < machines,
  "Usage: runtime-executor-bench.ts [cohort] [machines divisible by cohort] [rounds] [noisy machines < machines], Linux only")
const root = await mkdtemp(join(tmpdir(), "berry-executor-bench-"))
const executors: RuntimeExecutor[] = []
const reading = { quiet: [] as number[], noisy: [] as number[] }, idle: number[] = []
const percentile = (values: number[], p: number): number => Number([...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * p))]!.toFixed(2))
const summary = (values: number[]) => values.length ? { n: values.length, p50: percentile(values, .5), p95: percentile(values, .95), p99: percentile(values, .99), max: percentile(values, 1) } : null
const wall = AbortSignal.timeout(180_000)
const noise = "x".repeat(48 * 1024)
try {
  const began = performance.now()
  const mounts = Array.from({ length: machines }, (_, index) => {
    if (index % cohort === 0) executors.push(new RuntimeExecutor({ command: process.execPath,
      args: [`--max-old-space-size=${192 * cohort}`, ...(process.env.BENCH_NODE_ARGS ?? "").split(/\s+/).filter(Boolean), new URL("./runtime-executor-fixture.ts", import.meta.url).pathname],
      capacity: { resident: cohort, starting: cohort }, environment: { PATH: "/usr/bin:/bin" },
    }))
    const id = `machine-${index}`
    return { id, mount: executors.at(-1)!.mount({ machine: id, revision: "1", incarnation: randomUUID() }, { root, id }, async () => null) }
  })
  const endpoints = await Promise.all(mounts.map(async ({ id, mount }, index) => ({ id, noisy: index < noisy, url: `http://127.0.0.1:${(await mount.ready as { port: number }).port}` })))
  const startupMs = performance.now() - began
  const state = async (endpoint: { id: string; url: string }, samples: number[]) => {
    const began = performance.now()
    const response = await fetch(endpoint.url + "/state", { headers: { authorization: `Bearer ${endpoint.id}` }, signal: wall })
    assert.equal(response.status, 200)
    const value = parseJson(await response.text(), { repair: false }) as { busy: boolean; head: string }
    samples.push(performance.now() - began)
    return value
  }
  const work = performance.now()
  const finished = { quiet: 0, noisy: 0 }
  await Promise.all(endpoints.map(async endpoint => {
    const lane = endpoint.noisy ? "noisy" : "quiet"
    const turns = endpoint.noisy ? rounds * 4 : rounds
    for (let round = 0; round < turns; round++) {
      const response = await fetch(endpoint.url + "/send", { method: "POST", headers: { authorization: `Bearer ${endpoint.id}`, "content-type": "application/json" },
        body: JSON.stringify({ content: [{ kind: "text", text: endpoint.noisy ? `Task ${round} for ${endpoint.id}. ${noise}` : `Task ${round} for ${endpoint.id}.` }] }), signal: wall })
      assert.equal(response.status, 202)
      await response.arrayBuffer()
      while ((await state(endpoint, reading[lane])).busy) await delay(10, undefined, { signal: wall })
    }
    const feed = await (await fetch(endpoint.url + "/compile", { headers: { authorization: `Bearer ${endpoint.id}` }, signal: wall })).text()
    assert.ok(feed.includes(`answer-${endpoint.id}`))
    finished[lane] = Math.max(finished[lane], performance.now() - work)
  }))
  const workMs = performance.now() - work
  await Promise.all(endpoints.map(async endpoint => { for (let n = 0; n < 20; n++) await state(endpoint, idle) }))
  const observations = await Promise.all(executors.map(async executor => {
    const text = await readFile(`/proc/${executor.pid}/smaps_rollup`, "utf8")
    return { pid: executor.pid, pssKiB: Number(/^Pss:\s+(\d+)/m.exec(text)![1]), rssKiB: Number(/^Rss:\s+(\d+)/m.exec(text)![1]), usage: await executor.sample() }
  }))
  console.log(JSON.stringify({ date: new Date().toISOString(), node: process.version, cohort, machines, rounds, noisy, totalHeapLimitMiB: 192 * machines,
    startupMs: Math.round(startupMs), workMs: Math.round(workMs), quietWorkMs: Math.round(finished.quiet), ...(noisy ? { noisyWorkMs: Math.round(finished.noisy) } : {}),
    activeStateMs: summary([...reading.quiet, ...reading.noisy]), ...(noisy ? { quietActiveStateMs: summary(reading.quiet), noisyActiveStateMs: summary(reading.noisy) } : {}), idleStateMs: summary(idle),
    executorPssKiB: observations.reduce((sum, item) => sum + item.pssKiB, 0), executors: observations,
    scope: "Local synthetic model (25 ms); real HTTP, public executor/pool, disk publication; noisy machines carry 48 KiB inputs; excludes Docker, browser, voice and parent memory.",
  }))
} finally { await Promise.all(executors.map(executor => executor.close())); await rm(root, { recursive: true, force: true }) }
