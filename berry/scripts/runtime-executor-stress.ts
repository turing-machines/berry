import assert from "node:assert/strict"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { setTimeout as delay } from "node:timers/promises"
import { RuntimeExecutor, type RuntimeMount } from "../adapters/transport/runtime-executor.ts"
import { parseJson } from "../utils/parse-json.cjs"

// Usage: runtime-executor-stress.ts [cohort] [machines] [seconds]
// Sustained mixed traffic across shared executors: one noisy history, reset
// churn, park/wake churn, update barriers and short chat, with one executor
// lost to an uncertain unmount at 60% of the run. Every acknowledged input must
// stand in its machine's trace at the end, including after executor loss.
const [cohortText = "4", machinesText = "8", secondsText = "30"] = process.argv.slice(2)
const cohort = Number(cohortText), machines = Number(machinesText), seconds = Number(secondsText)
assert.ok(process.platform === "linux" && [cohort, machines].every(n => Number.isInteger(n) && n > 0 && n <= 32) && machines % cohort === 0 && machines >= 5
  && Number.isInteger(seconds) && seconds >= 5 && seconds <= 600, "Usage: runtime-executor-stress.ts [cohort] [machines >= 5, divisible by cohort] [seconds 5..600], Linux only")
type Lane = "noisy" | "churn" | "parker" | "updater" | "chat"
const lanes: Lane[] = ["noisy", "churn", "parker", "updater"]
const laneOf = (index: number): Lane => lanes[index] ?? "chat"
const fixture = new URL("./runtime-executor-fixture.ts", import.meta.url).pathname
const root = await mkdtemp(join(tmpdir(), "berry-executor-stress-"))
const executors: RuntimeExecutor[] = []
const spawnExecutor = () => {
  const executor = new RuntimeExecutor({ command: process.execPath, args: [`--max-old-space-size=${192 * (cohort + 1)}`, fixture],
    capacity: { resident: cohort + 1, starting: cohort + 1 }, environment: { PATH: "/usr/bin:/bin" } })
  executors.push(executor)
  return executor
}
const percentile = (values: number[], p: number): number => Number([...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * p))]!.toFixed(2))
const summary = (values: number[]) => values.length ? { n: values.length, p50: percentile(values, .5), p95: percentile(values, .95), p99: percentile(values, .99), max: percentile(values, 1) } : null
const wall = AbortSignal.timeout((seconds + 120) * 1000)
const noise = "x".repeat(48 * 1024)
const failures: string[] = []
const expectedLoss = new Set<RuntimeExecutor>()
const running = new Map<Machine, Promise<void>>()
const latency: Record<string, number[]> = { noisy: [], churn: [], parker: [], updater: [], chat: [], wake: [], wakeState: [], reset: [], prepare: [] }
const counts = { turns: 0, resets: 0, wakes: 0, updates: 0, prepareDeferrals: 0, refusedDuringUpdate: 0, lost: 0, lossRecoveryMs: 0 }
const pss = async (executor: RuntimeExecutor) => { try { return Number(/^Pss:\s+(\d+)/m.exec(await readFile(`/proc/${executor.pid}/smaps_rollup`, "utf8"))![1]) } catch { return null } }

