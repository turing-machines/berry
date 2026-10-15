import {fork, spawnSync, execFileSync} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {mkdtemp, mkdir, readFile, writeFile, rm, realpath, stat} from 'node:fs/promises'
import {tmpdir, homedir} from 'node:os'
import {pathToFileURL} from 'node:url'
import {scenario as readScenario} from './scenario.ts'
import {dirname, join, resolve, win32} from 'node:path'
import {digest, exposedEvidence, Redactor, writeJson} from './evidence.ts'
import {snapshot, sourcePath, verifySource, type Snapshot} from './snapshot.ts'
import {createRequire} from 'node:module'
import {summary, type Assessment} from './report.ts'
import {lease} from './lease.ts'
import {isolation} from './isolation.ts'
import {prepareDesktop, hostPath, windowsPath, retainDesktop, type DesktopRuntime} from './windows/platform.ts'
import {immutable} from '../machine/memory/value.ts'
import {isObject} from '../utils/object.ts'
import type {EvaluationProfile} from './profile.ts'
import {identity} from './nightly/process.ts'
import {Logger} from '../utils/log.ts'

export type TrialReport = Readonly<{
  id: string
  variant: string
  status: 'pass' | 'fail' | 'inconclusive' | 'error' | 'interrupted'
  elapsedMs: number
  assessment?: Assessment
  errors: readonly Readonly<{phase: string; message: string}>[]
  // The supervisor's direct fork child is bwrap when isolated. Its exit code
  // and signal do not attest the cause of death of a nested subject process.
  workerProcess?: Readonly<{pid: number | null; launcher: 'isolation' | 'node'; code: number | null; signal: NodeJS.Signals | null}>
}>
export type RunOptions = Readonly<{
  root: string
  scenario: string
  repetitions?: number
  input?: Readonly<Record<string, unknown>>
  timeoutMs?: number
  environment?: Readonly<Record<string, string>>
  logLevel?: string
  // Credentials of the evaluating host that are not given to the trial. They stay in
  // the supervisor and are only searched for in the evidence the trial retained.
  hostSecrets?: readonly string[]
  signal?: AbortSignal
  onStart?: (directory: string) => void
  resource?: string
  desktop?: Readonly<{directory: string; node: string}>
  waitResourceMs?: number
  runtime?: DesktopRuntime & {dependencies: string}
  executionProfile?: EvaluationProfile
  requireIsolation?: boolean
  browserDirectory?: string
  docker?: Readonly<{socket: string; device: number; inode: number}>
  ssh?: Readonly<Record<'identity' | 'knownHosts', Readonly<{path: string; device: number; inode: number}>>>
  nativeHarness?: Readonly<{read: readonly string[]; write: readonly string[];
    runtimes: readonly Readonly<{profile: string; executable: string; device: number; inode: number}>[];
    modelProviders: readonly string[]}>
}>

export type EvaluationCase = Readonly<{scenario: string; input?: Readonly<Record<string, unknown>>}>
export type ExperimentOptions = RunOptions & Readonly<{
  cases?: readonly EvaluationCase[]
  source?: Snapshot
  directory?: string
  stopOnFailure?: boolean
  controlledOnly?: boolean
}>

// Native sign-in belongs to the selected harness. This explicit live resource
// admits only the named installations and account directories, never the whole home or
// a Berry profile. The evaluator observes paths/metadata, not credential bytes.
// An experiment records these statuses while its owner works on it. When its
// owner no longer exists, it was interrupted, whatever it last recorded.
export const inProgress = (status: string) => ['preparing', 'preparing-desktop', 'waiting-for-resource', 'running'].includes(status)

