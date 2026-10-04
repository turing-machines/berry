import {execFileSync} from 'node:child_process'
import {mkdir, readFile, realpath, statfs, writeFile} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {addUSD, atLeastUSD} from '../../machine/models/cost.ts'
import {digest, Redactor, writeJson} from '../evidence.ts'
import {lease} from '../lease.ts'
import {nightlyConnections} from '../profile.ts'
import {runTrial, type TrialReport} from '../runner.ts'
import {scenario} from '../scenario.ts'
import {type Snapshot} from '../snapshot.ts'
import {prepareDesktop, hostPath, windowsPath, type DesktopRuntime} from '../windows/platform.ts'
import type {NightCase} from './catalog.ts'
import {keepAwake} from './power.ts'
import {coverage} from './coverage.ts'

export type NightPlan = Readonly<{
  version: 1; source: Snapshot; resourceDirectory: string; resource: string
  durationMs: number; budgetUSD: string; minimumFreeBytes: number; cases: readonly NightCase[]
  desktop?: Readonly<{directory: string; node: string; identity: string}>
  browser?: Readonly<{directory: string; executable: string; hash: string}>
  preventIdleSleep?: boolean
  cpuSet?: string
}>
export type NightResult = {id: string; scenario: string; directory: string; boundary: string; modelMode: string;
  status: TrialReport['status'] | 'not-run' | 'running'; reason?: string; report?: TrialReport; usage?: UsageObservation}
type UsageObservation = {at: string; finalized: boolean; usage: {usd: string; completed: number; unknown: number; pending: number; outstanding: number; unpriced: number}}
export type NightReport = {version: 1; source: string; plan: string; started: string; deadline: string; finished?: string;
  status: 'running' | 'completed' | 'stopped' | 'error'; reason?: string; active: string | null; budgetUSD: string; estimatedUSD: string; trials: NightResult[]}

export function validatePlan(plan: NightPlan) {
  if (plan.version !== 1 || !Number.isSafeInteger(plan.durationMs) || plan.durationMs < 1000 || plan.durationMs > 86400000
    || !Number.isSafeInteger(plan.minimumFreeBytes) || plan.minimumFreeBytes < 0 || !plan.resource || !plan.cases.length || plan.cases.length > 200
    || new Set(plan.cases.map(item => item.id)).size !== plan.cases.length
    || plan.cases.some(item => !/^[a-z0-9][a-z0-9._-]{0,95}$/.test(item.id) || !plan.source.files[item.scenario])) throw new Error('Invalid nightly plan')
  if (addUSD(plan.budgetUSD, '0') === '0') throw new Error('A positive nightly budget is required')
  if (plan.cpuSet !== undefined && !/^\d+(,\d+){0,3}$/.test(plan.cpuSet)) throw new Error('Nightly CPU selection must name at most four Linux CPUs')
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
  const value = await readFile(join(directory, 'usage.json'), 'utf8').then(JSON.parse).catch(error => {if (error.code !== 'ENOENT') throw error})
  if (!value) return undefined
  if (typeof value.finalized !== 'boolean' || typeof value.usage?.usd !== 'string'
    || ['completed', 'unknown', 'pending', 'outstanding', 'unpriced'].some(key => !Number.isSafeInteger(value.usage[key]) || value.usage[key] < 0)) throw new Error('Invalid retained Usage observation')
  addUSD(value.usage.usd, '0')
  return value
}

