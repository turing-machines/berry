import type {EvaluationCase} from './suite-schema.ts'
import {execFileSync} from 'node:child_process'
import {mkdtemp, mkdir, readFile} from 'node:fs/promises'
import {dirname, join, resolve} from 'node:path'
import {repositoryScenario} from './suite.ts'
import {Redactor, writeJson} from './evidence.ts'
import {snapshot, verifySource} from './snapshot.ts'
import {sourcePath, type Snapshot} from './source.ts'
import {experimentPlan, runCases} from './cases.ts'
import {summary} from './report.ts'
import {lease} from './lease.ts'
import {identity} from './nightly/process.ts'
import {prepareDocker, prepareSSH, prepareNativeHarness, type RunOptions} from './trial.ts'

export type ExperimentOptions = RunOptions & Readonly<{
  onProgress?: (directory: string, state: Readonly<{status: string; active?: string}>) => void
  cases?: readonly EvaluationCase[]
  source?: Snapshot
  directory?: string
  // A failed case stops repeating; the other cases still run.
  stopOnFailure?: boolean
  controlledOnly?: boolean
}>

// Evaluation records live directly in the main checkout's ignored .tmp, shared
// by its worktrees: each holds a captured source and its build outputs, and
// storage maintenance (evals/host/records.py) retires them there.
export function recordHome(root: string, kind: 'experiments' | 'qualifications'): string {
  const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']}).trim()
  return join(dirname(common), '.tmp', kind)
}

// A requested --output must name a new directory directly in the home; its
// creator makes it. Without one, a new record is created there.
export async function recordDirectory(root: string, kind: 'experiments' | 'qualifications', requested?: string): Promise<string> {
  const home = recordHome(root, kind)
  if (requested !== undefined && dirname(resolve(requested)) !== home)
    throw new Error(`Evaluation ${kind} live in ${home}, where storage maintenance retires them; omit --output or name a new directory directly in it`)
  await mkdir(home, {recursive: true})
  return requested === undefined ? mkdtemp(join(home, kind.slice(0, -1) + '-')) : resolve(requested)
}

export async function runExperiment(options: ExperimentOptions) {
  const count = options.repetitions ?? 1
  const cases = options.cases ?? [{scenario: options.scenario, ...(options.input ? {input: options.input} : {})}]
  const plan = experimentPlan(cases, count), initial = summary(plan, [])
  const started = performance.now(), timestamp = new Date().toISOString()
  // An explicit directory belongs to its caller's record, such as a qualification.
  const directory = options.directory ? resolve(options.directory) : await recordDirectory(options.root, 'experiments')
  if (options.directory) await mkdir(directory)
  const persist = async (state: {status: string; active?: string; [key: string]: unknown}) => {
    await writeJson(join(directory, 'experiment.json'), state)
    options.onProgress?.(directory, {status: state.status, ...(state.active ? {active: state.active} : {})})
  }
  const releases: (() => Promise<void>)[] = []
  const owner = process.platform === 'linux' ? await identity() : undefined
  try {
    await persist({status: 'preparing', started: timestamp, ...initial, owner})
    const source = options.source ?? await snapshot(resolve(options.root), join(directory, 'source'))
    if (options.source) await verifySource(source)
    // Validate every scenario before starting the first subject.
    const definitions = new Map<string, Awaited<ReturnType<typeof repositoryScenario>>>()
    for (const item of plan.cases) {
      const module = sourcePath(source.directory, item.scenario)
      const definition = await repositoryScenario(source.directory, module, path => Object.hasOwn(source.files, path))
      if (options.controlledOnly && definition.modelMode === 'live') throw new Error('Live evaluation requires an explicitly budgeted live run: ' + module)
      definitions.set(item.scenario, definition)
    }
    if (options.controlledOnly) options = {...options, environment: {}}
    const waitMs = options.waitResourceMs ?? 14400000
    if (!Number.isSafeInteger(waitMs) || waitMs < 0 || waitMs > 86400000) throw new Error('Invalid resource waiting allowance')
    const wait = waitMs ? AbortSignal.any([AbortSignal.timeout(waitMs), ...(options.signal ? [options.signal] : [])]) : undefined
    const common = resolve(options.root, execFileSync('git', ['rev-parse', '--git-common-dir'], {cwd: options.root, encoding: 'utf8'}).trim(), 'berry-eval-leases')
    if (options.resource) {
      await persist({status: 'waiting-for-resource', ...initial, source: source.hash, resource: options.resource, owner})
      // Explicit resources name shared devices/accounts, not workload slots.
      // Unrestricted admission must not let two owners drive the same device.
      releases.push(await lease(options.resource, directory, common, wait))
    }
    const configuration = {scenario: options.scenario, source: source.hash, resource: options.resource ?? null,
      started: timestamp, preparationMs: performance.now() - started, owner}
    const results = await runCases(source, directory, plan, options, async item => {
      const definition = definitions.get(item.scenario)!
      let trialOptions: RunOptions = {...options, scenario: item.scenario, input: item.input}
      if (definition.resources?.includes('docker')) trialOptions = {...trialOptions, docker: options.docker ?? await prepareDocker()}
      if (definition.resources?.includes('ssh')) trialOptions = {...trialOptions, ssh: options.ssh ?? await prepareSSH(item.input)}
      if (definition.resources?.includes('native-harness')) trialOptions = {...trialOptions, nativeHarness: await prepareNativeHarness(item.input)}
      return trialOptions
    }, state => persist({...configuration, elapsedMs: performance.now() - started, ...state}))
    return {directory, source, ...results}
  } catch (error) {
    const previous = await readFile(join(directory, 'experiment.json'), 'utf8').then(JSON.parse).catch(() => ({}))
    await persist({...previous, status: options.signal?.aborted ? 'interrupted' : 'error',
      error: new Redactor(Object.values(options.environment ?? {})).error(error)})
    throw error
  } finally { for (const release of releases.reverse()) await release() }
}