export async function prepareNativeHarness(input: Readonly<Record<string, unknown>>): Promise<NonNullable<RunOptions['nativeHarness']>> {
  const providers = input.modelProviders ?? []
  if (!Array.isArray(providers) || providers.some(value => typeof value !== 'string' || !['openrouter', 'anthropic', 'gemini'].includes(value))
    || new Set(providers).size !== providers.length) throw new Error('Select distinct native-trial model providers explicitly')
  const requested = input.harnesses ?? [input]
  if (!Array.isArray(requested) || !requested.length || requested.length > 2
    || requested.some(value => !value || typeof value !== 'object' || Array.isArray(value))
    || new Set(requested.map(value => value.profile)).size !== requested.length) throw new Error('Select one or two distinct native accounts')
  const read: string[] = [], write: string[] = [], runtimes: {profile: string; executable: string; device: number; inode: number}[] = []
  for (const input of requested) {
    if (process.platform !== 'linux' || typeof input.profile !== 'string' || !['codex', 'claude'].includes(input.profile)
      || input.nativeHome !== homedir() || typeof input.executable !== 'string' || resolve(input.executable) !== input.executable)
      throw new Error('Native harness evaluation requires the current account and an exact selected Linux executable')
    const executable = await realpath(input.executable), info = await stat(executable)
    if (!info.isFile() || !(info.mode & 0o111)) throw new Error('The selected native harness is not executable')
    const account = join(homedir(), input.profile === 'codex' ? '.codex' : '.claude')
    if (await realpath(account) !== account || !(await stat(account)).isDirectory()) throw new Error('The native account directory is unavailable or aliased')
    read.push(dirname(input.executable), dirname(executable))
    const config = join(homedir(), '.claude.json')
    if (input.profile === 'claude' && await stat(config).catch(() => undefined)) read.push(config)
    write.push(account)
    runtimes.push({profile: input.profile, executable, device: info.dev, inode: info.ino})
  }
  return {read: [...new Set(read)], write: [...new Set(write)], runtimes, modelProviders: providers}
}