function render(report: NightReport): string {
  const counts = Object.fromEntries(['pass', 'fail', 'inconclusive', 'error', 'interrupted', 'not-run'].map(status => [status, report.trials.filter(item => item.status === status).length]))
  const failures = report.trials.filter(item => !['pass', 'not-run', 'running'].includes(item.status)).map(item => {
    const error = item.report?.errors[0], grade = item.report?.assessment?.grades.find(grade => grade.required && grade.status !== 'pass')
    return `- ${item.id}: ${item.reason ?? (error ? error.phase + ': ' + error.message : grade?.explanation ?? 'Inspect retained assessment and evidence.')}`
  })
  return `# Nightly evaluation report\n\nStatus: ${report.status}. ${report.reason ?? ''}\n\nSource: ${report.source}\n\nModels: ${nightlyConnections.join(', ')}.\n\nEstimated model cost: $${report.estimatedUSD} of $${report.budgetUSD}. Usage is a catalog estimate, not an invoice; in-flight requests may exceed the threshold.\n\nStarted: ${report.started}. Deadline: ${report.deadline}.\n\nCounts: ${JSON.stringify(counts)}\n\n| Case | Boundary | Models | Result | Evidence |\n| --- | --- | --- | --- | --- |\n` + report.trials.map(item => `| ${item.id} | ${item.boundary} | ${item.modelMode} | ${item.status}${item.reason ? ': ' + item.reason.replaceAll('|', '/') : ''} | [trial](${item.directory}) |`).join('\n')
    + '\n\nFailures and unknown effects are retained without automatic replay. API and contract witnesses do not establish desktop product quality. Proposed families without an executable case remain coverage gaps; see evals/nightly/scenarios.md.\n'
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
  const report: NightReport = {version: 1, source: plan.source.hash, plan: digest(JSON.stringify(plan)), started: new Date(started).toISOString(),
    deadline: new Date(deadline).toISOString(), status: 'running', active: null, budgetUSD: plan.budgetUSD, estimatedUSD: addUSD(initialUSD, '0'), trials: []}
  const persist = async () => {
    await writeJson(join(directory, 'night.json'), report)
    await writeJson(join(directory, 'coverage.json'), {source: plan.source.hash, obligations: coverage(report.trials)})
    await writeFile(join(directory, 'report.md'), render(report), {mode: 0o600})
  }
  const releases: (() => Promise<void>)[] = []
  let timer: ReturnType<typeof setTimeout> | undefined, pulse: Promise<void> = Promise.resolve(), ending = false
  let power: Awaited<ReturnType<typeof keepAwake>> | undefined
  const stop = (reason: string) => {report.reason ??= reason; controller.abort(new Error(reason))}
  const watch = async () => {
    await writeJson(join(directory, 'heartbeat.json'), {pid: process.pid, at: new Date().toISOString(), active: report.active, deadline: report.deadline})
    if (Date.now() >= deadline) stop('Night deadline reached')
    if (power && !power.healthy()) stop('Windows idle-sleep lease was lost')
    if (await readFile(join(directory, 'stop'), 'utf8').catch(() => undefined) !== undefined) stop('Stop requested')
    for (const path of [directory, ...(plan.desktop ? [plan.desktop.directory] : [])]) {
      if (await freeBytes(path) < plan.minimumFreeBytes) stop('Free disk space is below the configured reserve: ' + path)
    }
    if (!ending) timer = setTimeout(() => {pulse = watch().catch(error => stop(redactor.error(error)))}, 2000)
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
      const desktop = await prepareDesktop(source, plan.desktop.directory, plan.desktop.node, join(await realpath(join(source, 'clients/app/node_modules')), 'berry-evaluation-anchor.cjs'))
      if (desktop.identity !== plan.desktop.identity) throw new Error('Prepared Windows distribution changed; prepare and smoke a new night')
      const lock = JSON.parse(await readFile(join(source, 'clients/app/package-lock.json'), 'utf8'))
      if (lock.packages?.['node_modules/@playwright/test']?.version !== desktop.playwrightVersion) throw new Error('Desktop Playwright differs from the source lockfile')
      runtime = {...desktop, dependencies: windowsPath(join(await realpath(join(source, 'node_modules')), 'berry-evaluation-anchor.cjs'))}
      releases.push(await lease('windows-desktop', directory, hostPath(desktop.root), AbortSignal.any([controller.signal, AbortSignal.timeout(60000)])))
      await writeJson(join(directory, 'desktop.json'), runtime)
    }
    for (const [index, item] of report.trials.entries()) {
      if (controller.signal.aborted) break
      if (atLeastUSD(report.estimatedUSD, plan.budgetUSD)) {stop('Estimated model budget reached'); break}
      // Leave bounded collection and grading time instead of dispatching a job
      // with only seconds of usable time at the end of the night.
      const available = deadline - Date.now() - 90000
      if (available < 1000) {stop('Insufficient time for another trial and finalization'); break}
      report.active = item.id; item.status = 'running'; await persist()
      try {
        item.report = await runTrial(plan.source, item.directory, {scenario: item.scenario, input: plan.cases[index]!.input ?? {},
          environment, signal: controller.signal, timeoutMs: Math.min(available, 7200000), requireIsolation: true,
          executionProfile: {models: 'deepseek-flash', budgetUSD: remainingUSD(plan.budgetUSD, report.estimatedUSD)},
          ...(plan.browser ? {browserDirectory: plan.browser.directory} : {}),
          ...(item.boundary === 'desktop' && runtime ? {runtime} : {})})
        item.status = item.report.status
      } catch (error) {item.status = 'error'; item.reason = redactor.error(error)}
      const usage = await readUsage(item.directory)
      if (usage) item.usage = usage
      if (item.modelMode === 'live' || usage) {
        if (item.usage) report.estimatedUSD = addUSD(report.estimatedUSD, item.usage.usage.usd)
        if (!item.usage?.finalized || item.usage.usage.unknown || item.usage.usage.outstanding || item.usage.usage.unpriced) stop('Missing, unfinished or unknown model charges: ' + item.id)
      }
      report.active = null; await persist()
    }
    report.status = controller.signal.aborted ? 'stopped' : 'completed'
    if (signal?.aborted) report.reason ??= 'Interrupted by supervisor signal'
  } catch (error) {report.status = controller.signal.aborted ? 'stopped' : 'error'; report.reason ??= redactor.error(error)}
  finally {
    ending = true; clearTimeout(timer); await pulse; clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
    for (const release of releases.reverse()) {
      try {await release()} catch (error) {report.status = 'error'; report.reason = redactor.error(error)}
    }
    for (const item of report.trials) if (item.status === 'not-run') item.reason = report.reason ?? 'Not reached'
    report.active = null; report.finished = new Date().toISOString(); await persist()
  }
  return report
}

export function resourceDirectory(root: string) {
  return resolve(root, execFileSync('git', ['rev-parse', '--git-common-dir'], {cwd: root, encoding: 'utf8'}).trim(), 'berry-eval-leases')
}
