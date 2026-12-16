import {fork, spawnSync, execFileSync} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {mkdir, readFile, writeFile, realpath, stat} from 'node:fs/promises'
import {homedir} from 'node:os'
import {dirname, join, relative, resolve, sep} from 'node:path'
import {repositoryScenario} from './suite.ts'
import {scenarioInput, defaultAssessmentMs, trialLifetime, type EvaluationModel, type EvaluationProfile, type PackageCase} from './scenario.ts'
import type {TrialSubject} from './package-subject.ts'
import {digest, exposedEvidence, Redactor, writeJson} from './evidence.ts'
import {sourcePath, type Snapshot} from './source.ts'
import type {ReviewPlan} from './reviewer.ts'
import type {Assessment} from './assessment.ts'
import {isolation} from './isolation.ts'
import {cliArtifact} from '../scripts/cli-artifact.ts'
import {pythonPaths} from './python.ts'
import {Logger} from '../utils/log.ts'
import {terminate} from '../adapters/process/termination.ts'
import {processGroupRunning} from '../adapters/process/process-identity.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import type {CredentialAccess} from '../host/credential-access.ts'
import {lendCredentials} from './worker-credential.ts'
import type {ObservedLatency} from './steps.ts'
import {readUsage, unresolvedCharges} from './usage-observation.ts'

export type TrialReport = Readonly<{
  id: string
  variant: string
  status: 'pass' | 'fail' | 'inconclusive' | 'error' | 'interrupted'
  elapsedMs: number
  subjectSpend?: Readonly<{confirmedUSD: string; complete: boolean}>
  userLatency?: readonly ObservedLatency[]
  timedOut?: true
  assessment?: Assessment
  errors: readonly Readonly<{phase: string; message: string}>[]
  // The supervisor's direct fork child is bwrap when isolated. Its exit code
  // and signal do not attest the cause of death of a nested subject process.
  workerProcess?: Readonly<{pid: number | null; launcher: 'isolation' | 'node'; code: number | null; signal: NodeJS.Signals | null}>
}>
// The worker reports its outcome; only its supervisor measures the full lifetime.
export type WorkerReport = Omit<TrialReport, 'elapsedMs' | 'workerProcess' | 'subjectSpend'>
const activityKinds = ['phase', 'waiting', 'done', 'failed', 'runtime', 'agent'] as const
export type TrialActivity = typeof activityKinds[number]
export type RunOptions = Readonly<{
  root: string
  scenario: string
  repetitions?: number
  input?: Readonly<Record<string, unknown>>
  timeoutMs?: number
  environment?: Readonly<Record<string, string>>
  credentials?: Readonly<Record<string, CredentialAccess>>
  logLevel?: string
  // Credentials of the evaluating host that are not given to the trial. They stay in
  // the supervisor and are only searched for in the evidence the trial retained.
  hostSecrets?: readonly string[]
  signal?: AbortSignal
  onActivity?: (kind: TrialActivity, label: string) => void
  resource?: string
  waitResourceMs?: number
  executionProfile?: EvaluationProfile
  fundingDirectory?: string
  models?: readonly EvaluationModel[]
  gradingRevision?: string
  harness?: Readonly<{worker: string; read: readonly string[]; identity: string; preload?: string}>
  reviewers?: Readonly<Record<string, ReviewPlan>>
  requireIsolation?: boolean
  browserDirectory?: string
  docker?: Readonly<{socket: string; device: number; inode: number}>
  ssh?: Readonly<Record<'identity' | 'knownHosts', Readonly<{path: string; device: number; inode: number}>>>
  nativeHarness?: Readonly<{read: readonly string[]; write: readonly string[];
    runtimes: readonly Readonly<{profile: string; executable: string; device: number; inode: number}>[];
    modelProviders: readonly string[]}>
}>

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

export type TrialOptions = Omit<RunOptions, 'root' | 'repetitions' | 'scenario'> & (
  {scenario: string; subject?: never} | {scenario: PackageCase; subject: TrialSubject})

