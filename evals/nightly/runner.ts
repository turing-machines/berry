import {execFileSync} from 'node:child_process'
import {mkdir, readFile, realpath, statfs, writeFile} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {addUSD, atLeastUSD} from '../../machine/models/cost.ts'
import {digest, Redactor, writeJson} from '../evidence.ts'
import {lease} from '../lease.ts'
import {nightlyConnections} from '../profile.ts'
import {runTrial, type TrialReport, type RunOptions} from '../runner.ts'
import {scenario} from '../scenario.ts'
import {type Snapshot} from '../snapshot.ts'
import {prepareDesktop, hostPath, windowsPath, type DesktopRuntime} from '../windows/platform.ts'
import type {NightCase} from './catalog.ts'
import {keepAwake} from './power.ts'
import {coverage, coverageSummary} from './coverage.ts'

export type NightPlan = Readonly<{
  version: 1; source: Snapshot; resourceDirectory: string; resource: string
  durationMs: number; budgetUSD: string; minimumFreeBytes: number; cases: readonly NightCase[]
  desktop?: Readonly<{directory: string; node: string; identity: string}>
  browser?: Readonly<{directory: string; executable: string; hash: string}>
  preventIdleSleep?: boolean
  cpuSet?: string
  parallelism?: number
  desktopParallelism?: number
  campaign?: boolean
  docker?: RunOptions['docker']
}>
export type NightResult = {id: string; scenario: string; directory: string; boundary: string; modelMode: string;
  status: TrialReport['status'] | 'not-run' | 'running'; reason?: string; report?: TrialReport; usage?: UsageObservation;
  budgetUSD?: string; accountingHold?: string; family?: string; round?: number; input?: Readonly<Record<string, unknown>>; started?: string; finished?: string; exclusive?: boolean}
type UsageObservation = {at: string; finalized: boolean; usage: {usd: string; completed: number; unknown: number; pending: number; outstanding: number; unpriced: number}}
export type NightReport = {version: 2; source: string; plan: string; started: string; deadline: string; finished?: string;
  status: 'running' | 'completed' | 'stopped' | 'error'; reason?: string; active: string[]; budgetUSD: string; estimatedUSD: string; heldUSD: string;
  parallelism: number; desktopParallelism: number; peakActive: number; peakDesktopActive: number; trials: NightResult[]}

export function validatePlan(plan: NightPlan) {
  if (plan.version !== 1 || !Number.isSafeInteger(plan.durationMs) || plan.durationMs < 1000 || plan.durationMs > 86400000
    || !Number.isSafeInteger(plan.minimumFreeBytes) || plan.minimumFreeBytes < 0 || !plan.resource || !plan.cases.length || plan.cases.length > 200
    || new Set(plan.cases.map(item => item.id)).size !== plan.cases.length
    || plan.cases.some(item => !/^[a-z0-9][a-z0-9._-]{0,95}$/.test(item.id) || !plan.source.files[item.scenario])) throw new Error('Invalid nightly plan')
  if (addUSD(plan.budgetUSD, '0') === '0') throw new Error('A positive nightly budget is required')
  if (plan.cpuSet !== undefined && !/^\d+(,\d+){0,3}$/.test(plan.cpuSet)) throw new Error('Nightly CPU selection must name at most four Linux CPUs')
  const parallelism = plan.parallelism ?? 1, desktop = plan.desktopParallelism ?? 1
  if (!Number.isInteger(parallelism) || parallelism < 1 || parallelism > 4
    || !Number.isInteger(desktop) || desktop < 1 || desktop > parallelism) throw new Error('Nightly concurrency requires 1–4 total workers and no more desktop workers than total workers')
  if (plan.campaign !== undefined && typeof plan.campaign !== 'boolean') throw new Error('Invalid campaign policy')
  if (plan.docker !== undefined && (!plan.docker.socket.startsWith('/') || !Number.isSafeInteger(plan.docker.device)
    || !Number.isSafeInteger(plan.docker.inode))) throw new Error('Invalid prepared Docker resource')
  if (plan.cases.some(item => item.repeat !== undefined && typeof item.repeat !== 'boolean')) throw new Error('Invalid repetition policy')
  if (plan.cases.some(item => item.exclusive !== undefined && typeof item.exclusive !== 'boolean')) throw new Error('Invalid exclusive case policy')
}

