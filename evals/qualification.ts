import {spawn, spawnSync, execFileSync} from 'node:child_process'
import {open, mkdir, readFile, rm} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import {snapshot, verifySource} from './snapshot.ts'
import {sourcePath, type Snapshot} from './source.ts'
import {digest, writeJson, Redactor} from './evidence.ts'
import {readSuite, planSuite} from './suite.ts'
import {recordDirectory, runExperiment} from './runner.ts'
import {alive, identity, type ProcessIdentity} from './nightly/process.ts'
import {buildEnvironment, buildCacheDirectory} from '../scripts/build-cache.ts'
import {fingerprint} from '../scripts/file-fingerprint.ts'
import {lease} from './lease.ts'
import {selectTests} from '../scripts/test-selection.ts'
import {sourceFiles} from '../scripts/source-files.ts'

type Step = {name: string; started: string; elapsedMs?: number; status: 'running' | 'pass' | 'error';
  log?: string; pid?: number; code?: number | null; signal?: string | null; error?: string; reusedFrom?: string; tests?: readonly string[]}
export type Qualification = {status: 'running' | 'pass' | 'fail' | 'error' | 'interrupted'; started: string; finished?: string;
  owner?: ProcessIdentity;
  resumedFrom?: string; toolchain?: string;
  completed?: {index: number; directory: string; reportHash: string}[];
  source?: Pick<Snapshot, 'directory' | 'hash' | 'commit'>; suite: string; steps: Step[];
  caseSelection?: readonly string[];
  check?: {scope: 'suite' | 'full'; tests: readonly string[]};
  experiment?: string; error?: string}

