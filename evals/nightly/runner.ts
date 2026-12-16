import {execFileSync} from 'node:child_process'
import {mkdir, readFile, statfs, writeFile} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import {addUSD, atLeastUSD, subtractUSD} from '../../utils/money.ts'
import {decimal, format} from '../../utils/decimal.ts'
import {digest, Redactor, writeJson} from '../evidence.ts'
import {lease} from '../lease.ts'
import {runTrial, type TrialReport, type RunOptions} from '../trial.ts'
import {repositoryScenario} from '../suite.ts'
import {verifySource} from '../snapshot.ts'
import {type Snapshot} from '../source.ts'
import {readUsage, unresolvedCharges, type UsageObservation} from '../usage-observation.ts'
import type {NightCase} from './catalog.ts'
import {keepAwake} from './power.ts'
import {coverage} from './coverage.ts'
import {workloadWorkers} from '../../scripts/workload.ts'

export type NightPlan = Readonly<{
  version: 1; source: Snapshot; resourceDirectory: string; resource: string
  durationMs: number; budgetUSD: string; minimumFreeBytes: number; cases: readonly NightCase[]
  browser?: Readonly<{directory: string; executable: string; hash: string}>
  preventIdleSleep?: boolean
  parallelism?: number
  campaign?: boolean
  docker?: RunOptions['docker']
}>
export type NightResult = {id: string; scenario: string; directory: string; boundary: string; modelMode: string;
  status: TrialReport['status'] | 'not-run' | 'running'; reason?: string; report?: TrialReport; usage?: UsageObservation;
  budgetUSD?: string; accountingHold?: string; family?: string; round?: number; input?: Readonly<Record<string, unknown>>; started?: string; finished?: string; exclusive?: boolean}
export type NightReport = {version: 1; source: string; plan: string; started: string; deadline: string; finished?: string;
  status: 'running' | 'completed' | 'stopped' | 'error'; reason?: string; active: string[]; budgetUSD: string; estimatedUSD: string; heldUSD: string;
  parallelism: number; peakActive: number; trials: NightResult[]}

export async function readNightReport(directory: string): Promise<NightReport> {
  const report = JSON.parse(await readFile(join(directory, 'night.json'), 'utf8'))
  if (report?.version !== 1 || !Array.isArray(report.active) || !Array.isArray(report.trials)
    || typeof report.estimatedUSD !== 'string') throw new Error('Invalid nightly report')
  return report
}

export function validatePlan(plan: NightPlan) {
  if (plan.version !== 1 || !Number.isSafeInteger(plan.durationMs) || plan.durationMs < 1000 || plan.durationMs > 86400000
    || !Number.isSafeInteger(plan.minimumFreeBytes) || plan.minimumFreeBytes < 0 || !plan.resource || !plan.cases.length || plan.cases.length > 200
    || new Set(plan.cases.map(item => item.id)).size !== plan.cases.length
    || plan.cases.some(item => !/^[a-z0-9][a-z0-9._-]{0,95}$/.test(item.id) || !plan.source.files[item.scenario])) throw new Error('Invalid nightly plan')
  if (addUSD(plan.budgetUSD, '0') === '0') throw new Error('A positive nightly budget is required')
  const admitted = workloadWorkers(), parallelism = plan.parallelism ?? admitted
  if (!Number.isSafeInteger(parallelism) || parallelism < 1) throw new Error('Nightly concurrency requires a positive worker count')
  if (plan.campaign !== undefined && typeof plan.campaign !== 'boolean') throw new Error('Invalid campaign policy')
  if (plan.docker !== undefined && (!plan.docker.socket.startsWith('/') || !Number.isSafeInteger(plan.docker.device)
    || !Number.isSafeInteger(plan.docker.inode))) throw new Error('Invalid prepared Docker resource')
  if (plan.cases.some(item => item.repeat !== undefined && typeof item.repeat !== 'boolean')) throw new Error('Invalid repetition policy')
  if (plan.cases.some(item => item.exclusive !== undefined && typeof item.exclusive !== 'boolean')) throw new Error('Invalid exclusive case policy')
  return {parallelism: Math.min(parallelism, admitted)}
}