// Infrastructure evaluators receive one explicitly captured local daemon socket.
// Live subjects never receive this host capability or Docker context directories.
export async function prepareDocker(): Promise<NonNullable<RunOptions['docker']>> {
  const endpoint = process.env.DOCKER_HOST ?? execFileSync('docker', ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'], {encoding: 'utf8'}).trim()
  if (!endpoint.startsWith('unix:///')) throw new Error('Evaluation infrastructure requires a local Unix Docker socket')
  const socket = await realpath(endpoint.slice('unix://'.length)), info = await stat(socket)
  if (!info.isSocket()) throw new Error('The selected Docker endpoint is not a socket')
  return {socket, device: info.dev, inode: info.ino}
}

// Only a model-free infrastructure evaluator may receive these two exact files.
// No SSH directory, ambient agent socket, user profile or credential bytes enter
// the source snapshot or manifest. Reassessment receives neither resource.
export async function prepareSSH(input: Readonly<Record<string, unknown>>): Promise<NonNullable<RunOptions['ssh']>> {
  const capture = async (name: 'identity' | 'knownHosts') => {
    const path = input[name]
    if (typeof path !== 'string' || resolve(path) !== path || await realpath(path) !== path) throw new Error('SSH evaluation files must be exact canonical absolute paths')
    const info = await stat(path)
    if (!info.isFile() || info.size > (name === 'identity' ? 16384 : 1048576)
      || name === 'identity' && (info.mode & 0o077) !== 0) throw new Error('SSH evaluation requires a private identity file and bounded known-hosts file')
    return {path, device: info.dev, inode: info.ino}
  }
  return {identity: await capture('identity'), knownHosts: await capture('knownHosts')}
}

const systemEnvironment = () => Object.fromEntries(['PATH', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'PATHEXT', 'LANG', 'LC_ALL', 'BERRY_WORKLOAD_ID', 'BERRY_WORKLOAD_SESSION', 'BERRY_WORKLOAD_CGROUP_PARENT', 'BERRY_WORKLOAD_DOCKER_HOST', 'BERRY_WORKLOAD_TELEMETRY', 'BERRY_WORKLOAD_WORKERS']
  .flatMap(key => process.env[key] ? [[key, process.env[key]!]] : []))

export async function runTrial(source: Snapshot, directory: string, options: Omit<RunOptions, 'root' | 'repetitions'>,
  reassess?: string): Promise<TrialReport> {
  const id = randomUUID(), started = Date.now(), hardMs = options.timeoutMs ?? 3_600_000
  const input = immutable(options.input ?? {})
  if (!isObject(input)) throw new Error('Scenario input must be a JSON object')
  if (!Number.isSafeInteger(hardMs) || hardMs <= 0 || hardMs > 86_400_000) throw new Error('Invalid trial timeout')
  const module = sourcePath(source.directory, options.scenario)
  if (!source.files[module]) throw new Error('Scenario is absent from the source snapshot: ' + module)
  const definition = readScenario((await import(pathToFileURL(join(source.directory, module)).href)).default)
  const resources = reassess ? [] : definition.resources ?? []
  const docker = resources.includes('docker') ? options.docker : undefined
  const ssh = resources.includes('ssh') ? options.ssh : undefined
  const nativeHarness = resources.includes('native-harness') ? options.nativeHarness : undefined
  if (resources.includes('native-harness')) {
    if (!nativeHarness || JSON.stringify(await prepareNativeHarness(input)) !== JSON.stringify(nativeHarness))
      throw new Error('The selected native harness resource is missing or changed')
    // A mixed Assistant/native journey explicitly nominates its model providers.
    // Ordinary native-only trials still receive no Berry model credentials.
    const names = nativeHarness.modelProviders.flatMap(provider => provider === 'openrouter' ? ['OPENROUTER_API_KEY']
      : provider === 'anthropic' ? ['ANTHROPIC_API_KEY'] : ['GEMINI_API_KEY', 'GOOGLE_API_KEY'])
    options = {...options, environment: Object.fromEntries(names.flatMap(name => options.environment?.[name] ? [[name, options.environment[name]!]] : []))}
  }
  if (resources.includes('docker')) {
    if (!docker) throw new Error('The infrastructure scenario requires a prepared Docker resource')
    const info = await stat(docker.socket)
    if (!info.isSocket() || info.dev !== docker.device || info.ino !== docker.inode) throw new Error('The prepared Docker socket changed')
    options = {...options, environment: {}}
  }
  if (resources.includes('ssh')) {
    if (!ssh) throw new Error('The infrastructure scenario requires a prepared SSH resource')
    const observed = await prepareSSH(input)
    if (JSON.stringify(observed) !== JSON.stringify(ssh)) throw new Error('The prepared SSH files changed')
    options = {...options, environment: {}}
  }
  const secrets = Object.values(options.environment ?? {}), redactor = new Redactor(secrets)
  const logLevel = options.logLevel ?? process.env.BERRY_LOG ?? 'debug'
  new Logger({sink: {write() {}}, level: logLevel, timestamp: () => '', monotonic: () => 0})
  const variant = digest(JSON.stringify({source: source.hash, module, input, timeoutMs: hardMs, logLevel, executionProfile: options.executionProfile ?? null, desktop: options.runtime ? {identity: options.runtime.identity, playwrightVersion: options.runtime.playwrightVersion} : null}))
  await mkdir(dirname(directory), {recursive: true})
  await mkdir(directory)
  // A desktop trial drives a native Windows application and regrading starts no subject; neither is confined here.
  const dependencies = source.dependencies ?? await Promise.all(['', 'clients/app', 'clients/ui-kit'].map(name => realpath(join(source.directory, name, 'node_modules')).catch(() => undefined)))
  const sandbox = options.runtime || reassess ? undefined
    : isolation({read: [source.directory, ...dependencies.filter(path => path !== undefined), ...(docker ? [docker.socket] : []),
      ...(ssh ? [ssh.identity.path, ssh.knownHosts.path] : []), ...nativeHarness?.read ?? [], ...(options.browserDirectory ? [options.browserDirectory] : [])], write: [directory, ...nativeHarness?.write ?? []]})
  if (options.requireIsolation && !sandbox && !options.runtime && !reassess) throw new Error('Required Linux evaluation isolation is unavailable')
  const manifest = {id, variant, scenario: module, source: {hash: source.hash, commit: source.commit, ...(source.uncommitted ? {uncommitted: source.uncommitted} : {}), directory: source.directory},
    started: new Date(started).toISOString(), timeoutMs: hardMs, input, logLevel, isolation: sandbox ? 'filesystem' : 'none', resources,
    ...(options.executionProfile ? {executionProfile: options.executionProfile} : {}),
    ...(docker ? {docker} : {}),
    ...(ssh ? {ssh} : {}),
    ...(nativeHarness ? {nativeHarness} : {}),
    ...(options.browserDirectory ? {browserDirectory: options.browserDirectory} : {}),
    ...(options.runtime ? {desktop: options.runtime} : {}), node: process.version, platform: process.platform, architecture: process.arch, ...(reassess ? {reassess} : {})}
  await writeJson(join(directory, 'manifest.json'), redactor.value(manifest))
  // Values interpreted as scenario data must never silently change through redaction.
  if (JSON.stringify(redactor.value(input)) !== JSON.stringify(input)) throw new Error('Secret material is not permitted in scenario input')
  const profile = join(directory, 'profile')
  await mkdir(profile)
  const child = fork(join(source.directory, 'evals/worker.ts'), [directory], {
    cwd: source.directory, detached: process.platform !== 'win32',
    env: {...systemEnvironment(), HOME: profile, USERPROFILE: profile,
      APPDATA: join(profile, 'roaming'), LOCALAPPDATA: join(profile, 'local'),
      XDG_CONFIG_HOME: join(profile, 'config'), XDG_CACHE_HOME: join(profile, 'cache'), XDG_DATA_HOME: join(profile, 'data'),
      ...(options.browserDirectory ? {PLAYWRIGHT_BROWSERS_PATH: options.browserDirectory} : {}),
      ...(docker ? {DOCKER_HOST: 'unix://' + docker.socket} : {}),
      ...options.environment, BERRY_LOG: logLevel}, silent: true,
    ...(sandbox ? {execPath: sandbox.command, execArgv: [...sandbox.args]} : {execArgv: []}),
  })
  let closed = false, interrupted = false, workerError: string | undefined, log = '', logBytes = 0, droppedLines = 0, oversizedLines = 0
  const append = (line: string) => {
    if (logBytes + Buffer.byteLength(line) <= 1_048_576) { log += line; logBytes += Buffer.byteLength(line) }
    else droppedLines++
  }
  const collector = () => {
    let pending = ''
    return (chunk: Buffer) => {
      pending += chunk.toString()
      if (pending.length > 131072) { pending = ''; oversizedLines++; append('[Oversized diagnostic line omitted]\n'); return }
      let end: number
      while ((end = pending.indexOf('\n')) >= 0) {
        const line = redactor.text(pending.slice(0, end + 1)); pending = pending.slice(end + 1)
        append(line)
      }
    }
  }
  const stdout = collector(), stderr = collector()
  child.stdout?.on('data', stdout); child.stderr?.on('data', stderr)
  const kill = (force: boolean) => {
    if (!child.pid || closed && (!force || process.platform === 'win32')) return
    if (process.platform === 'win32') {
      if (force) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {stdio: 'ignore'})
      else child.kill('SIGTERM')
    } else {
      try { process.kill(-child.pid, force ? 'SIGKILL' : 'SIGTERM') }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') workerError = redactor.error(error) }
    }
  }
  // The namespace outlives the worker while any process in it runs, and its init holds the
  // worker's output pipes. End it when the worker exits; what it wrote is still read.
  if (sandbox) child.once('exit', () => kill(true))
  let forceTimer: ReturnType<typeof setTimeout> | undefined
  let finalizing = false, assessmentMs = 30000, cancelledAt = 0
  const armForce = () => {
    clearTimeout(forceTimer)
    forceTimer = setTimeout(() => kill(true), Math.max(1, cancelledAt + (finalizing ? 35000 + assessmentMs : 5000) - Date.now()))
  }
  const stop = () => {
    if (interrupted || closed) return
    interrupted = true; cancelledAt = Date.now()
    // Signalling the entire PID namespace kills its init before collectors can
    // export History. The exact fork channel requests cooperative cancellation;
    // an unresponsive worker still loses its whole process group after five seconds.
    if (child.connected) child.send({type: 'cancel'}, error => {if (error) workerError = redactor.error(error)})
    armForce()
  }
  let timer = setTimeout(stop, hardMs + 65_000)
  child.on('message', (message: unknown) => {
    if (message && typeof message === 'object' && 'phase' in message && message.phase === 'collecting') {
      finalizing = true
      if (interrupted) armForce()
      return
    }
    if (!message || typeof message !== 'object' || !('timeoutMs' in message) || !Number.isSafeInteger(message.timeoutMs)) return
    const milliseconds = Number(message.timeoutMs)
    const assessment = 'assessmentTimeoutMs' in message ? Number(message.assessmentTimeoutMs) : 30000
    if (milliseconds <= 0 || milliseconds > hardMs || !Number.isSafeInteger(assessment) || assessment < 1 || assessment > 600000) return
    assessmentMs = assessment
    clearTimeout(timer)
    timer = setTimeout(stop, Math.max(1, started + milliseconds + 35_000 + assessment - Date.now()))
  })
  options.signal?.addEventListener('abort', stop, {once: true})
  if (options.signal?.aborted) stop()
  const exit = await new Promise<{code: number | null; signal: NodeJS.Signals | null}>(done => {
    child.once('error', error => { workerError = redactor.error(error) })
    child.once('close', (code, signal) => { closed = true; done({code, signal}) })
  })
  const workerProcess: NonNullable<TrialReport['workerProcess']> = {pid: child.pid ?? null, launcher: sandbox ? 'isolation' : 'node', ...exit}
  const termination = `Evaluation ${workerProcess.launcher} child ended: code=${exit.code}, signal=${exit.signal}`
  // A crashed worker cannot run its cleanup callbacks. Reap its remaining
  // process group as well, including children whose parent already exited.
  if (process.platform !== 'win32') kill(true)
  clearTimeout(timer); clearTimeout(forceTimer); options.signal?.removeEventListener('abort', stop)
  stdout(Buffer.from('\n')); stderr(Buffer.from('\n'))
  await writeFile(join(directory, 'worker.log'), log, {mode: 0o600})
  await writeJson(join(directory, 'worker-log.json'), {bytes: logBytes, droppedLines, oversizedLines, complete: !droppedLines && !oversizedLines})
  if (options.runtime) for (const name of ['private.json', 'command.json']) {
    await rm(hostPath(win32.join(options.runtime.root, 'trials', id, name)), {force: true})
  }
  let report: TrialReport, retained: TrialReport | undefined
  try {
    report = JSON.parse(await readFile(join(directory, 'report.json'), 'utf8'))
    if (report.id !== id || report.variant !== variant || !['pass', 'fail', 'inconclusive', 'error', 'interrupted'].includes(report.status)) throw new Error('Invalid worker report')
    retained = report
    if (exit.code !== 0 || exit.signal !== null || workerError || interrupted && report.status !== 'interrupted')
      throw new Error(workerError ?? 'Worker stopped without clean completion')
  } catch (error) {
    report = {...retained, id, variant, status: interrupted ? 'interrupted' : 'error', elapsedMs: Date.now() - started,
      errors: [...(retained?.errors ?? []), {phase: 'supervisor', message: `${termination}; ${workerError ?? redactor.error(error)}`}]}
  }
  report = {...report, workerProcess}
  await writeJson(join(directory, 'report.json'), report)
  // The worker and the subject receive the selected credentials alone. A subject that
  // copied another host credential into its record, for example by reading an environment
  // file through a process Tool, is never reported as a clean pass.
  const exposed = await exposedEvidence(join(reassess ?? directory, 'evidence'), new Redactor(options.hostSecrets ?? []))
  if (exposed.length) {
    report = {...report, status: report.status === 'pass' ? 'inconclusive' : report.status, errors: [...report.errors, {phase: 'supervisor',
      message: `Secret material of the evaluating host is present in evidence: ${exposed.join(', ')}. The files are retained unchanged. The subject recorded these values and may have sent them to its model provider.`}]}
    await writeJson(join(directory, 'report.json'), report)
  }
  return report
}