// Arithmetic on observations of the existing Usage owner, never token estimates
// inferred by this scheduler. Preserve sub-cent decimal precision.
export function remainingUSD(budget: string, spent: string): string {
  if (atLeastUSD(spent, budget)) return '0'
  const places = Math.max(budget.split('.')[1]?.length ?? 0, spent.split('.')[1]?.length ?? 0)
  const units = (value: string) => {const [whole, part = ''] = value.split('.'); return BigInt(whole! + part.padEnd(places, '0'))}
  const value = (units(budget) - units(spent)).toString().padStart(places + 1, '0')
  return addUSD(places ? value.slice(0, -places) + '.' + value.slice(-places) : value, '0')
}

// Reserve disjoint dispatch thresholds before admitting concurrent machines.
// Unspent allocation becomes available only after final Usage is collected.
export function shareUSD(value: string, parts: number): string {
  value = addUSD(value, '0')
  if (!Number.isSafeInteger(parts) || parts < 1) throw new Error('Invalid budget share count')
  const [whole, fraction = ''] = value.split('.'), places = Math.max(12, fraction.length)
  const units = BigInt(whole! + fraction.padEnd(places, '0')) / BigInt(parts)
  const text = units.toString().padStart(places + 1, '0')
  return addUSD(text.slice(0, -places) + '.' + text.slice(-places), '0')
}

export async function verifySource(source: Snapshot) {
  for (const [name, hash] of Object.entries(source.files)) {
    if (digest(await readFile(join(source.directory, name))) !== hash) throw new Error('Prepared source changed: ' + name)
  }
  if (digest(JSON.stringify(source.files)) !== source.hash) throw new Error('Invalid prepared source identity')
}

export async function freeBytes(directory: string) {
  const info = await statfs(directory, {bigint: true})
  return Number(info.bavail * info.bsize)
}

export async function readUsage(directory: string): Promise<UsageObservation | undefined> {
  const read = (path: string) => readFile(path, 'utf8').then(JSON.parse).catch(error => {if (error.code !== 'ENOENT') throw error})
  let value = await read(join(directory, 'usage.json'))
  if (!value) {
    const manifest = await read(join(directory, 'manifest.json'))
    if (manifest?.desktop) value = await read(join(hostPath(manifest.desktop.root), 'trials', manifest.id, 'usage.json'))
  }
  if (!value) return undefined
  if (typeof value.at !== 'string' || !Number.isFinite(Date.parse(value.at)) || typeof value.finalized !== 'boolean' || typeof value.usage?.usd !== 'string'
    || ['completed', 'unknown', 'pending', 'outstanding', 'unpriced'].some(key => !Number.isSafeInteger(value.usage[key]) || value.usage[key] < 0)) throw new Error('Invalid retained Usage observation')
  addUSD(value.usage.usd, '0')
  return value
}

function render(report: NightReport): string {
  const counts = Object.fromEntries(['pass', 'fail', 'inconclusive', 'error', 'interrupted', 'not-run'].map(status => [status, report.trials.filter(item => item.status === status).length]))
  const failures = report.trials.filter(item => !['pass', 'not-run', 'running'].includes(item.status)).map(item => {
    const error = item.report?.errors[0], grade = item.report?.assessment?.grades.find(grade => grade.required && grade.status !== 'pass')
    return `- ${item.id}: ${item.accountingHold ?? item.reason ?? (error ? error.phase + ': ' + error.message : grade?.explanation ?? 'Inspect retained assessment and evidence.')}`
  })
  return `# Nightly evaluation report\n\nStatus: ${report.status}. ${report.reason ?? ''}\n\nSource: ${report.source}\n\nModels: ${nightlyConnections.join(', ')}.\n\nEstimated model cost: $${report.estimatedUSD} of $${report.budgetUSD}. Additional allocation held for unresolved charges: $${report.heldUSD}. Usage is a catalog estimate, not an invoice; in-flight requests may exceed the threshold.\n\nStarted: ${report.started}. Deadline: ${report.deadline}.\n\nCounts: ${JSON.stringify(counts)}\n\n| Case | Boundary | Models | Result | Evidence |\n| --- | --- | --- | --- | --- |\n` + report.trials.map(item => `| ${item.id} | ${item.boundary} | ${item.modelMode} | ${item.status}${item.reason ? ': ' + item.reason.replaceAll('|', '/') : ''} | [trial](${item.directory}) |`).join('\n')
    + '\n\nFailures and unknown effects are retained without automatic replay. API and contract witnesses do not establish desktop product quality. Proposed families without an executable case remain coverage gaps; see evals/nightly/scenarios.md.\n'
    + `\nConcurrency: ${report.parallelism} total, at most ${report.desktopParallelism} desktop; observed peaks ${report.peakActive} total and ${report.peakDesktopActive} desktop. Active: ${report.active.join(', ') || 'none'}.\n`
    + (failures.length ? '\n## Findings requiring inspection\n\n' + failures.join('\n') + '\n' : '')
}