// Arithmetic on observations of the existing Usage owner, never token estimates
// inferred by this scheduler. Preserve sub-cent decimal precision.
export function remainingUSD(budget: string, spent: string): string {
  return atLeastUSD(spent, budget) ? '0' : addUSD(subtractUSD(budget, spent), '0')
}

// Reserve disjoint dispatch thresholds before admitting concurrent runtimes.
// Unspent allocation becomes available only after final Usage is collected.
export function shareUSD(value: string, parts: number): string {
  const amount = decimal(addUSD(value, '0')), places = Math.max(12, amount.scale)
  if (!Number.isSafeInteger(parts) || parts < 1) throw new Error('Invalid budget share count')
  return addUSD(format(amount.units * 10n ** BigInt(places - amount.scale) / BigInt(parts), places), '0')
}

export {verifySource} from '../snapshot.ts'

export async function freeBytes(directory: string) {
  const info = await statfs(directory, {bigint: true})
  return Number(info.bavail * info.bsize)
}

export function accountingFailure(observation: UsageObservation | undefined, live: boolean, now = Date.now()): string | undefined {
  // Final Usage is a closed ledger, not a heartbeat. Grading can take minutes
  // after the subject exits; it cannot stale or cancel that completed execution.
  if (observation?.finalized) return undefined
  // Usage alone decides whether retained exposure allows another dispatch.
  // Unknown charges can have a finite reserve: aborting on their count cut off
  // the runtime's authorized connection recovery. Uncertainty keeps its reserve;
  // it is never refunded as though the call were free.
  if (observation?.usage.stopped) return 'Runtime Usage stopped monetary dispatch'
  // Startup is bounded by the trial deadline, and its entire allocation stays
  // reserved. The freshness deadline starts at the first accounting observation.
  if (live && observation && now - Date.parse(observation.at) > 60000)
    return 'Model accounting has not been observed for 60 seconds'
}

function render(report: NightReport): string {
  const counts = Object.fromEntries(['pass', 'fail', 'inconclusive', 'error', 'interrupted', 'not-run'].map(status => [status, report.trials.filter(item => item.status === status).length]))
  const failures = report.trials.filter(item => !['pass', 'not-run', 'running'].includes(item.status)).map(item => {
    const error = item.report?.errors[0], grade = item.report?.assessment?.grades.find(grade => grade.required && grade.status !== 'pass')
    return `- ${item.id}: ${item.accountingHold ?? item.reason ?? (error ? error.phase + ': ' + error.message : grade?.explanation ?? 'Inspect retained assessment and evidence.')}`
  })
  return `# Nightly evaluation report\n\nStatus: ${report.status}. ${report.reason ?? ''}\n\nSource: ${report.source}\n\nModel selection and actual provider calls are retained in each trial's evaluated assembly and History.\n\nEstimated model cost: $${report.estimatedUSD} of $${report.budgetUSD}. Additional allocation held for unresolved charges: $${report.heldUSD}. Usage is a catalog estimate, not an invoice; in-flight requests may exceed the threshold.\n\nStarted: ${report.started}. Deadline: ${report.deadline}.\n\nCounts: ${JSON.stringify(counts)}\n\n| Case | Boundary | Models | Result | Evidence |\n| --- | --- | --- | --- | --- |\n` + report.trials.map(item => `| ${item.id} | ${item.boundary} | ${item.modelMode} | ${item.status}${item.reason ? ': ' + item.reason.replaceAll('|', '/') : ''} | [trial](${item.directory}) |`).join('\n')
    + '\n\nFailures and unknown effects are retained without automatic replay.\n'
    + `\nConcurrency: ${report.parallelism} workers, observed peak ${report.peakActive}. Active: ${report.active.join(', ') || 'none'}.\n`
    + (failures.length ? '\n## Findings requiring inspection\n\n' + failures.join('\n') + '\n' : '')
}

