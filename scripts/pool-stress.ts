import {spawn} from 'node:child_process'
import {mkdtemp, mkdir, writeFile, rm, readFile, readdir} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {parseArgs} from 'node:util'
import {fileURLToPath} from 'node:url'
import {HostPool, type HostUse} from '../composition/host-pool.ts'
import {buildAssembly} from '../composition/assembly.ts'
import {Logger} from '../utils/log.ts'

// Density, wake and crash recovery of logical machines in one shared pool:
// provision N machines, let them sleep, drive Zipf-distributed traffic, then
// SIGKILL the coordinator and restore every machine from its own journal.
// Each phase reports latency percentiles and the whole process tree's RSS/CPU.
const {values: options} = parseArgs({options: {
  machines: {type: 'string', default: '1000'}, workers: {type: 'string', default: '4'}, parallel: {type: 'string', default: '8'},
  'idle-ms': {type: 'string', default: '2000'}, rate: {type: 'string', default: '50'}, seconds: {type: 'string', default: '30'},
  'resident-limit': {type: 'string', default: '0'}, root: {type: 'string'}, phase: {type: 'string', default: 'all'},
  // A real assembly, such as the hosted Assistant's, instead of the echo fixture.
  bundle: {type: 'string'}}})
// A failed wake is reported with its reason, beside the phase results.
const warnings = new Logger({sink: {write: record => console.error(JSON.stringify(record))}, level: 'warn',
  timestamp: () => new Date().toISOString(), monotonic: () => performance.now()})
const count = Number(options.machines), workers = Number(options.workers), parallel = Number(options.parallel)
const idleMs = Number(options['idle-ms']), rate = Number(options.rate), seconds = Number(options.seconds)
const residentLimit = Number(options['resident-limit']) || Infinity
for (const value of [count, workers, parallel, idleMs, rate, seconds]) if (!Number.isSafeInteger(value) || value < 1) throw new Error('Options are positive integers')

type Sample = Readonly<{rssMiB: number; cpuSeconds: number; processes: number}>
async function tree(root = process.pid): Promise<Sample> {
  const parents = new Map<number, number>(), usage = new Map<number, {rss: number; cpu: number}>()
  for (const entry of await readdir('/proc')) {
    if (!/^\d+$/.test(entry)) continue
    try {
      const stat = (await readFile(`/proc/${entry}/stat`, 'utf8')).split(') ')[1]!.split(' ')
      parents.set(Number(entry), Number(stat[1]))
      usage.set(Number(entry), {rss: Number(stat[21]) * 4096, cpu: (Number(stat[11]) + Number(stat[12])) / 100})
    } catch {/* A process may exit while sampled. */}
  }
  const members = new Set([root])
  for (let grew = true; grew;) {
    grew = false
    for (const [pid, parent] of parents) if (!members.has(pid) && members.has(parent)) {members.add(pid); grew = true}
  }
  let rss = 0, cpu = 0
  for (const pid of members) {const value = usage.get(pid); if (value) {rss += value.rss; cpu += value.cpu}}
  return {rssMiB: Math.round(rss / 2 ** 20), cpuSeconds: +cpu.toFixed(2), processes: members.size}
}
// The container's whole CPU use, including processes that already exited.
async function containerCpu(): Promise<number | null> {
  const stat = await readFile('/sys/fs/cgroup/cpu.stat', 'utf8').catch(() => '')
  const usage = /^usage_usec (\d+)$/m.exec(stat)
  return usage ? Number(usage[1]) / 1e6 : null
}
const spent = (before: number | null, after: number | null) => before === null || after === null ? null : +(after - before).toFixed(1)
const percentile = (values: number[], fraction: number) => values.length
  ? +[...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(fraction * values.length))]!.toFixed(1) : null
const summary = (values: number[]) => ({count: values.length, p50: percentile(values, .5), p99: percentile(values, .99), max: percentile(values, 1)})
const report = (phase: string, fields: object) => console.log(JSON.stringify({phase, machines: count, workers,
  ...(residentLimit === Infinity ? {} : {residentLimit}), ...fields}))