export async function runNight(plan: NightPlan, directory: string, environment: Readonly<Record<string, string>>, signal?: AbortSignal, initialUSD = '0'): Promise<NightReport> {
  validatePlan(plan)
  await verifySource(plan.source)
  if (plan.browser && digest(await readFile(plan.browser.executable)) !== plan.browser.hash) throw new Error('Prepared browser executable changed')
  await mkdir(directory, {recursive: true})
  const controller = new AbortController(), started = Date.now(), deadline = started + plan.durationMs
  const redactor = new Redactor(Object.values(environment))
  const abort = () => controller.abort(signal?.reason ?? new Error('Nightly run stopped'))
  signal?.addEventListener('abort', abort, {once: true})
  if (signal?.aborted) abort()
  const parallelism = plan.parallelism ?? 1, desktopParallelism = plan.desktopParallelism ?? 1
  const report: NightReport = {version: 2, source: plan.source.hash, plan: digest(JSON.stringify(plan)), started: new Date(started).toISOString(),
    deadline: new Date(deadline).toISOString(), status: 'running', active: [], budgetUSD: plan.budgetUSD, estimatedUSD: addUSD(initialUSD, '0'), heldUSD: '0',
    parallelism, desktopParallelism, peakActive: 0, peakDesktopActive: 0, trials: []}
  type Completion = {item: NightResult; result?: TrialReport; error?: string}
  const active = new Map<string, {item: NightResult; done: Promise<Completion>; controller: AbortController}>()
  const observedUSD = () => report.trials.reduce((sum, item) => addUSD(sum, item.usage?.usage.usd ?? '0'), initialUSD)
  let writes: Promise<void> = Promise.resolve()
  const persist = () => {
    report.active = report.trials.filter(item => item.status === 'running').map(item => item.id)
    report.estimatedUSD = observedUSD()
    report.heldUSD = report.trials.reduce((sum, item) => addUSD(sum, item.accountingHold
      ? remainingUSD(item.budgetUSD!, item.usage?.usage.usd ?? '0') : '0'), '0')
    // Heartbeats and completions share one ordered writer. Capture each view
    // before asynchronous IO so files never mix different accounting revisions.
    const view: NightReport = JSON.parse(JSON.stringify(report))
    writes = writes.then(async () => {
      await writeJson(join(directory, 'night.json'), view)
      await writeJson(join(directory, 'coverage.json'), {source: plan.source.hash, summary: coverageSummary(view.trials), obligations: coverage(view.trials)})
      await writeFile(join(directory, 'report.md'), render(view), {mode: 0o600})
    })
    return writes
  }
  const releases: (() => Promise<void>)[] = []
  let timer: ReturnType<typeof setTimeout> | undefined, pulse: Promise<void> = Promise.resolve(), ending = false
  let power: Awaited<ReturnType<typeof keepAwake>> | undefined
  const stop = (reason: string) => {report.reason ??= reason; controller.abort(new Error(reason))}
  const watch = async () => {
    for (const {item, controller: trial} of [...active.values()]) {
      let failure: string | undefined
      try {
        const usage = await readUsage(item.directory)
        if (!active.has(item.id) || item.status !== 'running') continue
        if (usage) item.usage = usage
        if (usage?.usage.unknown || usage?.usage.unpriced) failure = 'Unknown or unpriced model charges'
        else if (item.modelMode === 'live' && Date.now() - Date.parse(item.usage?.at ?? item.started!) > 60000)
          failure = 'Model accounting has not been observed for 60 seconds'
      } catch (error) {failure = 'Unreadable model accounting: ' + redactor.error(error)}
      if (failure) {
        item.accountingHold ??= failure
        trial.abort(new Error(failure))
      }
    }
    if (atLeastUSD(observedUSD(), plan.budgetUSD)) stop('Estimated model budget reached')
    await persist()
    await writeJson(join(directory, 'heartbeat.json'), {pid: process.pid, at: new Date().toISOString(), active: [...active.keys()], deadline: report.deadline})
    if (Date.now() >= deadline) stop('Night deadline reached')
    if (power && !power.healthy()) stop('Windows idle-sleep lease was lost')
    if (await readFile(join(directory, 'stop'), 'utf8').catch(() => undefined) !== undefined) stop('Stop requested')
    for (const path of [directory, ...(plan.desktop ? [plan.desktop.directory] : [])]) {
      if (await freeBytes(path) < plan.minimumFreeBytes) stop('Free disk space is below the configured reserve: ' + path)
    }
    if (!ending) timer = setTimeout(() => {pulse = watch().catch(error => stop(redactor.error(error)))}, 2000)
  }
  const complete = async ({item, result, error}: Completion) => {
    // Keep the entire threshold reserved until the worker has completed its
    // collection, cleanup and grading. Never refund an unfinished observation.
    item.status = result?.status ?? 'error'
    if (result) item.report = result
    if (error) item.reason = error
    try {
      const usage = await readUsage(item.directory)
      if (usage) item.usage = usage
      if (item.modelMode === 'live' || item.usage) {
        if (!item.usage?.finalized || item.usage.usage.pending || item.usage.usage.unknown || item.usage.usage.outstanding || item.usage.usage.unpriced)
          item.accountingHold ??= 'Missing, unfinished or unknown final model charges'
        else delete item.accountingHold
      }
    } catch (error) {item.accountingHold = 'Unreadable final model accounting: ' + redactor.error(error)}
    finally {active.delete(item.id); item.finished = new Date().toISOString()}
    if (atLeastUSD(observedUSD(), plan.budgetUSD)) stop('Estimated model budget reached')
    await persist()
  }
  try {
    for (const item of plan.cases) {
      const definition = scenario((await import(pathToFileURL(join(plan.source.directory, item.scenario)).href)).default)
      report.trials.push({...item, directory: join(directory, 'trials', item.id), boundary: definition.boundary, modelMode: definition.modelMode, status: 'not-run'})
    }
    await persist(); await watch()
    if (plan.preventIdleSleep) {
      power = await keepAwake(deadline + 60000)
      releases.push(() => power!.close())
      await writeJson(join(directory, 'power.json'), {pid: power.pid, at: new Date().toISOString(), scope: 'Prevent Windows automatic idle sleep until supervisor close or deadline; no display or persistent power setting changes'})
    }
    releases.push(await lease(plan.resource, directory, plan.resourceDirectory, AbortSignal.any([controller.signal, AbortSignal.timeout(Math.max(1, Math.min(3600000, deadline - Date.now())))])))
    let runtime: DesktopRuntime & {dependencies: string} | undefined
    if (report.trials.some(item => item.boundary === 'desktop')) {
      if (!plan.desktop) throw new Error('Desktop cases require a pinned Windows distribution')
      const source = plan.source.directory
      const desktop = await prepareDesktop(source, plan.desktop.directory, plan.desktop.node, join(source, 'clients/app/node_modules'))
      if (desktop.identity !== plan.desktop.identity) throw new Error('Prepared Windows distribution changed; prepare and smoke a new night')
      const lock = JSON.parse(await readFile(join(source, 'clients/app/package-lock.json'), 'utf8'))
      if (lock.packages?.['node_modules/@playwright/test']?.version !== desktop.playwrightVersion) throw new Error('Desktop Playwright differs from the source lockfile')
      runtime = {...desktop, dependencies: windowsPath(join(await realpath(join(source, 'node_modules')), 'berry-evaluation-anchor.cjs'))}
      releases.push(await lease('windows-desktop', directory, hostPath(desktop.root), AbortSignal.any([controller.signal, AbortSignal.timeout(60000)])))
      await writeJson(join(directory, 'desktop.json'), runtime)
    }
    while (report.trials.some(item => item.status === 'not-run') || active.size || plan.campaign && !controller.signal.aborted) {
      while (!controller.signal.aborted && active.size < parallelism) {
        const running = [...active.values()].map(job => job.item)
        if (running.some(item => item.exclusive)) break
        const desktopActive = running.filter(item => item.boundary === 'desktop').length
        let index = report.trials.findIndex(item => item.status === 'not-run'
          && (!item.exclusive || !active.size) && (item.boundary !== 'desktop' || desktopActive < desktopParallelism))
        if (index < 0 && plan.campaign && !report.trials.some(trial => trial.status === 'not-run') && report.trials.length < 2000) {
          // Each declared campaign family receives a different deterministic
          // dataset in a fresh machine. Earlier failures and uncertain receipts
          // remain retained; neither accepted calls nor original inputs replay.
          const candidates = plan.cases.filter(item => item.repeat).flatMap(item => {
            const attempts = report.trials.filter(trial => (trial.family ?? trial.id) === item.id)
            const last = attempts.at(-1)!
            return [{item, last, count: attempts.length}]
          }).filter(({item, last}) => (!item.exclusive || !active.size) && (last.boundary !== 'desktop' || desktopActive < desktopParallelism))
            .sort((a, b) => a.count - b.count)
          const next = candidates[0]
          if (next) {
            const round = next.count + 1
            report.trials.push({...next.item, family: next.item.id, round, id: next.item.id + '.round-' + round,
              input: {...next.item.input, seed: round}, directory: join(directory, 'trials', next.item.id + '.round-' + round),
              boundary: next.last.boundary, modelMode: next.last.modelMode, status: 'not-run'})
            index = report.trials.length - 1
          }
        }
        if (index < 0 && plan.campaign && report.trials.length >= 2000 && !active.size) stop('Campaign trial limit reached')
        if (index < 0) break
        const item = report.trials[index]!
        // Allocation and accounting are different: reserve disjoint thresholds
        // from the remaining night budget, and report only real Usage readings.
        const committed = report.trials.reduce((sum, trial) => addUSD(sum, active.has(trial.id) || trial.accountingHold
          ? atLeastUSD(trial.usage?.usage.usd ?? '0', trial.budgetUSD!) ? trial.usage!.usage.usd : trial.budgetUSD!
          : trial.usage?.usage.usd ?? '0'), initialUSD)
        const availableUSD = remainingUSD(plan.budgetUSD, committed)
        if (availableUSD === '0') {
          if (!active.size) stop('Model budget is spent or reserved for unresolved charges')
          break
        }
        // Campaigns reserve a fair share for the remaining portfolio, so four
        // early unknown charges cannot consume the entire night allocation.
        // Ordinary finite batches retain the existing concurrent share policy.
        const slots = plan.campaign ? Math.max(parallelism, report.trials.filter(trial => trial.status === 'not-run').length)
          : item.exclusive ? 1 : Math.min(parallelism - active.size, report.trials.filter(trial => trial.status === 'not-run').length)
        const budgetUSD = shareUSD(availableUSD, slots)
        if (budgetUSD === '0') {stop('Remaining model budget is too small to allocate'); break}
        const available = deadline - Date.now() - 90000
        if (available < 1000) {stop('Insufficient time for another trial and finalization'); break}
        item.status = 'running'; item.budgetUSD = budgetUSD; item.started = new Date().toISOString()
        await persist()
        if (controller.signal.aborted) {item.status = 'not-run'; delete item.started; delete item.budgetUSD; break}
        const trialController = new AbortController()
        const done = runTrial(plan.source, item.directory, {scenario: item.scenario, input: item.input ?? {},
          environment, signal: AbortSignal.any([controller.signal, trialController.signal]), timeoutMs: Math.min(available, 7200000), requireIsolation: true,
          executionProfile: {models: 'deepseek-flash', budgetUSD},
          ...(plan.docker ? {docker: plan.docker} : {}),
          ...(plan.browser ? {browserDirectory: plan.browser.directory} : {}),
          ...(item.boundary === 'desktop' && runtime ? {runtime} : {})})
          .then(result => ({item, result}), error => ({item, error: redactor.error(error)}))
        active.set(item.id, {item, done, controller: trialController})
        report.peakActive = Math.max(report.peakActive, active.size)
        report.peakDesktopActive = Math.max(report.peakDesktopActive, [...active.values()].filter(job => job.item.boundary === 'desktop').length)
        await persist()
      }
      if (!active.size) break
      await complete(await Promise.race([...active.values()].map(job => job.done)))
    }
    report.status = controller.signal.aborted ? 'stopped' : 'completed'
    if (signal?.aborted) report.reason ??= 'Interrupted by supervisor signal'
  } catch (error) {report.status = controller.signal.aborted ? 'stopped' : 'error'; report.reason ??= redactor.error(error)}
  finally {
    if (active.size) {
      controller.abort(new Error(report.reason ?? 'Night supervisor finalizing'))
      for (const result of await Promise.all([...active.values()].map(job => job.done))) {
        try {await complete(result)} catch (error) {report.status = 'error'; report.reason ??= redactor.error(error)}
      }
    }
    ending = true; clearTimeout(timer); await pulse; clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
    for (const release of releases.reverse()) {
      try {await release()} catch (error) {report.status = 'error'; report.reason = redactor.error(error)}
    }
    for (const item of report.trials) if (item.status === 'not-run') item.reason = report.reason ?? 'Not reached'
    report.active = []; report.finished = new Date().toISOString(); await persist()
  }
  return report
}

export function resourceDirectory(root: string) {
  return resolve(root, execFileSync('git', ['rev-parse', '--git-common-dir'], {cwd: root, encoding: 'utf8'}).trim(), 'berry-eval-leases')
}