// This is a finite local build/check pipeline, not another trial executor.
// Scenario execution, isolation, leases and collection remain in runExperiment.
export async function qualify(options: {root: string; suite: string; directory?: string; signal: AbortSignal;
  hostSecrets?: readonly string[]; browserDirectory?: string; resume?: string;
  check?: 'suite' | 'full';
  cases?: readonly string[];
  onProgress?: (directory: string, report: Qualification) => void}) {
  const root = resolve(options.root)
  const directory = await recordDirectory(root, 'qualifications', options.directory)
  if (options.directory) await mkdir(directory)
  const report: Qualification = {status: 'running', started: new Date().toISOString(), suite: sourcePath(root, options.suite), steps: []}
  const redactor = new Redactor(options.hostSecrets)
  const environment = {...process.env, BERRY_BUILD_CACHE: buildCacheDirectory(root), BERRY_TEST_LOG_ROOT: join(directory, 'tests')}
  let release: (() => Promise<void>) | undefined
  const save = async () => {await writeJson(join(directory, 'qualification.json'), report); options.onProgress?.(directory, report)}
  const step = async <T>(name: string, action: (entry: Step) => Promise<T>): Promise<T> => {
    options.signal.throwIfAborted()
    const start = performance.now()
    const entry: Step = {name, started: new Date().toISOString(), status: 'running'}
    report.steps.push(entry); await save()
    try {const result = await action(entry); entry.status = 'pass'; return result}
    catch (error) {entry.status = 'error'; entry.error = redactor.error(error); throw error}
    finally {entry.elapsedMs = performance.now() - start; await save()}
  }
  // A step later steps do not depend on records its failure and the run goes
  // on, so one qualification reports every failure instead of the first.
  const failed: string[] = []
  const independent = (name: string, action: (entry: Step) => Promise<void>) =>
    step(name, action).then(() => true, () => {options.signal.throwIfAborted(); failed.push(name); return false})
  const command = async (entry: Step, cwd: string, args: string[], commandEnvironment = environment) => {
    const log = join(directory, entry.name + '.log'), file = await open(log, 'wx', 0o600)
    entry.log = log
    let error: Error | undefined
    const child = spawn(process.execPath, args, {cwd, env: commandEnvironment, windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', file.fd, file.fd]})
    if (child.pid) entry.pid = child.pid
    child.once('error', value => {error = value})
    const done = new Promise<{code: number | null; signal: string | null}>(done => child.once('close', (code, signal) => done({code, signal})))
    let force: ReturnType<typeof setTimeout> | undefined
    let stopped = false
    const kill = (signal: NodeJS.Signals) => {
      if (!child.pid) return
      if (process.platform === 'win32') {
        if (child.exitCode === null && child.signalCode === null)
          spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], {windowsHide: true, stdio: 'ignore', timeout: 10000})
        return
      }
      try {process.kill(-child.pid, signal)} catch (error) {if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error}
    }
    const stop = () => {stopped = true; kill('SIGTERM'); force ??= setTimeout(() => kill('SIGKILL'), 5000)}
    const timeout = setTimeout(stop, 3600000)
    options.signal.addEventListener('abort', stop, {once: true})
    if (options.signal.aborted) stop()
    try {
      await save()
      const exit = await done
      Object.assign(entry, exit)
      if (error || stopped || exit.code !== 0 || exit.signal) throw error ?? new Error(`${entry.name} failed: stopped=${stopped}, code=${exit.code}, signal=${exit.signal}; inspect ${log}`)
      options.signal.throwIfAborted()
    } finally {
      clearTimeout(timeout); clearTimeout(force); options.signal.removeEventListener('abort', stop)
      kill('SIGKILL'); await file.close()
    }
  }
  await save()
  try {
    if (process.platform !== 'linux') throw new Error('Local qualification currently requires the guarded Linux/WSL host')
    if (process.env.BERRY_TEST_SHARD !== undefined) throw new Error('Qualification requires its complete test selection; unset BERRY_TEST_SHARD')
    report.owner = await identity()
    const previous: Qualification | undefined = options.resume
      ? JSON.parse(await readFile(join(resolve(options.resume), 'qualification.json'), 'utf8')) : undefined
    const completed = (name: string) => previous?.steps.some(step => step.name === name && step.status === 'pass') ?? false
    if (previous && (previous.suite !== report.suite || !previous.source || previous.status === 'running' && previous.owner && await alive(previous.owner)))
      throw new Error('Continuation requires the same suite and a stopped qualification with captured source')
    if (previous) {
      report.resumedFrom = resolve(options.resume!)
      release = await lease('qualification-source:' + previous.source!.directory, directory, undefined, options.signal)
    }
    const caseSelection = options.cases ?? previous?.caseSelection
    if (previous && JSON.stringify(caseSelection) !== JSON.stringify(previous.caseSelection))
      throw new Error('Continuation case selection changed; start a new qualification')
    if (caseSelection) report.caseSelection = caseSelection
    const source = await step('snapshot', async () => {
      if (!previous) return snapshot(root, join(directory, 'source'))
      const source: Snapshot = JSON.parse(await readFile(join(previous.source!.directory, 'snapshot.json'), 'utf8'))
      if (source.hash !== previous.source!.hash || source.directory !== previous.source!.directory) throw new Error('Continuation source identity changed')
      await verifySource(source)
      return source
    })
    const commit = source.commit
    if (!commit) throw new Error('Qualification requires a captured repository revision')
    report.source = {directory: source.directory, hash: source.hash, commit}
    const selection = await step('plan', async () => {
      const selected = await readSuite(source.directory, report.suite, caseSelection)
      // A retained capture supplies the bytes. Current scope still governs which cases may resume.
      const current = previous && new Set(sourceFiles(root, undefined, true))
      const plan = await planSuite(source.directory, selected, path => Object.hasOwn(source.files, path) && (!current || current.has(path)))
      if (!plan.cases.length) throw new Error('End-to-end qualification requires a runnable scenario')
      await writeJson(join(directory, 'plan.json'), plan)
      return plan
    })
    const scope = options.check ?? previous?.check?.scope ?? 'suite'
    const regression = scope === 'full' ? await selectTests(source.directory, ['--all']) : []
    if (scope === 'suite' && !selection.tests) throw new Error('Declare the affected suite tests or explicitly select --check full')
    report.check = {scope, tests: selection.tests ?? []}
    if (previous && previous.check && JSON.stringify(previous.check) !== JSON.stringify(report.check))
      throw new Error('Continuation check scope changed; start a new qualification')
    const npm = process.env.npm_execpath
    if (!npm) throw new Error('Use npm run eval -- qualify <suite.json>')
    await step('prepare', async entry => {
      if (completed('prepare')) {entry.reusedFrom = report.resumedFrom!; return}
      // Builds and nested captures must see the captured revision and its full
      // history. Local object hardlinks survive changes to the source checkout;
      // this private index describes only the captured files.
      const git = (args: string[]) => execFileSync('git', args, {cwd: source.directory, stdio: 'pipe'})
      // A failed preparation may have stopped anywhere in this disposable index.
      if (previous) await rm(join(source.directory, '.git'), {recursive: true, force: true})
      git(['clone', '--quiet', '--bare', '--local', '--single-branch', '--no-tags', root, join(source.directory, '.git')])
      git(['config', 'core.bare', 'false'])
      git(['update-ref', 'refs/heads/main', commit])
      git(['symbolic-ref', 'HEAD', 'refs/heads/main'])
      git(['add', '--all', '.'])
    })
    report.toolchain = digest(JSON.stringify([process.version, process.platform, process.arch,
      digest(await readFile(npm)), buildEnvironment(),
      fingerprint(source.directory, ['package-lock.json', 'berry-ui/renderers/package-lock.json',
        ...Object.values(source.dependencies).map(scope => join(scope.root, '.package-lock.json'))].flat())]))
    await independent('check', async entry => {
      entry.tests = report.check!.tests
      if (previous?.toolchain === report.toolchain && completed('check')) {
        entry.reusedFrom = report.resumedFrom!; return
      }
      await command(entry, source.directory, [npm, 'run', 'check', '--', ...(report.check!.tests.length ? report.check!.tests : ['--static'])])
    })
    await step('source-integrity', () => verifySource(source))
    await independent('scenarios', async () => {
      report.completed = []
      if (previous?.toolchain === report.toolchain) for (const completed of previous?.completed ?? []) {
        const bytes = await readFile(join(completed.directory, 'report.json'))
        const trial = JSON.parse(bytes.toString('utf8'))
        if (digest(bytes) !== completed.reportHash || trial.status !== 'pass' || !trial.assessment
          || !Number.isInteger(completed.index) || !selection.cases[completed.index]
          || report.completed.some(item => item.index === completed.index)) throw new Error('Continuation trial receipt changed')
        report.completed.push(completed)
      }
      const remaining = selection.cases.map((item, index) => ({item, index})).filter(({index}) => !report.completed!.some(item => item.index === index))
      if (!remaining.length) return
      const experiment = join(directory, 'experiment'); report.experiment = experiment
      const result = await runExperiment({root, source, directory: experiment,
        scenario: remaining[0]!.item.scenario, cases: remaining.map(({item}) => item), controlledOnly: true, stopOnFailure: true,
        signal: options.signal, hostSecrets: options.hostSecrets ?? [],
        ...(options.browserDirectory ? {browserDirectory: options.browserDirectory} : {})})
      for (const [index, trial] of result.trials.entries()) if (trial.status === 'pass' && trial.assessment) {
        const directory = join(result.directory, trial.directory)
        report.completed.push({index: remaining[index]!.index, directory, reportHash: digest(await readFile(join(directory, 'report.json')))})
      }
      if (result.status !== 'pass') throw new Error('Scenario qualification failed; inspect ' + experiment)
    })
    // Complete coverage is the union of the selected check and its complement.
    // An empty complement launches no command; full scope is always explicit.
    if (report.check.scope === 'full' && report.check.tests.length) await independent('full-check', async entry => {
      entry.tests = regression.filter(path => !report.check!.tests.includes(path))
      if (previous?.toolchain === report.toolchain && completed('full-check')) {
        entry.reusedFrom = report.resumedFrom!; return
      }
      if (entry.tests.length) await command(entry, source.directory, [npm, 'test', '--', ...entry.tests])
    })
    if (failed.length) throw new Error('Qualification failed: ' + failed.join(', '))
    await step('final-integrity', async () => {
      await verifySource(source)
      if (report.completed?.length !== selection.cases.length) throw new Error('Qualification has missing passing assessments')
    })
    report.status = 'pass'
  } catch (error) {report.status = options.signal.aborted ? 'interrupted' : 'error'; report.error = redactor.error(error)}
  finally {await release?.()}
  report.finished = new Date().toISOString(); await save()
  return {directory, report}
}