async function prepare(root: string) {
  const source = join(root, 'source'), declaration = join(root, 'assembly.yaml')
  await mkdir(source, {recursive: true})
  await writeFile(join(source, 'package.yaml'), 'kind: agent\nname: stress/echo\nversion: "1"\ntitle: Echo\ndescription: Return the supplied input.\nentry: echo\n')
  await writeFile(join(source, 'echo.md'), '---\nname: echo\ndescription: Return the supplied input.\nlanguage: javascript\ninput: {type: string}\noutput: {type: string}\n---\nexport default input => input\n')
  await writeFile(declaration, 'capabilities: []\npackages: {stress/echo: {version: "1", source: ./source/package.yaml}, berry/vault: {version: "1"}}\n'
    + 'entry: stress/echo\npermissions: []\nlimits: {calls: 4, steps: 8, concurrency: 2, timeout: 10000}\n')
  return buildAssembly(declaration)
}

function open(pool: HostPool, root: string, bundle: Uint8Array, index: number) {
  const name = 'm' + index
  return {name, token: name.padEnd(48, '-'), use: pool.open(name, {bundle: new Uint8Array(bundle), token: name.padEnd(48, '-'),
    components: {workspace: join(root, 'machines', name), state: join(root, 'machines', name + '.sqlite'), environment: {}}})}
}

async function provision(pool: HostPool, root: string, bundle: Uint8Array) {
  const opened: number[] = [], uses: {name: string; token: string; use: HostUse}[] = []
  const before = await tree(), started = performance.now(), container = await containerCpu()
  let next = 0
  await Promise.all(Array.from({length: parallel}, async () => {
    for (let index = next++; index < count; index = next++) {
      await mkdir(join(root, 'machines', 'm' + index), {recursive: true})
      const begun = performance.now(), machine = open(pool, root, bundle, index)
      await machine.use.ready
      opened.push(performance.now() - begun); uses.push(machine)
      if (opened.length % 1000 === 0) console.error(JSON.stringify({provisioned: opened.length, seconds: Math.round((performance.now() - started) / 1000)}))
    }
  }))
  const wall = performance.now() - started, after = await tree()
  report('provision', {open: summary(opened), wallMs: Math.round(wall), perSecond: Math.round(count / wall * 1000),
    cpuSeconds: +(after.cpuSeconds - before.cpuSeconds).toFixed(1), containerCpuSeconds: spent(container, await containerCpu()), tree: after})
  return uses
}

