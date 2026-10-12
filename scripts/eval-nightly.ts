import {guardWorkload} from './workload.ts'
import {spawn} from 'node:child_process'
import {mkdtemp, mkdir, open, readFile, readdir, rm, writeFile} from 'node:fs/promises'
import {homedir} from 'node:os'
import {dirname, join, resolve, win32} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {pathToFileURL} from 'node:url'
import {chromium} from 'playwright-core'
import {snapshot} from '../evals/snapshot.ts'
import {prepareDocker} from '../evals/runner.ts'
import {digest, EvidenceReader, writeJson} from '../evals/evidence.ts'
import {isolation} from '../evals/isolation.ts'
import {apiCases, canaries, desktopCases, faultCases} from '../evals/nightly/catalog.ts'
import {alive, type ProcessIdentity} from '../evals/nightly/process.ts'
import {freeBytes, readUsage, remainingUSD, resourceDirectory, validatePlan, verifySource, type NightPlan, type NightReport} from '../evals/nightly/runner.ts'
import {addUSD} from '../machine/models/cost.ts'
import {hostPath, prepareDesktop} from '../evals/windows/platform.ts'

if (!['status', 'stop'].includes(process.argv[2] ?? '')) await guardWorkload()

const args = process.argv.slice(2), operation = args.shift(), selected = args.shift()
const options: Record<string, string> = {}
while (args.length) {
  const name = args.shift()!, value = args.shift()
  if (!['--desktop', '--windows-node', '--hours', '--budget-usd', '--parallelism', '--desktop-parallelism'].includes(name) || !value || name in options) throw new Error('Invalid nightly option: ' + name)
  options[name] = value
}
const load = async (directory: string): Promise<NightPlan> => JSON.parse(await readFile(join(directory, 'plan.json'), 'utf8'))
const environment = () => Object.fromEntries(['OPENROUTER_API_KEY', 'SERPER_API_KEY'].flatMap(key => process.env[key] ? [[key, process.env[key]!]] : []))
const preparationCost = async (directory: string) => {
  let total = '0'
  for (const name of (await readdir(directory)).filter(name => name.startsWith('smoke-'))) {
    const report: NightReport = JSON.parse(await readFile(join(directory, name, 'night.json'), 'utf8'))
    if (!report.finished) throw new Error('A smoke attempt is unfinished; inspect its owner and retained evidence: ' + name)
    if (report.trials.some(item => item.modelMode === 'live' && item.status !== 'not-run'
      && (!item.usage?.finalized || item.usage.usage.unknown || item.usage.usage.outstanding || item.usage.usage.unpriced)))
      throw new Error('An earlier smoke attempt has unresolved model charges: ' + name)
    total = addUSD(total, report.estimatedUSD)
  }
  return total
}

async function desktopConcurrency(report: NightReport) {
  const intervals: {id: string; profile: string; url: string; pid: number; start: number; end: number}[] = []
  for (const item of report.trials.filter(item => item.boundary === 'desktop' && item.status === 'pass')) {
    const evidence = await EvidenceReader.open(join(item.directory, 'evidence'))
    for (const entry of evidence.index.entries.filter(entry => /^desktop\/launch\/\d+$/.test(entry.name))) {
      const opened = await evidence.json<{at: number; profile: string; url: string; pid: number}>(entry.name)
      const closed = await evidence.json<{at: number}>(entry.name.replace('/launch/', '/close/'))
      if (!Number.isSafeInteger(opened.at) || !Number.isSafeInteger(closed.at) || opened.at >= closed.at) throw new Error('Missing desktop lifetime evidence')
      intervals.push({id: item.id, profile: opened.profile, url: opened.url, pid: opened.pid, start: opened.at, end: closed.at})
    }
  }
  let peak = 0
  for (const interval of intervals) {
    const simultaneous = intervals.filter(item => item.start <= interval.start && item.end > interval.start)
    // Separate processes, profiles and client ports must agree on the overlap.
    peak = Math.max(peak, Math.min(...(['id', 'profile', 'url', 'pid'] as const).map(key => new Set(simultaneous.map(item => item[key])).size)))
  }
  return {peak, intervals}
}