type Machine = { id: string; lane: Lane; mount: RuntimeMount; url: string; lost: boolean; sent: string[]; turn: number; executor: RuntimeExecutor }
const mountMachine = async (executor: RuntimeExecutor, id: string, lane: Lane, sent: string[] = [], turn = 0): Promise<Machine> => {
  const mount = executor.mount({ machine: id, revision: "1", incarnation: randomUUID() }, { root, id }, async () => null)
  const machine: Machine = { id, lane, mount, url: "", lost: false, sent, turn, executor }
  void mount.closed.then(() => { machine.lost = true })
  machine.url = `http://127.0.0.1:${(await mount.ready as { port: number }).port}`
  return machine
}
const call = async (machine: Machine, path: string, init: RequestInit = {}) => {
  const began = performance.now()
  const response = await fetch(machine.url + path, { ...init, headers: { authorization: `Bearer ${machine.id}`, "content-type": "application/json", ...(init.headers ?? {}) }, signal: wall })
  const text = await response.text()
  return { status: response.status, body: text ? parseJson(text, { repair: false }) as Record<string, unknown> : {}, ms: performance.now() - began }
}
const state = async (machine: Machine, lane: string = machine.lane) => {
  const result = await call(machine, "/state")
  if (result.status !== 200) throw new Error(`${machine.id} state ${result.status}`)
  latency[lane]!.push(result.ms)
  return result.body as { busy: boolean; head: string; generation: string }
}
const turn = async (machine: Machine, expectRefusal = false): Promise<void> => {
  const marker = `Task ${machine.turn} for ${machine.id}.`
  const result = await call(machine, "/send", { method: "POST", body: JSON.stringify({ content: [{ kind: "text", text: machine.lane === "noisy" ? `${marker} ${noise}` : marker }] }) })
  if (expectRefusal) {
    if (result.status === 503 && (result.body["fault"] as { code?: string } | undefined)?.code === "machine_updating") { counts.refusedDuringUpdate++; return }
    throw new Error(`${machine.id} was not refused during update: ${result.status}`)
  }
  if (result.status !== 202) throw new Error(`${machine.id} send ${result.status} ${JSON.stringify(result.body)}`)
  machine.sent.push(marker); machine.turn++; counts.turns++
  while ((await state(machine)).busy) await delay(10, undefined, { signal: wall })
}
const deadline = performance.now() + seconds * 1000
const run = async (machine: Machine): Promise<void> => {
  try {
    while (performance.now() < deadline && !machine.lost) {
      await turn(machine)
      if (machine.turn % 10 === 0) { const page = await call(machine, "/conversation"); if (page.status !== 200) throw new Error(`${machine.id} conversation ${page.status}`) }
      if (machine.lane === "churn" && machine.turn % 5 === 0) {
        const { generation } = await state(machine)
        const reset = await call(machine, "/reset", { method: "POST", body: JSON.stringify({ generation }) })
        if (reset.status !== 200) throw new Error(`${machine.id} reset ${reset.status}`)
        latency.reset!.push(reset.ms); counts.resets++
        machine.sent = []; machine.turn = 0
      }
      if (machine.lane === "parker" && machine.turn % 4 === 0) {
        const before = (await state(machine)).head
        await machine.mount.close()
        const began = performance.now()
        const restored = await mountMachine(machine.executor, machine.id, machine.lane, machine.sent, machine.turn)
        latency.wake!.push(performance.now() - began); counts.wakes++
        machine.mount = restored.mount; machine.url = restored.url; machine.lost = false
        void restored.mount.closed.then(() => { machine.lost = true })
        const after = (await state(machine, "wakeState")).head
        if (after !== before) throw new Error(`${machine.id} wake restored ${after} instead of ${before}`)
      }
      if (machine.lane === "updater" && machine.turn % 3 === 0) {
        const began = performance.now()
        let prepared = await machine.mount.request({ kind: "prepare" }) as { ready?: boolean; reason?: string }
        // /state reports the selected session, not the whole host's quiescence.
        // Settlement/maintenance can still defer the authoritative update gate.
        while (prepared.ready === false && performance.now() - began < 5000) {
          counts.prepareDeferrals++
          await delay(20, undefined, { signal: wall })
          prepared = await machine.mount.request({ kind: "prepare" }) as typeof prepared
        }
        latency.prepare!.push(performance.now() - began)
        if (prepared.ready !== true) throw new Error(`${machine.id} idle machine refused update preparation: ${prepared.reason}`)
        await turn(machine, true)
        await machine.mount.request(null)
        counts.updates++
      }
    }
  } catch (error) {
    // HTTP may close before the injected victim finishes draining. Match the
    // executor's bounded stop window; only confirmed exit excuses the failure.
    for (let waited = 0; waited < 100 && !machine.lost && expectedLoss.has(machine.executor); waited++) await delay(100, undefined, { signal: wall })
    if (machine.lost && expectedLoss.has(machine.executor)) return
    failures.push(`${machine.lane} ${machine.id}: ${error instanceof Error ? error.message : String(error)}`)
  }
}
const observed: Record<string, unknown>[] = []
const dead = new Set<RuntimeExecutor>()
try {
  const began = performance.now()
  const fleet: Machine[] = []
  for (let index = 0; index < machines; index++) {
    if (index % cohort === 0) spawnExecutor()
    fleet.push(await mountMachine(executors.at(-1)!, `machine-${index}`, laneOf(index)))
  }
  const startupMs = performance.now() - began
  observed.push({ at: "start", pssKiB: await Promise.all(executors.map(pss)) })
  const victim = executors[executors.length - 1]!
  const fault = (async () => {
    await delay(seconds * 600, undefined, { signal: wall })
    observed.push({ at: "mid", pssKiB: await Promise.all(executors.map(pss)), heapMiB: await Promise.all(executors.map(async executor => Number((((await executor.sample() as { heapUsedBytes: number }).heapUsedBytes) / 1048576).toFixed(1)))) })
    const casualties = fleet.filter(machine => machine.executor === victim)
    const faulty = victim.mount({ machine: "faulty", revision: "1", incarnation: randomUUID() }, { root, id: "faulty", failClose: true }, async () => null)
    await faulty.ready
    const lostAt = performance.now()
    expectedLoss.add(victim)
    await faulty.close()
    await victim.exited
    dead.add(victim)
    await Promise.all(casualties.map(machine => machine.mount.closed))
    // Join the old HTTP loop before changing its mount. Otherwise a delayed
    // old response can mutate the restored lane or spawn two concurrent loops.
    await Promise.all(casualties.map(machine => running.get(machine)))
    counts.lost = casualties.length
    const replacement = spawnExecutor()
    await Promise.all(casualties.map(async machine => {
      const restored = await mountMachine(replacement, machine.id, machine.lane, machine.sent, machine.turn)
      Object.assign(machine, { mount: restored.mount, url: restored.url, lost: false, executor: replacement })
      void restored.mount.closed.then(() => { machine.lost = true })
    }))
    counts.lossRecoveryMs = Math.round(performance.now() - lostAt)
    return Promise.all(casualties.map(run))
  })()
  for (const machine of fleet) running.set(machine, run(machine))
  await Promise.all(running.values())
  await fault
  const workMs = performance.now() - began
  // Integrity: every acknowledged input since the machine's last reset stands in its trace.
  for (const machine of fleet) {
    const trace = await call(machine, "/trace")
    if (trace.status !== 200) { failures.push(`${machine.id} trace ${trace.status}`); continue }
    const events = trace.body["events"] as { event: { kind: string; content?: { kind: string; text?: string }[] } }[]
    const inputs = events.filter(entry => entry.event.kind === "input").map(entry => entry.event.content?.find(item => item.kind === "text")?.text ?? "")
    for (const marker of machine.sent) if (!inputs.some(text => text.startsWith(marker))) failures.push(`${machine.lane} ${machine.id} lost acknowledged input: ${marker}`)
  }
  const living = executors.filter(executor => !dead.has(executor))
  const usage = await Promise.all(living.map(async executor => ({ pid: executor.pid, usage: await executor.sample() })))
  observed.push({ at: "end", pssKiB: await Promise.all(living.map(pss)), heapMiB: usage.map(item => Number(((item.usage as { heapUsedBytes: number }).heapUsedBytes / 1048576).toFixed(1))) })
  const report = { date: new Date().toISOString(), node: process.version, cohort, machines, seconds, startupMs: Math.round(startupMs), workMs: Math.round(workMs), counts,
    latencyMs: Object.fromEntries(Object.entries(latency).map(([lane, values]) => [lane, summary(values)])), observed, executors: usage, failures,
    scope: "Local synthetic model (25 ms); real HTTP, public executor/pool, disk publication, reset, park/wake, update barriers and one executor loss; excludes Docker, browser, voice and provider traffic." }
  console.log(JSON.stringify(report))
  if (failures.length) process.exitCode = 1
} finally { await Promise.allSettled(executors.map(executor => executor.close())); await rm(root, { recursive: true, force: true }) }