export async function runExperiment(options: ExperimentOptions) {
  const count = options.repetitions ?? 1
  const cases = options.cases ?? [{scenario: options.scenario, ...(options.input ? {input: options.input} : {})}]
  if (!cases.length || !Number.isSafeInteger(count) || count < 1 || count * cases.length > 100) throw new Error('An experiment requires between 1 and 100 trials')
  const requested = count * cases.length, started = Date.now()
  const directory = options.directory ? resolve(options.directory) : await mkdtemp(join(tmpdir(), 'berry-eval-'))
  if (options.directory) await mkdir(directory)
  options.onStart?.(directory)
  const releases: (() => Promise<void>)[] = []
  const owner = process.platform === 'linux' ? await identity() : undefined
  try {
    await writeJson(join(directory, 'experiment.json'), {status: 'preparing', started: new Date(started).toISOString(), requested, owner})
    const source = options.source ?? await snapshot(resolve(options.root), join(directory, 'source'))
    if (options.source) await verifySource(source)
    // Validate the entire selection before the first subject starts. One source
    // and one desktop cache preparation serve all independent trial profiles.
    const selected = []
    for (const item of cases) {
      const module = sourcePath(source.directory, item.scenario)
      if (!source.files[module]) throw new Error('Scenario is absent from the source snapshot: ' + module)
      const definition = readScenario((await import(pathToFileURL(join(source.directory, module)).href)).default)
      if (options.controlledOnly && definition.modelMode === 'live') throw new Error('Live evaluation requires an explicitly budgeted live run: ' + module)
      if (definition.boundary === 'desktop' && !options.desktop && !options.runtime) throw new Error('Desktop scenario requires a completed distribution: ' + module)
      const input = immutable(item.input ?? {})
      if (!isObject(input)) throw new Error('Scenario input must be a JSON object')
      selected.push({scenario: module, input, definition})
    }
    if (options.controlledOnly) options = {...options, environment: {}}
    const waitMs = options.waitResourceMs ?? 14400000
    if (!Number.isSafeInteger(waitMs) || waitMs < 0 || waitMs > 86400000) throw new Error('Invalid resource waiting allowance')
    const wait = waitMs ? AbortSignal.any([AbortSignal.timeout(waitMs), ...(options.signal ? [options.signal] : [])]) : undefined
    const common = resolve(options.root, execFileSync('git', ['rev-parse', '--git-common-dir'], {cwd: options.root, encoding: 'utf8'}).trim(), 'berry-eval-leases')
    if (options.resource) {
      await writeJson(join(directory, 'experiment.json'), {status: 'waiting-for-resource', requested, source: source.hash, resource: options.resource, owner})
      releases.push(await lease(options.resource, directory, common, wait, true))
    }
    if (options.desktop) {
      await writeJson(join(directory, 'experiment.json'), {status: 'preparing-desktop', requested, source: source.hash, owner})
      const desktop = await prepareDesktop(source.directory, options.desktop.directory, options.desktop.node, join(options.root, 'clients/app/node_modules'))
      const appLock = JSON.parse(await readFile(join(source.directory, 'clients/app/package-lock.json'), 'utf8'))
      if (appLock.packages?.['node_modules/@playwright/test']?.version !== desktop.playwrightVersion) throw new Error('Playwright installation differs from the snapshotted lockfile')
      // A snapshot can overlay packages with Unix symlinks. Windows cannot
      // traverse that overlay: anchor package resolution at an actual retained
      // dependency file, while bootstrap still applies ESM import conditions.
      const dependencyAnchor=await realpath(createRequire(join(resolve(options.root),'package.json')).resolve('eventsource-parser'))
      options = {...options, runtime: {...desktop, dependencies: windowsPath(dependencyAnchor)}}
    }
    // Each trial owns its profile, ports, browser connection and Windows Job.
    // Retain cached artifacts across restarts without serializing independent
    // applications or waiting for an unrelated installation's delivery.
    if (options.runtime) releases.push(await retainDesktop(options.runtime, directory))
    const trials: (TrialReport & {directory: string; scenario: string})[] = []
    const configuration = {requested, scenario: options.scenario, source: source.hash, resource: options.resource ?? null, desktop: options.runtime ?? null,
      started: new Date(started).toISOString(), preparationMs: Date.now() - started, owner,
      cases: selected.map(({scenario, definition}) => ({scenario, boundary: definition.boundary, modelMode: definition.modelMode, timeoutMs: definition.timeoutMs}))}
    const save = (status: string, active?: string) => writeJson(join(directory, 'experiment.json'), {...configuration, status,
      elapsedMs: Date.now() - started, ...(active ? {active} : {}), ...summary(trials), trials})
    await save('running')
    trialsLoop: for (let index = 0; index < count; index++) for (const item of selected) {
      if (options.signal?.aborted) break trialsLoop
      const path = join(directory, 'trials', String(trials.length + 1).padStart(3, '0'))
      let trialOptions: RunOptions = {...options, scenario: item.scenario, input: item.input}
      if (item.definition.boundary !== 'desktop') {
        const {runtime: _runtime, desktop: _desktop, ...apiOptions} = trialOptions
        trialOptions = apiOptions
      }
      if (item.definition.resources?.includes('docker')) trialOptions = {...trialOptions, docker: options.docker ?? await prepareDocker()}
      if (item.definition.resources?.includes('ssh')) trialOptions = {...trialOptions, ssh: options.ssh ?? await prepareSSH(item.input)}
      if (item.definition.resources?.includes('native-harness')) trialOptions = {...trialOptions, nativeHarness: await prepareNativeHarness(item.input)}
      await save('running', path)
      const result = await runTrial(source, path, trialOptions)
      trials.push({...result, directory: path, scenario: item.scenario})
      await save('running')
      // An invalid environment or broken evaluator cannot produce independent
      // quality observations by repeating the same failed setup.
      if (result.status === 'error' || result.status === 'interrupted' || options.stopOnFailure && result.status !== 'pass') break trialsLoop
    }
    const status = options.signal?.aborted ? 'interrupted' : trials.length === requested && trials.every(trial => trial.status === 'pass') ? 'pass' : 'fail'
    await save(status)
    return {directory, source, requested, status, ...summary(trials), trials}
  } catch (error) {
    const previous = await readFile(join(directory, 'experiment.json'), 'utf8').then(JSON.parse).catch(() => ({}))
    await writeJson(join(directory, 'experiment.json'), {...previous, status: options.signal?.aborted ? 'interrupted' : 'error',
      error: new Redactor(Object.values(options.environment ?? {})).error(error)})
    throw error
  } finally { for (const release of releases.reverse()) await release() }
}