if (operation === 'prepare' && ['api', 'full', 'faults'].includes(selected ?? '')) {
  if (process.platform !== 'linux' || !isolation({read: [], write: []})) throw new Error('Nightly launch currently requires Linux with bubblewrap')
  if (selected !== 'faults' && !process.env.OPENROUTER_API_KEY) throw new Error('OPENROUTER_API_KEY is required')
  if (selected === 'full' && !options['--desktop']) throw new Error('Full coverage requires --desktop with an isolated Windows distribution')
  const root = process.cwd(), parent = join(homedir(), '.local/state/berry-evals/nightly')
  await mkdir(parent, {recursive: true, mode: 0o700})
  const directory = await mkdtemp(join(parent, new Date().toISOString().replaceAll(':', '-') + '-'))
  const source = await snapshot(root, join(directory, 'source'))
  const allowed = /^Cpus_allowed_list:\s*(.+)$/m.exec(await readFile('/proc/self/status', 'utf8'))?.[1]
  if (!allowed) throw new Error('Cannot determine the allowed Linux CPUs')
  const cpus = allowed.split(',').flatMap(range => {const [first, last] = range.split('-').map(Number); return Array.from({length: (last ?? first!) - first! + 1}, (_, index) => first! + index)})
  const executable = chromium.executablePath()
  const selectedDesktop = options['--desktop'] ? {directory: resolve(options['--desktop']), node: options['--windows-node'] ?? 'C:\\Berry\\resources\\runtime\\node\\node.exe'} : undefined
  const pinnedDesktop = selectedDesktop ? await prepareDesktop(source.directory, selectedDesktop.directory, selectedDesktop.node,
    join(root, 'clients/app/node_modules')) : undefined
  const plan: NightPlan = {version: 1, source, resource: 'nightly:' + digest(directory), resourceDirectory: resourceDirectory(root),
    durationMs: Math.round(Number(options['--hours'] ?? '8') * 3600000), budgetUSD: options['--budget-usd'] ?? '300', minimumFreeBytes: 10737418240,
    parallelism: Number(options['--parallelism'] ?? '4'), desktopParallelism: Number(options['--desktop-parallelism'] ?? Math.min(2, Number(options['--parallelism'] ?? '4'))),
    preventIdleSleep: true, campaign: selected !== 'faults',
    ...(selected !== 'faults' ? {docker: await prepareDocker()} : {}),
    cpuSet: cpus.join(','),
    ...(selected !== 'faults' ? {browser: {directory: dirname(dirname(dirname(executable))), executable, hash: digest(await readFile(executable))}} : {}),
    cases: selected === 'faults' ? faultCases : selected === 'full' ? [...canaries, ...desktopCases, ...apiCases.filter(item => !canaries.some(probe => probe.id === item.id))] : apiCases,
    ...(pinnedDesktop ? {desktop: {directory: hostPath(win32.dirname(pinnedDesktop.executable)), node: pinnedDesktop.node, identity: pinnedDesktop.identity}} : {})}
  validatePlan(plan)
  if (await freeBytes(directory) < plan.minimumFreeBytes) throw new Error('At least 10 GiB of free disk space is required')
  if (plan.desktop && await freeBytes(plan.desktop.directory) < plan.minimumFreeBytes) throw new Error('At least 10 GiB of free Windows disk space is required')
  await writeJson(join(directory, 'plan.json'), plan)
  await writeJson(join(directory, 'preflight.json'), {source: source.hash, plan: digest(JSON.stringify(plan)), node: process.version,
    cases: plan.cases.length, freeBytes: await freeBytes(directory), isolation: 'Linux mount and PID namespaces; network shared; evaluator and subject share trial files',
    credentialPresent: !!process.env.OPENROUTER_API_KEY, ready: false})
  console.log(JSON.stringify({directory, cases: plan.cases.length, budgetUSD: plan.budgetUSD, parallelism: plan.parallelism, desktopParallelism: plan.desktopParallelism,
    next: `npm run eval:nightly -- smoke ${directory}`}, null, 2))
} else if (operation === 'smoke' && selected) {
  const directory = resolve(selected), plan = await load(directory)
  if (await readFile(join(directory, 'started.json'), 'utf8').catch(() => undefined)) throw new Error('A launched night cannot run additional preparation trials')
  const lockPath = join(directory, 'smoke.lock'), lock = await open(lockPath, 'wx', 0o600)
  try {
  await lock.writeFile(JSON.stringify({pid: process.pid, at: new Date().toISOString()}))
  const spent = await preparationCost(directory), budgetUSD = remainingUSD(plan.budgetUSD, spent)
  if (budgetUSD === '0') throw new Error('The prepared night budget has already been spent on smoke attempts')
  const probes = plan.cases.every(item => item.scenario === 'evals/fixtures/lifecycle.ts') ? faultCases : canaries
  const desktops = desktopCases.filter(item => ['desktop-smoke', 'desktop'].includes(item.id))
    .map(item => item.id === 'desktop-smoke' ? {...item, input: {holdMs: 5000}} : item)
  // Start both Windows witnesses first so the short run observes simultaneous
  // isolated applications while API model probes use the remaining workers.
  const infrastructure = plan.cases.filter(item => ['sandbox', 'workspace-volume'].includes(item.id))
  const cases = plan.desktop ? [...desktops, ...probes, desktopCases.find(item => item.id === 'component-settings')!, ...infrastructure] : [...probes, ...infrastructure]
  const attempt = await mkdtemp(join(directory, 'smoke-'))
  const controller = new AbortController()
  process.once('SIGINT', () => controller.abort()); process.once('SIGTERM', () => controller.abort())
  await verifySource(plan.source)
  const {runNight: runPreparedNight} = await import(pathToFileURL(join(plan.source.directory, 'evals/nightly/runner.ts')).href) as typeof import('../evals/nightly/runner.ts')
  const report = await runPreparedNight({...plan, campaign: false, cases, budgetUSD, durationMs: 1800000}, attempt, environment(), controller.signal)
  const faults = probes === faultCases
  const passed = report.status === 'completed' && report.trials.every((item, index) => faults
    ? item.status === ['pass', 'fail', 'error', 'error', 'error', 'inconclusive', 'error', 'pass'][index]
    : item.status === 'pass' && !item.accountingHold)
  const parallelism = plan.parallelism ?? 1, desktopParallelism = plan.desktopParallelism ?? 1
  const overlap = parallelism === 1 || report.peakActive >= Math.min(parallelism, cases.length)
  const desktopObservation = await desktopConcurrency(report)
  const desktopOverlap = !plan.desktop || desktopObservation.peak >= Math.min(desktopParallelism, desktops.length)
  const ready = passed && overlap && desktopOverlap
  await writeJson(join(directory, 'readiness.json'), {at: new Date().toISOString(), source: plan.source.hash, plan: digest(JSON.stringify(plan)), ready,
    attempt, estimatedUSD: report.estimatedUSD, parallelism, desktopParallelism, peakActive: report.peakActive, peakDesktopActive: report.peakDesktopActive, desktopObservation,
    checks: report.trials.map(({id, status}) => ({id, status}))})
  console.log(JSON.stringify({ready, attempt, estimatedUSD: report.estimatedUSD}, null, 2))
  process.exitCode = ready ? 0 : 1
  } finally {await lock.close(); await rm(lockPath, {force: true})}
} else if (operation === 'start' && selected) {
  const directory = resolve(selected), plan = await load(directory)
  if (await readFile(join(directory, 'smoke.lock'), 'utf8').catch(() => undefined)) throw new Error('A smoke attempt owns this prepared night; wait for its report')
  validatePlan(plan); await verifySource(plan.source)
  const readiness = JSON.parse(await readFile(join(directory, 'readiness.json'), 'utf8'))
  const hash = digest(JSON.stringify(plan))
  if (!readiness.ready || readiness.plan !== hash || readiness.source !== plan.source.hash) throw new Error('A passing smoke check of this exact plan and snapshot is required')
  if (plan.cases.some(item => item.scenario !== 'evals/fixtures/lifecycle.ts') && !process.env.OPENROUTER_API_KEY) throw new Error('OPENROUTER_API_KEY is required')
  const initialUSD = await preparationCost(directory)
  if (remainingUSD(plan.budgetUSD, initialUSD) === '0') throw new Error('The prepared night budget has already been spent')
  const admission = await open(join(directory, 'started.json'), 'wx', 0o600)
  try {await admission.writeFile(JSON.stringify({at: new Date().toISOString(), plan: hash, initialUSD})); await admission.sync()} finally {await admission.close()}
  const log = await open(join(directory, 'supervisor.log'), 'ax', 0o600)
  const system = Object.fromEntries(['PATH', 'HOME', 'LANG', 'LC_ALL', 'SystemRoot', 'WINDIR', 'WSL_INTEROP', 'WSL_DISTRO_NAME', 'BERRY_WORKLOAD_ID', 'BERRY_WORKLOAD_SESSION', 'BERRY_WORKLOAD_CGROUP_PARENT', 'BERRY_WORKLOAD_DOCKER_HOST', 'BERRY_WORKLOAD_TELEMETRY', 'BERRY_WORKLOAD_WORKERS'].flatMap(key => process.env[key] ? [[key, process.env[key]!]] : []))
  const command = plan.cpuSet ? '/usr/bin/taskset' : process.execPath
  const parameters = [...(plan.cpuSet ? ['-c', plan.cpuSet, process.execPath] : []), join(plan.source.directory, 'evals/nightly/worker.ts'), directory]
  const child = spawn(command, parameters, {
    cwd: plan.source.directory, env: {...system, ...environment()}, detached: true, stdio: ['ignore', log.fd, log.fd]})
  const completion = new Promise<number>(resolve => child.once('close', code => resolve(code ?? 125)))
  let failure: Error | undefined
  child.once('error', error => {failure = error}); child.unref(); await log.close()
  let owner: ProcessIdentity | undefined
  for (let count = 0; count < 100; count++) {
    if (failure) throw failure
    owner = await readFile(join(directory, 'owner.json'), 'utf8').then(JSON.parse).catch(() => undefined)
    if (owner) break
    await delay(100)
  }
  if (!owner || !await alive(owner)) throw new Error('Detached supervisor did not become ready; inspect supervisor.log and night.json')
  console.log(JSON.stringify({directory, pid: owner.pid, status: 'launched', statusCommand: `npm run eval:nightly -- status ${directory}`}, null, 2))
  if (process.env.BERRY_WORKLOAD_ID) {
    console.log('The guarded nightly supervisor remains attached for its complete lifetime.')
    child.ref()
    for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => child.kill(signal))
    process.exitCode = await completion
  }
} else if ((operation === 'status' || operation === 'stop') && selected) {
  const directory = resolve(selected)
  if (operation === 'stop') await writeFile(join(directory, 'stop'), new Date().toISOString(), {flag: 'wx', mode: 0o600}).catch(error => {if (error.code !== 'EEXIST') throw error})
  const owner = await readFile(join(directory, 'owner.json'), 'utf8').then(JSON.parse).catch(() => undefined)
  const report = await readFile(join(directory, 'night.json'), 'utf8').then(JSON.parse).catch(() => undefined)
  const heartbeat = await readFile(join(directory, 'heartbeat.json'), 'utf8').then(JSON.parse).catch(() => undefined)
  const running = owner ? await alive(owner) : false
  const activeIds: string[] = Array.isArray(report?.active) ? report.active : report?.active ? [report.active] : []
  const active = await Promise.all(activeIds.map(async id => ({id, usage: await readUsage(join(directory, 'trials', id))})))
  // Version two reports already include live observations. Replace each active
  // observation by its latest read; never add the same trial's cost twice.
  let estimatedUSD = report?.estimatedUSD ?? '0'
  if (report?.version === 2) for (const item of active) {
    const retained = report.trials.find((trial: {id: string}) => trial.id === item.id)?.usage?.usage.usd ?? '0'
    estimatedUSD = addUSD(remainingUSD(estimatedUSD, retained), item.usage?.usage.usd ?? retained)
  }
  else for (const item of active) estimatedUSD = addUSD(estimatedUSD, item.usage?.usage.usd ?? '0')
  console.log(JSON.stringify({directory, running, status: report?.status === 'running' && !running ? 'supervisor-lost' : report?.status ?? 'prepared',
    active: active.map(item => ({id: item.id, usageAt: item.usage?.at, estimatedUSD: item.usage?.usage.usd, pending: item.usage?.usage.pending, unknown: item.usage?.usage.unknown})),
    estimatedUSD, budgetUSD: report?.budgetUSD, parallelism: report?.parallelism, desktopParallelism: report?.desktopParallelism,
    heartbeat: heartbeat?.at, reason: report?.reason, report: join(directory, 'report.md'), stopRequested: operation === 'stop'}, null, 2))
} else throw new Error('Usage: npm run eval:nightly -- prepare <api|full|faults> [--desktop directory] [--hours 8] [--budget-usd 300] [--parallelism 4] [--desktop-parallelism 2] | smoke <directory> | start <directory> | status <directory> | stop <directory>')