async function settle(pool: HostPool) {
  const started = performance.now()
  for (;;) {
    const statistics = await pool.statistics()
    if (statistics.resident === 0 && statistics.retiring === 0) break
    if (performance.now() - started > 600_000) throw new Error('Machines did not reach sleep')
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  // Measure the steady state after the last group exit and heap compaction.
  await new Promise(resolve => setTimeout(resolve, 5000))
  const before = await tree(), window = 10_000
  await new Promise(resolve => setTimeout(resolve, window))
  const after = await tree()
  report('sleeping', {settleMs: Math.round(performance.now() - started - window - 5000), idleCpuPercent: +((after.cpuSeconds - before.cpuSeconds) / window * 100_000).toFixed(2), tree: after})
}

async function traffic(pool: HostPool, uses: readonly {name: string; token: string; use: HostUse}[]) {
  // Zipf(1) over machines: a few are hot, most wake rarely.
  const weights = uses.map((_, index) => 1 / (index + 1)), total = weights.reduce((a, b) => a + b, 0)
  const pick = () => {let target = Math.random() * total; for (let index = 0; index < weights.length; index++) if ((target -= weights[index]!) <= 0) return uses[index]!; return uses.at(-1)!}
  const urls = new Map<string, string>()
  for (const machine of uses) urls.set(machine.name, (await machine.use.readable).url)
  const latencies: number[] = [], failures: string[] = []
  const before = await tree(), started = performance.now(), deadline = started + seconds * 1000, pending: Promise<void>[] = []
  const container = await containerCpu()
  let peakResident = 0, peakRss = before.rssMiB
  const sampler = setInterval(() => void Promise.all([pool.statistics(), tree()]).then(([statistics, sample]) => {
    peakResident = Math.max(peakResident, statistics.resident); peakRss = Math.max(peakRss, sample.rssMiB)}), 500)
  while (performance.now() < deadline) {
    const machine = pick(), begun = performance.now()
    pending.push((async () => {
      try {
        const response = await fetch(urls.get(machine.name)! + '/machine', {headers: {authorization: 'Bearer ' + machine.token}, signal: AbortSignal.timeout(30_000)})
        await response.arrayBuffer()
        if (!response.ok) throw new Error('status ' + response.status)
      } catch (error) {failures.push((error as Error).message); return}
      latencies.push(performance.now() - begun)
    })())
    await new Promise(resolve => setTimeout(resolve, -Math.log(1 - Math.random()) * 1000 / rate))
  }
  await Promise.all(pending); clearInterval(sampler)
  const after = await tree(), wall = performance.now() - started
  // A resident machine answers in a few milliseconds; a wake takes tens.
  report('traffic', {rate, seconds, requests: latencies.length, failures: failures.length, firstFailure: failures[0],
    latency: summary(latencies), over20ms: latencies.filter(value => value > 20).length, peakResident, peakRssMiB: peakRss,
    cpuPercent: +((after.cpuSeconds - before.cpuSeconds) / wall * 100_000).toFixed(1), containerCpuSeconds: spent(container, await containerCpu())})
}

async function recover(root: string, bundle: Uint8Array) {
  const pool = new HostPool(root, workers, 32, warnings, workers, idleMs, residentLimit)
  try {
    const started = performance.now(), restored: number[] = [], container = await containerCpu()
    let next = 0
    const uses: {name: string; token: string; use: HostUse}[] = []
    await Promise.all(Array.from({length: parallel}, async () => {
      for (let index = next++; index < count; index = next++) {
        const begun = performance.now(), machine = open(pool, root, bundle, index)
        await machine.use.ready
        restored.push(performance.now() - begun); uses.push(machine)
      }
    }))
    const wall = performance.now() - started, statistics = await pool.statistics(), restoreCpu = spent(container, await containerCpu())
    const probe = uses.slice(0, 20), checked: number[] = []
    for (const machine of probe) {
      const begun = performance.now()
      const response = await fetch((await machine.use.readable).url + '/machine', {headers: {authorization: 'Bearer ' + machine.token}})
      await response.arrayBuffer()
      if (!response.ok) throw new Error('Recovered machine refused its original credential: ' + response.status)
      checked.push(performance.now() - begun)
    }
    report('recovery', {restore: summary(restored), wallMs: Math.round(wall), containerCpuSeconds: restoreCpu, resident: statistics.resident, sleeping: statistics.sleeping,
      firstRequest: summary(checked), tree: await tree()})
  } finally {await pool.close()}
}

if (options.phase === 'recover') {
  // Restore every machine of a kept pool root, as a pool restarted after a crash.
  await recover(options.root!, options.bundle ? new Uint8Array(await readFile(options.bundle)) : await prepare(options.root!))
} else if (options.phase === 'serve') {
  // The coordinator under test; the parent kills it without shutdown.
  const root = options.root!, bundle = options.bundle ? new Uint8Array(await readFile(options.bundle)) : await prepare(root)
  const pool = new HostPool(root, workers, 32, warnings, workers, idleMs, residentLimit)
  const uses = await provision(pool, root, bundle)
  await settle(pool)
  await traffic(pool, uses)
  console.log(JSON.stringify({phase: 'ready-to-kill'}))
  await new Promise(() => {})
} else {
  const root = await mkdtemp(join(tmpdir(), 'berry-pool-stress-'))
  try {
    // The coordinator leads its own process group, as a pool is its
    // container's first process: a crash ends its storage workers with it.
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), ...process.argv.slice(2), '--phase', 'serve', '--root', root],
      {stdio: ['ignore', 'pipe', 'inherit'], detached: true})
    let buffered = ''
    await new Promise<void>((resolve, reject) => {
      child.stdout.on('data', chunk => {
        buffered += chunk
        for (let line; (line = buffered.split('\n')[0]) !== undefined && buffered.includes('\n');) {
          buffered = buffered.slice(line.length + 1)
          if (line.includes('"ready-to-kill"')) {resolve(); return}
          console.log(line)
        }
      })
      child.once('exit', code => reject(new Error('Coordinator exited before its crash point: ' + code)))
    })
    const exited = new Promise(resolve => child.once('exit', resolve))
    process.kill(-child.pid!, 'SIGKILL')
    await exited
    await new Promise(resolve => setTimeout(resolve, 1000))
    // Recovery reopens each machine with the bundle it was provisioned from.
    await recover(root, options.bundle ? new Uint8Array(await readFile(options.bundle)) : await prepare(root))
  } finally {await rm(root, {recursive: true, force: true})}
}
