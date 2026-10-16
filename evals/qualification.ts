import {spawn, execFileSync} from 'node:child_process'
import {open, mkdir, mkdtemp, readFile, realpath, symlink, appendFile} from 'node:fs/promises'
import {dirname, join, resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {snapshot, sealGeneratedSource, sourcePath, verifySource, type Snapshot} from './snapshot.ts'
import {digest, writeJson, Redactor} from './evidence.ts'
import {readSuite, planSuite, selectCases} from './suite.ts'
import {runExperiment} from './runner.ts'
import {inspectDesktop} from '../scripts/desktop-deploy.ts'
import {identity, type ProcessIdentity} from './nightly/process.ts'
import {alive} from './nightly/process.ts'
import {fingerprint, buildEnvironment, buildCacheDirectory} from '../scripts/build-cache.ts'
import {lease} from './lease.ts'
import {testFiles} from '../scripts/test-files.ts'
import {beginTiming, timingContext} from './timing.ts'

type Step = {name: string; started: string; elapsedMs?: number; status: 'running' | 'pass' | 'error';
  timingId?: string;
  log?: string; pid?: number; code?: number | null; signal?: string | null; error?: string; reusedFrom?: string; tests?: readonly string[]}
export type Qualification = {status: 'running' | 'pass' | 'fail' | 'error' | 'interrupted'; started: string; finished?: string;
  owner?: ProcessIdentity;
  resumedFrom?: string; toolchain?: string;
  completed?: {index: number; directory: string; reportHash: string}[];
  source?: Pick<Snapshot, 'directory' | 'hash' | 'commit'>; suite: string; steps: Step[];
  caseSelection?: readonly string[];
  check?: {scope: 'suite' | 'full'; tests: readonly string[]};
  timing?: ReturnType<typeof timingContext>;
  artifact?: {directory: string; identity: string; packagedFiles: number}; experiment?: string; error?: string}

// This is a finite local build/check pipeline, not another trial executor.
// Scenario execution, isolation, leases and collection remain in runExperiment.
export async function qualify(options: {root: string; suite: string; directory?: string; signal: AbortSignal;
  hostSecrets?: readonly string[]; nativeSource?: string; browserDirectory?: string; windowsNode?: string; resume?: string;
  check?: 'suite' | 'full';
  cases?: readonly string[];
  onProgress?: (directory: string, report: Qualification) => void}) {
  const root = resolve(options.root)
  const directory = options.directory ? resolve(options.directory) : await mkdtemp(join(tmpdir(), 'berry-qualification-'))
  if (options.directory) {await mkdir(dirname(directory), {recursive: true}); await mkdir(directory)}
  const report: Qualification = {status: 'running', started: new Date().toISOString(), suite: sourcePath(root, options.suite), steps: [], timing: timingContext()}
  const redactor = new Redactor(options.hostSecrets)
  const environment = {...process.env, BERRY_BUILD_CACHE: buildCacheDirectory(root), BERRY_TEST_LOG_ROOT: join(directory, 'tests')}
  let release: (() => Promise<void>) | undefined
  const save = async () => {await writeJson(join(directory, 'qualification.json'), report); options.onProgress?.(directory, report)}
  const step = async <T>(name: string, action: (entry: Step) => Promise<T>): Promise<T> => {
    options.signal.throwIfAborted()
    const timing = beginTiming('qualification', name)
    const entry: Step = {name, started: new Date().toISOString(), status: 'running', timingId: timing.id}
    report.steps.push(entry); await save()
    try {const result = await action(entry); entry.status = 'pass'; return result}
    catch (error) {entry.status = 'error'; entry.error = redactor.error(error); throw error}
    finally {entry.elapsedMs = Date.now() - Date.parse(entry.started); timing.finish(entry.status === 'pass' ? 'pass' : 'error'); await save()}
  }
  const command = async (entry: Step, cwd: string, args: string[], commandEnvironment = environment) => {
    const log = join(directory, entry.name + '.log'), file = await open(log, 'wx', 0o600)
    entry.log = log
    let error: Error | undefined
    const child = spawn(process.execPath, args, {cwd, env: {...commandEnvironment, BERRY_DEVELOPMENT_PARENT_ID: entry.timingId}, detached: true, stdio: ['ignore', file.fd, file.fd]})
    if (child.pid) entry.pid = child.pid
    child.once('error', value => {error = value})
    const done = new Promise<{code: number | null; signal: string | null}>(done => child.once('close', (code, signal) => done({code, signal})))
    let force: ReturnType<typeof setTimeout> | undefined
    let stopped = false
    const kill = (signal: NodeJS.Signals) => {
      if (!child.pid) return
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
    let source = await step('snapshot', async () => {
      if (!previous) return snapshot(root, join(directory, 'source'))
      const source: Snapshot = JSON.parse(await readFile(join(previous.source!.directory, 'snapshot.json'), 'utf8'))
      if (source.hash !== previous.source!.hash || source.directory !== previous.source!.directory) throw new Error('Continuation source identity changed')
      await verifySource(source)
      return source
    })
    if (!previous) await writeJson(join(directory, 'captured-source.json'), source)
    report.source = {directory: source.directory, hash: source.hash, commit: source.commit}
    const selection = await step('plan', async () => {
      const selected = selectCases(await readSuite(source.directory, report.suite), caseSelection), plan = await planSuite(source.directory, selected)
      await writeJson(join(directory, 'plan.json'), plan)
      return plan
    })
    const scope = options.check ?? previous?.check?.scope ?? (previous ? 'full' : 'suite')
    if (scope === 'suite' && !selection.tests) throw new Error('Declare the suite tests or explicitly select --check full')
    report.check = {scope, tests: selection.tests ?? []}
    if (previous && previous.check && JSON.stringify(previous.check) !== JSON.stringify(report.check))
      throw new Error('Continuation check scope changed; start a new qualification')
    const npm = process.env.npm_execpath
    if (!npm) throw new Error('Use npm run eval -- qualify <suite.json>')
    await step('prepare', async () => {
      if (previous) return
      // Source-dependent tests take their own snapshots. A local index supplies
      // Git discovery; original provenance stays in source/snapshot.json.
      const git = (args: string[]) => execFileSync('git', args, {cwd: source.directory, stdio: 'pipe'})
      git(['init', '-q', '-b', 'main'])
      git(['add', '--all', '.'])
      // The capture is a throwaway discovery index: a detached auto-gc after
      // this large commit would keep writing into it after the run released it.
      git(['-c', 'user.name=Berry qualification', '-c', 'user.email=qualification@localhost', '-c', 'commit.gpgsign=false',
        '-c', 'core.hooksPath=' + join(source.directory, '.git/hooks'), '-c', 'gc.auto=0', '-c', 'maintenance.auto=false',
        'commit', '-q', '-m', 'Captured qualification source ' + source.hash])
      if (selection.desktop) {
        // The repository's directory-only ignore rule does not match a cache
        // symlink. Nested test snapshots must never adopt build dependencies.
        await appendFile(join(source.directory, '.git/info/exclude'), '\n/clients/desktop/.downloads\n')
        await mkdir(join(source.directory, 'clients/desktop'), {recursive: true})
        await symlink(await realpath(join(root, 'clients/desktop/node_modules')), join(source.directory, 'clients/desktop/node_modules'), 'junction')
        await mkdir(join(root, 'clients/desktop/.downloads'), {recursive: true})
        await symlink(await realpath(join(root, 'clients/desktop/.downloads')), join(source.directory, 'clients/desktop/.downloads'), 'junction')
      }
    })
    const scripts = JSON.parse(await readFile(join(source.directory, 'package.json'), 'utf8')).scripts
    if (!previous && scripts?.['ui:build']) {
      await step('generate', entry => command(entry, source.directory, [npm, 'run', 'ui:build']))
      source = await step('seal-source', () => sealGeneratedSource(source))
      report.source = {directory: source.directory, hash: source.hash, commit: source.commit}
    }
    report.toolchain = digest(JSON.stringify([process.version, process.platform, process.arch,
      digest(await readFile(npm)), buildEnvironment(),
      fingerprint(source.directory, ['package-lock.json', 'clients/app/package-lock.json', 'clients/ui-kit/package-lock.json',
        ...(source.dependencies ?? []).map(path => join(path, '.package-lock.json'))].flat())]))
    await step('check', async entry => {
      entry.tests = report.check!.tests
      if (previous && previous.toolchain === report.toolchain && previous.steps.some(step => step.name === 'check' && step.status === 'pass')) {
        entry.reusedFrom = report.resumedFrom!; return
      }
      await command(entry, source.directory, [npm, 'run', 'check', '--', ...(report.check!.tests.length ? report.check!.tests : ['--all'])])
    })
    if (selection.desktop) {
      const buildEnvironment = {...environment}
      if (options.nativeSource) {
        const predecessor = resolve(options.nativeSource)
        await step('predecessor', async () => {
          // desktop:runtime verifies the retained native source before using
          // any bytes. Record its input receipt here; scanning the entire
          // Windows installation again only duplicates that build boundary.
          const receipt = await readFile(join(predecessor, '.berry-desktop-files.json'))
          await writeJson(join(directory, 'predecessor.json'), {directory: predecessor,
            manifestIdentity: 'sha256:' + digest(receipt), verificationOwner: 'desktop:runtime'})
        })
        Object.assign(buildEnvironment, {BERRY_DESKTOP_NATIVE_SOURCE: predecessor,
          BERRY_UI_CATALOG_SOURCE: join(predecessor, 'resources/runtime/host/adapters/json-render/dist')})
      }
      await step('build', async entry => {
        if (previous?.artifact) {
          if (previous.toolchain !== report.toolchain) throw new Error('Continuation toolchain changed; start a new qualification')
          if (inspectDesktop(previous.artifact.directory) !== previous.artifact.identity) throw new Error('Continuation artifact changed')
          entry.reusedFrom = report.resumedFrom!; return
        }
        await command(entry, source.directory, [npm, 'run', 'desktop:build', '--', 'win32', 'x64'], buildEnvironment)
      })
      report.artifact = await step('artifact', async () => {
        await verifySource(source)
        const distribution = join(source.directory, 'clients/desktop/release/win-unpacked'), identity = inspectDesktop(distribution)
        let packagedFiles = 0
        for (const [name, hash] of Object.entries(source.files)) {
          if (!(name === 'distribution.yaml' || /^(machine|server|adapters|components|native|utils|bundles|composition|assemblies|examples\/machines)\//.test(name))
            || name.endsWith('.test.ts') || name.startsWith('bundles/agent-builder-old/') || name.startsWith('components/computer/runtime/')) continue
          if (digest(await readFile(join(distribution, 'resources/runtime/host', name))) !== hash) throw new Error('Packaged source differs: ' + name)
          packagedFiles++
        }
        return {directory: distribution, identity, packagedFiles}
      })
    }
    await step('source-integrity', () => verifySource(source))
    await step('scenarios', async () => {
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
        ...(options.browserDirectory ? {browserDirectory: options.browserDirectory} : {}),
        ...(report.artifact ? {desktop: {directory: report.artifact.directory, node: options.windowsNode ?? 'C:\\Berry\\resources\\runtime\\node\\node.exe'}} : {})})
      for (const [index, trial] of result.trials.entries()) if (trial.status === 'pass' && trial.assessment)
        report.completed.push({index: remaining[index]!.index, directory: trial.directory,
          reportHash: digest(await readFile(join(trial.directory, 'report.json')))})
      if (result.status !== 'pass') throw new Error('Scenario qualification failed; inspect ' + experiment)
    })
    // Complete coverage is the union of the selected check and its complement.
    // An empty complement launches no command; full scope is always explicit.
    if (report.check.scope === 'full' && report.check.tests.length) await step('full-check', async entry => {
      entry.tests = testFiles(source.directory).filter(path => !report.check!.tests.includes(path))
      if (previous?.toolchain === report.toolchain && previous?.steps.some(step => step.name === 'full-check' && step.status === 'pass')) {
        entry.reusedFrom = report.resumedFrom!; return
      }
      if (entry.tests.length) await command(entry, source.directory, [npm, 'test', '--', ...entry.tests])
    })
    await step('final-integrity', async () => {
      await verifySource(source)
      if (report.artifact && inspectDesktop(report.artifact.directory) !== report.artifact.identity) throw new Error('Qualified artifact changed')
      if (report.completed?.length !== selection.cases.length) throw new Error('Qualification has missing passing assessments')
    })
    report.status = 'pass'
  } catch (error) {report.status = options.signal.aborted ? 'interrupted' : 'error'; report.error = redactor.error(error)}
  finally {await release?.()}
  report.finished = new Date().toISOString(); await save()
  return {directory, report}
}
