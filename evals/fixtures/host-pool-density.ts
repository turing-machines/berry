import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {mkdir, readFile, writeFile, appendFile, readdir} from 'node:fs/promises'
import {isAbsolute, join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {monitorEventLoopDelay, performance} from 'node:perf_hooks'
import {Session} from 'node:inspector/promises'
import {setTimeout as delay} from 'node:timers/promises'
import {HostPool} from '../../composition/host-pool.ts'
import {AssemblySource, buildAssembly} from '../../composition/assembly.ts'
import {guardWorkload} from '../../scripts/workload.ts'
import {Logger} from '../../utils/log.ts'
import {availableParallelism, totalmem} from 'node:os'
import {Api} from '../../clients/shared/api.ts'

type Connection = {url: string; token: string; machineId: string}
const quantiles = (values: number[]) => {
  values.sort((a, b) => a - b)
  const at = (fraction: number) => values[Math.min(values.length - 1, Math.floor(values.length * fraction))] ?? null
  return {count: values.length, p50: at(.5), p95: at(.95), p99: at(.99), maximum: values.at(-1) ?? null}
}

async function processTree(exclude?: number) {
  const pending = [process.pid], seen = new Set<number>(), disappeared: number[] = []
  const processes: {pid: number; rssBytes: number; pssBytes: number; threads: number; openFiles: number; userTicks: number; systemTicks: number}[] = []
  while (pending.length) {
    const pid = pending.pop()!
    if (pid === exclude || seen.has(pid)) continue
    seen.add(pid)
    try {
      const root = '/proc/' + pid
      const [status, pss, stat, children, descriptors] = await Promise.all([readFile(root + '/status', 'utf8'),
        readFile(root + '/smaps_rollup', 'utf8'), readFile(root + '/stat', 'utf8'),
        readFile(root + '/task/' + pid + '/children', 'utf8'), readdir(root + '/fd')])
      const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
      const rss = /^VmRSS:\s+(\d+)/m.exec(status), proportional = /^Pss:\s+(\d+)/m.exec(pss)
      if (!rss || !proportional) {disappeared.push(pid); continue}
      processes.push({pid, rssBytes: Number(rss[1]) * 1024,
        pssBytes: Number(proportional[1]) * 1024, threads: Number(/^Threads:\s+(\d+)/m.exec(status)![1]),
        openFiles: descriptors.length, userTicks: Number(fields[11]), systemTicks: Number(fields[12])})
      pending.push(...children.trim().split(/\s+/).filter(Boolean).map(Number))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' && (error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
      disappeared.push(pid)
    }
  }
  return {processes, disappeared, pssBytes: processes.reduce((sum, value) => sum + value.pssBytes, 0),
    rssBytes: processes.reduce((sum, value) => sum + value.rssBytes, 0),
    userTicks: processes.reduce((sum, value) => sum + value.userTicks, 0), systemTicks: processes.reduce((sum, value) => sum + value.systemTicks, 0)}
}

// The load generator has a separate process: its sockets, CPU and heap do not
// enter the measured kernel's resident memory or process CPU counters.
if (process.argv[2] === '--load') {
  const connections: Connection[] = JSON.parse(await readFile(process.argv[3]!, 'utf8'))
  const perMachine = Number(process.argv[4] ?? 1)
  assert.ok(Number.isSafeInteger(perMachine) && perMachine > 0 && perMachine <= 1000)
  const failures: Record<string, number> = {}, durations: number[] = []
  let requests = 0
  const clients = connections.map(connection => new Api({url: new URL(connection.url).origin, token: connection.token},
    (input, init) => {
      requests++
      const url = new URL(String(input))
      return fetch(connection.url + url.pathname + url.search, init)
    }, 'poll'))
  const started = performance.now()
  await Promise.all(Array.from({length: connections.length * perMachine}, async (_, index) => {
    const client = clients[index % clients.length]!
    const began = performance.now(), expected = 'density-' + index
    try {
      const signal = AbortSignal.timeout(60_000), execution = await client.start(randomUUID(), signal, expected)
      let outcome = false
      for await (const page of client.subscribe(execution, 0, signal)) if (page.outcome) {
        assert.equal(page.outcome.content, expected)
        outcome = true
      }
      assert.ok(outcome, 'Client must observe the accepted execution outcome')
      durations.push(performance.now() - began)
    } catch (error) {
      const reason = error instanceof Error ? error.message.slice(0, 120) : 'Unknown load failure'
      failures[reason] = (failures[reason] ?? 0) + 1
    }
  }))
  console.log(JSON.stringify({machines: connections.length, simultaneousSubmissions: connections.length * perMachine,
    client: 'shared-application-poll', requests, elapsedMs: performance.now() - started, latencyMs: quantiles(durations), failures}))
  if (Object.keys(failures).length) process.exitCode = 1
} else {
  const [selected, root, workers = '4', burst = '1', idle = '0'] = process.argv.slice(2)
  const targets = selected?.split(',').map(Number) ?? []
  assert.ok(targets.length && targets.every((count, i) => Number.isSafeInteger(count) && count > 0 && count <= 100_000 && (!i || count > targets[i - 1]!)))
  assert.ok(root && isAbsolute(root))
  const physicalWorkers = Number(workers)
  const perMachine = Number(burst)
  const idleMs = Number(idle)
  const collectIdle = process.env.BERRY_DENSITY_GC === '1'
  assert.ok(Number.isSafeInteger(physicalWorkers) && physicalWorkers > 0 && physicalWorkers <= 32)
  assert.ok(Number.isSafeInteger(perMachine) && perMachine > 0 && perMachine <= 1000)
  assert.ok(Number.isSafeInteger(idleMs) && idleMs >= 0)
  await guardWorkload()
  await mkdir(root, {mode: 0o700})
  await writeFile(join(root, 'configuration.json'), JSON.stringify({node: process.version, v8: process.versions.v8,
    platform: process.platform, architecture: process.arch, processors: availableParallelism(), memoryBytes: totalmem(),
    execArgv: process.execArgv, machines: targets, workers: physicalWorkers, perMachine, idleMs,
    client: 'shared-application-poll', collectIdle}), {flag: 'wx'})
  const profiler = process.env.BERRY_DENSITY_PROFILE === '1' ? new Session() : undefined
  if (profiler) {profiler.connect(); await profiler.post('HeapProfiler.startSampling', {samplingInterval: 65536})}
  // Diagnostic only: keep the ordinary idle sample, then measure whether a
  // parent GC can release memory retained after all worker groups have exited.
  // Never substitute this observation for the uncollected production footprint.
  const collector = collectIdle ? new Session() : undefined
  collector?.connect()
  await mkdir(join(root, 'agent'))
  await writeFile(join(root, 'agent/package.yaml'), 'kind: agent\nname: density/echo\nversion: "1"\ntitle: Echo\ndescription: Return the exact input.\nentry: echo\n')
  await writeFile(join(root, 'agent/echo.md'), '---\nname: echo\ndescription: Return the exact input.\nlanguage: javascript\ninput: {type: string}\noutput: {type: string}\nport: {input: true, output: true, limits: {messages: 16, bytes: 8192, pending: 4}}\n---\nexport default input => input\n')
  const declaration = join(root, 'assembly.yaml')
  await writeFile(declaration, 'capabilities: []\npackages: {density/echo: {version: "1", source: ./agent/package.yaml}}\nentry: density/echo\npermissions: []\nlimits: {calls: 4, steps: 8, concurrency: 2, timeout: 60000}\n')
  const bundle = new AssemblySource(await buildAssembly(declaration)), connections: Connection[] = []
  let diagnostics = Promise.resolve()
  const log = new Logger({level: 'warn', timestamp: () => new Date().toISOString(), monotonic: () => performance.now(), sink: {write: record => {
    diagnostics = diagnostics.then(() => appendFile(join(root, 'diagnostics.jsonl'), JSON.stringify(record) + '\n'))
  }}})
  const pool = new HostPool(root, physicalWorkers, targets.at(-1)! * perMachine, log, physicalWorkers, idleMs)
  const eventLoop = monitorEventLoopDelay({resolution: 20})
  eventLoop.enable()
  let phase = 'baseline', sampling = Promise.resolve(), timer: ReturnType<typeof setInterval> | undefined
  let loadPid: number | undefined
  let workerSnapshot = await pool.statistics(), workerSnapshotAt = Date.now(), workerSnapshotError: string | undefined
  let observing: Promise<void> | undefined
  const observeWorkers = () => observing ??= pool.statistics().then(value => {
    workerSnapshot = value; workerSnapshotAt = Date.now(); workerSnapshotError = undefined
  }, error => {workerSnapshotError = error instanceof Error ? error.message : String(error)}).finally(() => {observing = undefined})
  const sample = async () => {
    // A busy engine must not prevent recording the process's peak RSS or CPU.
    // At most one worker observation runs, with explicit snapshot age/errors.
    void observeWorkers()
    const [status, pss, cpu, pressure] = await Promise.all([readFile('/proc/self/status', 'utf8'), readFile('/proc/self/smaps_rollup', 'utf8'),
      readFile('/proc/stat', 'utf8'), readFile('/proc/pressure/cpu', 'utf8')])
    const metric = {phase, machines: connections.length, at: Date.now(), sampling: !!profiler, memory: process.memoryUsage(), cpu: process.cpuUsage(),
      workers: workerSnapshot, workerSnapshotAt, ...(workerSnapshotError ? {workerSnapshotError} : {}),
      threads: Number(/^Threads:\s+(\d+)/m.exec(status)![1]), openFiles: (await readdir('/proc/self/fd')).length,
      pssBytes: Number(/^Pss:\s+(\d+)/m.exec(pss)![1]) * 1024,
      host: {cpuTicks: cpu.split('\n')[0]!.trim().split(/\s+/).slice(1).map(Number), cpuPressure: pressure.trim()},
      hostTree: await processTree(loadPid),
      eventLoopMs: {p99: eventLoop.percentile(99) / 1e6, maximum: eventLoop.max / 1e6}}
    await appendFile(join(root, 'metrics.jsonl'), JSON.stringify(metric) + '\n')
  }
  try {
    await sample()
    timer = setInterval(() => {sampling = sampling.then(sample)}, 1000)
    for (const target of targets) {
      phase = 'starting'
      const started = performance.now(), durations: number[] = []
      while (connections.length < target) {
        const first = connections.length, count = Math.min(16, target - first)
        const opened = await Promise.all(Array.from({length: count}, async (_, offset) => {
          const id = 'machine-' + (first + offset), workspace = join(root, id), token = randomUUID() + randomUUID()
          await mkdir(workspace)
          const began = performance.now()
          const use = pool.open(id, {bundle, token, components: {workspace, state: join(root, id + '.sqlite'), environment: {}}})
          const endpoint = await use.ready
          durations.push(performance.now() - began)
          return {url: endpoint.url, token, machineId: endpoint.machineId}
        }))
        connections.push(...opened)
      }
      assert.equal(new Set(connections.map(value => value.machineId)).size, target)
      assert.equal(new Set(connections.map(value => new URL(value.url).origin)).size, 1)
      await appendFile(join(root, 'results.jsonl'), JSON.stringify({phase, machines: target, elapsedMs: performance.now() - started, latencyMs: quantiles(durations)}) + '\n')
      phase = 'idle'
      await delay(3000)
      await sample()
      if (collector) {
        phase = 'idle-after-gc'
        await collector.post('HeapProfiler.collectGarbage')
        await sample()
      }
      if (profiler) {
        const {profile} = await profiler.post('HeapProfiler.getSamplingProfile')
        await writeFile(join(root, `allocations-${target}.heapprofile`), JSON.stringify(profile))
      }
      const path = join(root, 'connections.json')
      await writeFile(path, JSON.stringify(connections), {mode: 0o600})
      phase = 'active'
      eventLoop.reset()
      const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '--load', path, String(perMachine)],
        {stdio: ['ignore', 'pipe', 'pipe'], env: {PATH: process.env.PATH}, timeout: 90_000})
      loadPid = child.pid
      let output = '', diagnostic = ''
      child.stdout.on('data', data => {output += data})
      child.stderr.on('data', data => {diagnostic += data; if (diagnostic.length > 65536) child.kill('SIGTERM')})
      const exit = await new Promise<{code: number | null; signal: NodeJS.Signals | null}>((resolve, reject) => {
        child.once('error', reject)
        child.once('close', (code, signal) => resolve({code, signal}))
      })
      loadPid = undefined
      await appendFile(join(root, 'results.jsonl'), JSON.stringify({phase, machines: target,
        hostPid: process.pid, loadPid: child.pid, exit: exit.code, signal: exit.signal,
        result: output.trim() ? JSON.parse(output) : null, diagnostic: diagnostic.slice(-4096)}) + '\n')
      await sample()
      assert.equal(exit.signal, null, 'Load generator terminated by ' + exit.signal)
      assert.equal(exit.code, 0, 'Load generator failed')
      console.log(JSON.stringify({machines: target, loadExit: exit.code, results: join(root, 'results.jsonl')}))
    }
  } catch (error) {
    await appendFile(join(root, 'results.jsonl'), JSON.stringify({phase, machines: connections.length,
      error: error instanceof Error ? {name: error.name, message: error.message, stack: error.stack} : String(error)}) + '\n')
    throw error
  } finally {
    let profilingFailure: unknown
    if (profiler) {try {await profiler.post('HeapProfiler.stopSampling')} catch (error) {profilingFailure = error} finally {profiler.disconnect()}}
    phase = 'closing'
    if (timer) clearInterval(timer)
    await pool.close()
    await diagnostics
    await sampling
    await observing
    await sample()
    await observing
    if (collector) {
      try {
        phase = 'closed-after-gc'
        await collector.post('HeapProfiler.collectGarbage')
        await sample()
      } finally {collector.disconnect()}
    }
    eventLoop.disable()
    if (profilingFailure) throw profilingFailure
  }
}