export async function runTrial(source: Snapshot, directory: string, options: TrialOptions,
  reassess?: string): Promise<TrialReport> {
  const id = randomUUID(), started = performance.now(), timestamp = new Date().toISOString(), hardMs = options.timeoutMs ?? 3_600_000
  const requested = scenarioInput(options.input)
  if (!Number.isSafeInteger(hardMs) || hardMs <= 0 || hardMs > 86_400_000) throw new Error('Invalid trial timeout')
  const module = options.subject ? options.scenario.id : sourcePath(source.directory, options.scenario)
  const definition = options.subject ? options.scenario : await repositoryScenario(source.directory, module, path => Object.hasOwn(source.files, path))
  const resources = reassess ? [] : definition.resources ?? []
  const cli = resources.includes('cli') ? await cliArtifact(requested.artifact) : undefined
  const input = cli ? {...requested, artifact: cli.directory} : requested
  const python = process.platform === 'linux' && resources.includes('python') ? await pythonPaths(input.python) : []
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
  const protectedEvidence = new Redactor(options.hostSecrets)
  const logLevel = options.logLevel ?? process.env.BERRY_LOG ?? 'debug'
  new Logger({sink: {write() {}}, level: logLevel, timestamp: () => '', monotonic: () => 0})
  const {models} = options
  const credentials = Object.entries(options.credentials ?? {}).map(([name, {revision, destination}]) => [name, {revision, destination}])
  // Package and CLI trials exercise a resolved artifact. A repository
  // scenario can construct its subject from source, so its snapshot is the boundary.
  const artifact = options.subject ? {bundle: options.subject.root, entry: options.subject.entry}
    : cli ? {cli: cli.archive} : {source: source.hash}
  const variant = reassess ? (JSON.parse(await readFile(join(reassess, 'manifest.json'), 'utf8')) as {variant: string}).variant
    : digest(JSON.stringify({artifact, model: options.executionProfile?.direct ?? null}))
  if (typeof variant !== 'string' || !/^[a-f0-9]{64}$/.test(variant)) throw new Error('Missing evaluated subject identity')
  await mkdir(dirname(directory), {recursive: true})
  await mkdir(directory)
  const dependencies = Object.values(source.dependencies).flatMap(scope => [scope.root, ...scope.links])
  const sandbox = reassess ? undefined
    : isolation({read: [source.directory, ...dependencies, ...cli?.read ?? [], ...python, ...options.harness?.read ?? [], ...(docker ? [docker.socket] : []),
      ...(ssh ? [ssh.identity.path, ssh.knownHosts.path] : []), ...nativeHarness?.read ?? [], ...(options.browserDirectory ? [options.browserDirectory] : [])],
      write: [directory, ...(options.fundingDirectory ? [options.fundingDirectory] : []), ...nativeHarness?.write ?? []]})
  if (options.requireIsolation && !sandbox && !reassess) throw new Error('Required Linux evaluation isolation is unavailable')
  const sourceDirectory = options.subject ? relative(directory, source.directory).split(sep).join('/') : source.directory
  const sourceRevision = options.gradingRevision ?? source.hash
  const gradingRevision = options.reviewers ? digest(JSON.stringify([sourceRevision, options.reviewers])) : sourceRevision
  const manifest = {id, variant, scenario: module, source: {hash: source.hash, commit: source.commit, ...(source.uncommitted ? {uncommitted: source.uncommitted} : {}), directory: sourceDirectory},
    started: timestamp, timeoutMs: hardMs, input, logLevel, gradingRevision,
    isolation: sandbox ? 'filesystem' : 'none', resources,
    ...(options.executionProfile ? {executionProfile: options.executionProfile} : {}),
    ...(options.fundingDirectory && {fundingDirectory: relative(directory, options.fundingDirectory)}),
    ...(credentials.length && {credentials: Object.fromEntries(credentials)}),
    ...(models && {models}),
    ...(options.harness ? {harness: options.harness.identity} : {}),
    ...(cli && {cli: cli.archive}),
    ...(options.subject && {subject: options.subject}),
    ...(options.reviewers && {reviewers: options.reviewers}),
    ...(options.onActivity && {observe: true}),
    ...(python.length ? {python} : {}),
    ...(docker ? {docker} : {}),
    ...(ssh ? {ssh} : {}),
    ...(nativeHarness ? {nativeHarness} : {}),
    ...(options.browserDirectory ? {browserDirectory: options.browserDirectory} : {}),
    node: process.version, platform: process.platform, architecture: process.arch, ...(reassess ? {reassess} : {})}
  await writeJson(join(directory, 'manifest.json'), redactor.value(manifest))
  // Values interpreted as scenario data must never silently change through redaction.
  if (JSON.stringify(redactor.value(input)) !== JSON.stringify(input)) throw new Error('Secret material is not permitted in scenario input')
  const profile = join(directory, 'profile')
  await mkdir(profile)
  const temporary = join(profile, 'modules')
  if (options.subject) await mkdir(temporary)
  const child = fork(options.harness?.worker ?? join(source.directory, 'evals/worker.ts'), [directory], {
    cwd: source.directory, windowsHide: true, detached: process.platform !== 'win32',
    env: {...systemEnvironment(), HOME: profile, USERPROFILE: profile,
      APPDATA: join(profile, 'roaming'), LOCALAPPDATA: join(profile, 'local'),
      XDG_CONFIG_HOME: join(profile, 'config'), XDG_CACHE_HOME: join(profile, 'cache'), XDG_DATA_HOME: join(profile, 'data'),
      ...(options.browserDirectory ? {PLAYWRIGHT_BROWSERS_PATH: options.browserDirectory} : {}),
      ...(docker ? {DOCKER_HOST: 'unix://' + docker.socket} : {}),
      ...options.environment, ...(options.subject && {TMPDIR: temporary, TEMP: temporary, TMP: temporary}), BERRY_LOG: logLevel}, silent: true,
    ...(sandbox ? {execPath: sandbox.command, execArgv: [...sandbox.args, ...options.harness?.preload ? ['--import', options.harness.preload] : []]}
      : {execArgv: options.harness?.preload ? ['--import', options.harness.preload] : []}),
  })
  let closed = false, interrupted = false, workerError: string | undefined, log = '', logBytes = 0, droppedLines = 0, oversizedLines = 0
  if (credentials.length) lendCredentials(child, options.credentials!, options.signal ?? AbortSignal.timeout(hardMs), value => {
    redactor.remember(value)
    protectedEvidence.remember(value)
  })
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
  let running = false, finalizing = false, assessmentMs = defaultAssessmentMs, cancelledAt = 0
  const armForce = () => {
    clearTimeout(forceTimer)
    forceTimer = setTimeout(() => kill(true), Math.max(1, cancelledAt + (finalizing ? trialLifetime(0, assessmentMs) : 5000) - performance.now()))
  }
  const stop = () => {
    if (interrupted || closed) return
    interrupted = true; cancelledAt = performance.now()
    // Signalling the entire PID namespace kills its init before collectors can
    // export History. The exact fork channel requests cooperative cancellation;
    // an unresponsive worker still loses its whole process group after five seconds.
    if (child.connected) child.send({type: 'cancel'}, error => {if (error) workerError = redactor.error(error)})
    armForce()
  }
  let timedOut = false
  const expire = () => {if (!interrupted && !closed) {timedOut = true; stop()}}
  let timer = setTimeout(expire, trialLifetime(hardMs, defaultAssessmentMs))
  child.on('message', (message: unknown) => {
    if (!message || typeof message !== 'object') return
    if ('activity' in message && 'label' in message && typeof message.label === 'string') {
      const kind = activityKinds.find(kind => kind === message.activity)
      if (kind === 'phase' && message.label === 'collecting') {
        finalizing = true
        if (interrupted) armForce()
      }
      if (kind) options.onActivity?.(kind, protectedEvidence.text(redactor.text(message.label)).slice(0, 1024))
      return
    }
    if (running || !('timeoutMs' in message) || !Number.isSafeInteger(message.timeoutMs)) return
    const milliseconds = Number(message.timeoutMs)
    const assessment = 'assessmentTimeoutMs' in message ? Number(message.assessmentTimeoutMs) : defaultAssessmentMs
    if (milliseconds <= 0 || milliseconds > hardMs || !Number.isSafeInteger(assessment) || assessment < 1 || assessment > 600000) return
    running = true; assessmentMs = assessment
    clearTimeout(timer)
    // Preparation remains bounded by the initial supervisor timer. A prepared
    // worker gets its execution allowance once, independently of import/IO cost.
    timer = setTimeout(expire, trialLifetime(milliseconds, assessment))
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
  if (process.platform !== 'win32' && child.pid) {
    kill(true)
    try {
      await terminate(name => {
        if (name === 0) return processGroupRunning(child.pid!)
        try {process.kill(-child.pid!, name); return true}
        catch (error) {if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false; throw error}
      }, Promise.resolve(), new SystemClock())
    } catch (error) {workerError = redactor.error(error)}
  }
  clearTimeout(timer); clearTimeout(forceTimer); options.signal?.removeEventListener('abort', stop)
  stdout(Buffer.from('\n')); stderr(Buffer.from('\n'))
  await writeFile(join(directory, 'worker.log'), log, {mode: 0o600})
  await writeJson(join(directory, 'worker-log.json'), {bytes: logBytes, droppedLines, oversizedLines, complete: !droppedLines && !oversizedLines})
  let outcome: WorkerReport, retained: WorkerReport | undefined
  try {
    outcome = JSON.parse(await readFile(join(directory, 'report.json'), 'utf8'))
    if (outcome.id !== id || outcome.variant !== variant || !['pass', 'fail', 'inconclusive', 'error', 'interrupted'].includes(outcome.status)) throw new Error('Invalid worker report')
    retained = outcome
    if (exit.code !== 0 || exit.signal !== null || workerError || interrupted && outcome.status !== 'interrupted')
      throw new Error(workerError ?? 'Worker stopped without clean completion')
  } catch (error) {
    outcome = {...retained, id, variant, status: interrupted ? 'interrupted' : 'error',
      errors: [...(retained?.errors ?? []), {phase: 'supervisor', message: `${termination}; ${workerError ?? redactor.error(error)}`}]}
  }
  let report: TrialReport = {...outcome, ...(timedOut ? {timedOut: true as const} : {}), elapsedMs: performance.now() - started, workerProcess}
  if (!reassess) {
    try {
      const observed = await readUsage(directory)
      report = {...report, subjectSpend: {confirmedUSD: observed?.usage.usd ?? '0',
        complete: !unresolvedCharges({...(observed && {usage: observed}), modelMode: definition.modelMode})}}
    } catch (error) {
      report = {...report, errors: [...report.errors, {phase: 'usage', message: redactor.error(error)}]}
    }
  }
  await writeJson(join(directory, 'report.json'), report)
  // The worker and the subject receive the selected credentials alone. A subject that
  // copied another host credential into its record, for example by reading an environment
  // file through a process Tool, is never reported as a clean pass.
  const exposed = await exposedEvidence(join(reassess ?? directory, 'evidence'), protectedEvidence)
  if (exposed.length) {
    report = {...report, status: report.status === 'pass' ? 'inconclusive' : report.status, errors: [...report.errors, {phase: 'supervisor',
      message: `Secret material of the evaluating host is present in evidence: ${exposed.join(', ')}. The files are retained unchanged. The subject recorded these values and may have sent them to its model provider.`}]}
    await writeJson(join(directory, 'report.json'), report)
  }
  return report
}