export async function runNight(plan: NightPlan, directory: string, environment: Readonly<Record<string, string>>, signal?: AbortSignal, initialUSD = '0'): Promise<NightReport> {
  const {parallelism} = validatePlan(plan)
  await verifySource(plan.source)
  if (plan.browser && digest(await readFile(plan.browser.executable)) !== plan.browser.hash) throw new Error('Prepared browser executable changed')
  await mkdir(directory, {recursive: true})
  const controller = new AbortController(), started = Date.now(), deadline = started + plan.durationMs
  const redactor = new Redactor(Object.values(environment))
  const abort = () => controller.abort(signal?.reason ?? new Error('Nightly run stopped'))
  signal?.addEventListener('abort', abort, {once: true})
  if (signal?.aborted) abort()
  const startingUSD = addUSD(initialUSD, '0')
  const report: NightReport = {version: 1, source: plan.source.hash, plan: digest(JSON.stringify(plan)), started: new Date(started).toISOString(),
    deadline: new Date(deadline).toISOString(), status: 'running', active: [], budgetUSD: plan.budgetUSD, estimatedUSD: startingUSD, heldUSD: '0',
    parallelism, peakActive: 0, trials: []}
  type Completion = {item: NightResult; result?: TrialReport; error?: string}
  const active = new Map<string, {item: NightResult; done: Promise<Completion>; controller: AbortController}>()
  // A worker can exit before its final charge is readable. Its allocation
  // stays reserved until collection confirms the remaining exposure.
  const reserved = new Set<string>()
  const committedUSD = (item: NightResult) => {
    const exposure = item.usage?.usage.budget_estimate_usd ?? '0'
    const allocation = reserved.has(item.id) ? item.budgetUSD! : '0'
    return atLeastUSD(exposure, allocation) ? exposure : allocation
  }
  let writes: Promise<void> = Promise.resolve()
  // A heartbeat advances even when the retained trial observations stay the same.
  let reportChanged = true
  const stop = (reason: string) => {
    if (report.reason === undefined) {report.reason = reason; reportChanged = true}
    controller.abort(new Error(reason))
  }
  const persist = () => {
    report.active = []
    report.estimatedUSD = startingUSD
    report.heldUSD = '0'
    for (const item of report.trials) {
      if (item.status === 'running') report.active.push(item.id)
      if (item.usage) report.estimatedUSD = addUSD(report.estimatedUSD, item.usage.usage.usd)
      if (item.accountingHold) report.heldUSD = addUSD(report.heldUSD, remainingUSD(committedUSD(item), item.usage?.usage.usd ?? '0'))
    }
    if (atLeastUSD(report.estimatedUSD, plan.budgetUSD)) stop('Estimated model budget reached')
    // Heartbeats and completions share one ordered writer. Capture each view
    // before asynchronous IO so files never mix different accounting revisions.
    const view: NightReport = JSON.parse(JSON.stringify(report))
    reportChanged = false
    writes = writes.then(async () => {
      await writeJson(join(directory, 'night.json'), view)
      await writeJson(join(directory, 'coverage.json'), {source: plan.source.hash, ...coverage(view.trials)})
      await writeFile(join(directory, 'report.md'), render(view), {mode: 0o600})
    })
    return writes
  }
  const releases: (() => Promise<void>)[] = []
  let timer: ReturnType<typeof setTimeout> | undefined, pulse: Promise<void> = Promise.resolve(), ending = false
  let power: Awaited<ReturnType<typeof keepAwake>> | undefined
  const watch = async () => {
    for (const {item, controller: trial} of [...active.values()]) {
      let failure: string | undefined
      try {
        const usage = await readUsage(item.directory)
        if (!active.has(item.id) || item.status !== 'running') continue
        if (usage && !isDeepStrictEqual(usage, item.usage)) {item.usage = usage; reportChanged = true}
        failure = accountingFailure(item.usage, item.modelMode === 'live')
      } catch (error) {failure = 'Unreadable model accounting: ' + redactor.error(error)}
      if (failure && item.status === 'running' && !trial.signal.aborted) {
        item.accountingHold ??= failure
        reportChanged = true
        trial.abort(new Error(failure))
      }
    }
    await (reportChanged ? persist() : writes)
    await writeJson(join(directory, 'heartbeat.json'), {pid: process.pid, at: new Date().toISOString(), active: [...active.keys()], deadline: report.deadline})
    if (Date.now() >= deadline) stop('Night deadline reached')
    if (power && !power.healthy()) stop('Windows idle-sleep lease was lost')
    if (await readFile(join(directory, 'stop'), 'utf8').catch(() => undefined) !== undefined) stop('Stop requested')
    if (await freeBytes(directory) < plan.minimumFreeBytes) stop('Free disk space is below the configured reserve: ' + directory)
    if (!ending) timer = setTimeout(() => {pulse = watch().catch(error => stop(redactor.error(error)))}, 2000)
  }
  const complete = async ({item, result, error}: Completion) => {
    // Keep the entire threshold reserved until the worker has completed its
    // collection, cleanup and grading. Never refund an unfinished observation.
    item.status = result?.status ?? 'error'
    if (result) item.report = result
    if (error) item.reason = error
    try {
      const final = await readUsage(item.directory)
      if (final) {
        item.usage = final
        if (unresolvedCharges(item)) item.accountingHold ??= 'Unfinished or unknown final model charges'
        else delete item.accountingHold
        // A final bounded charge retains its own estimate in committedUSD.
        if (final.finalized && final.usage.pending === 0 && final.usage.uncovered === 0) reserved.delete(item.id)
      } else if (item.modelMode === 'live' || item.usage) item.accountingHold ??= 'Missing final model charges'
      else if (!item.accountingHold) reserved.delete(item.id)
    } catch (error) {item.accountingHold = 'Unreadable final model accounting: ' + redactor.error(error)}
    finally {active.delete(item.id); item.finished = new Date().toISOString()}
    await persist()
  }
  try {
    for (const item of plan.cases) {
      const definition = await repositoryScenario(plan.source.directory, item.scenario, path => Object.hasOwn(plan.source.files, path))
      report.trials.push({...item, directory: join(directory, 'trials', item.id), boundary: definition.boundary, modelMode: definition.modelMode, status: 'not-run'})
    }
    await watch()
    if (plan.preventIdleSleep) {
      power = await keepAwake(deadline + 60000)
      releases.push(() => power!.close())
      await writeJson(join(directory, 'power.json'), {pid: power.pid, at: new Date().toISOString(), scope: 'Prevent Windows automatic idle sleep until supervisor close or deadline; no display or persistent power setting changes'})
    }
    releases.push(await lease(plan.resource, directory, plan.resourceDirectory, AbortSignal.any([controller.signal, AbortSignal.timeout(Math.max(1, Math.min(3600000, deadline - Date.now())))])))
    while (report.trials.some(item => item.status === 'not-run') || active.size || plan.campaign && !controller.signal.aborted) {
      while (!controller.signal.aborted && active.size < parallelism) {
        const running = [...active.values()].map(job => job.item)
        if (running.some(item => item.exclusive)) break
        let index = report.trials.findIndex(item => item.status === 'not-run'
          && (!item.exclusive || !active.size))
        if (index < 0 && plan.campaign && !report.trials.some(trial => trial.status === 'not-run') && report.trials.length < 2000) {
          // Each declared campaign family receives a different deterministic
          // dataset in a fresh runtime. Earlier failures and uncertain receipts
          // remain retained; neither accepted calls nor original inputs replay.
          const candidates = plan.cases.filter(item => item.repeat).flatMap(item => {
            const attempts = report.trials.filter(trial => (trial.family ?? trial.id) === item.id)
            const last = attempts.at(-1)!
            return [{item, last, count: attempts.length}]
          }).filter(({item}) => !item.exclusive || !active.size)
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
        const committed = report.trials.reduce((sum, trial) => addUSD(sum, committedUSD(trial)), startingUSD)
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
        reserved.add(item.id)
        const done = runTrial(plan.source, item.directory, {scenario: item.scenario, input: item.input ?? {},
          environment, signal: AbortSignal.any([controller.signal, trialController.signal]), timeoutMs: Math.min(available, 7200000), requireIsolation: true,
          executionProfile: {budgetUSD},
          ...(plan.docker ? {docker: plan.docker} : {}),
          ...(plan.browser ? {browserDirectory: plan.browser.directory} : {})})
          .then(result => ({item, result}), error => ({item, error: redactor.error(error)}))
        active.set(item.id, {item, done, controller: trialController})
        report.peakActive = Math.max(report.peakActive, active.size)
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
    report.finished = new Date().toISOString(); await persist()
  }
  return report
}

export function resourceDirectory(root: string) {
  return resolve(root, execFileSync('git', ['rev-parse', '--git-common-dir'], {cwd: root, encoding: 'utf8'}).trim(), 'berry-eval-leases')
}
