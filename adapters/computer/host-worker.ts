import {homedir, hostname, userInfo} from 'node:os'
import {createReadStream} from 'node:fs'
import {mkdir, readlink, realpath, rm} from 'node:fs/promises'
import {StringDecoder} from 'node:string_decoder'
import {basename, dirname, delimiter, join} from 'node:path'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {LocalExecutableSource, discoveryEnvironment} from '../discovery/locations.ts'
import {registeredEnvironment} from '../discovery/account.ts'
import {hostFrames, hostCapacity, hostShutdown} from './host-bridge.ts'
import {ReversePort} from '../sandbox/port.ts'
import type {RuntimeCandidate, RuntimeProfile} from '../discovery/executables.ts'
import {Refusal} from '../refusal.ts'
import {SystemClock} from '../clock/system.ts'
import {isObject} from '../../utils/object.ts'
import type {LocalComputerResource} from './resource.ts'
import {terminationGrace} from '../process/termination.ts'
import type {Environment, Launch, OwnedLaunch, ProcessHandle} from '../process/contract.ts'
import type {Value} from '../../runtime/memory/value.ts'
import {Content} from '../../runtime/memory/content.ts'
import type {ComputerWorkspace} from './workspace.ts'
import {accountVariables, systemEnvironment} from '../secrets/environment.ts'
import {errorText} from '../../utils/error.ts'
import {JsonLines} from '../../utils/json-lines.ts'
import {modulePreloads} from '../../utils/node-arguments.ts'
import {Logger, logError} from '../../utils/log.ts'
import {randomUUID} from 'node:crypto'

// This shipped helper runs in the selected OS/principal. Discovery is read-only;
// after explicit configuration, actual work uses the ordinary durable Computer.
const environment = systemEnvironment(process.env, [...accountVariables, 'BERRY_COMPONENTS', 'PLAYWRIGHT_BROWSERS_PATH'])
const lifetime = new AbortController(), handles = new Map<string, {handle: ProcessHandle; durable: boolean}>()
// The receiving runtime owns filtering and timing summaries for helper records.
const logging = new Logger({level: 'trace', sink: {write: record => respond({log: record}, true)},
  timestamp: () => new Date().toISOString(), monotonic: () => performance.now()})
  .scope('computer-host').with({service: 'computer-host', runId: randomUUID()})
// Processes see the account's own search path, as its own terminal does.
// Windows registers it; a Linux account assembles it in its login shell's
// startup files (nvm, pyenv, ~/.local/bin), so that shell reports it, as VS
// Code and Zed resolve it. Discovery never runs this; only configured work does.
// A failing or slow read leaves the inherited path, not a broken Computer.
async function accountPath(): Promise<string | undefined> {
  const run = promisify(execFile)
  if (process.platform === 'win32') return (await registeredEnvironment(lifetime.signal).catch(() => undefined))?.PATH
  // A process may run as an account the system's database does not name, as
  // a hosted sandbox runs as its storage owner's uid; it has no login shell.
  const shell = (() => {try {return userInfo().shell} catch {return null}})()
  if (!shell) return
  // Startup files may print; only the text between the markers is the path.
  const shown = run(shell, ['-i', '-l', '-c', 'printf "\\001%s\\001" "$PATH"'], {env: environment, timeout: 5000, maxBuffer: 1048576, signal: lifetime.signal})
  shown.child.stdin?.end()
  return /\u0001([^\u0001]*)\u0001/.exec((await shown.catch(() => ({stdout: ''}))).stdout)?.[1]
}
let readyEnvironment: Promise<void> | undefined
function prepareEnvironment(): Promise<void> {
  return readyEnvironment ??= (async () => {
    const path = await accountPath()
    environment.PATH = dirname(process.execPath) + delimiter + (path || environment.PATH || '')
      + delimiter + join(homedir(), '.local', 'bin')
  })()
}
let computer: LocalComputerResource | undefined, configured: string | undefined
const requests = new Map<number, {controller: AbortController; stream: boolean; done: Promise<void>}>()
async function selectedWorkspace(input: Readonly<Record<string, Value>>, signal: AbortSignal): Promise<ComputerWorkspace> {
  if (!computer || typeof input.workspace !== 'string') throw new Error('Project workspace is required')
  const workspace = await computer.workspace(input.workspace, signal)
  if (workspace.version !== input.workspaceVersion) throw new Error('Original project workspace is unavailable')
  return workspace
}
async function ownerDirectory(scope: Value | undefined): Promise<string> {
  if (typeof scope !== 'string' || !/^[a-f0-9]{64}$/.test(scope)) throw new Error('An exact runtime process scope is required')
  const home = await realpath(homedir())
  return process.platform === 'win32' ? join(home, 'AppData', 'Local', 'Berry', 'processes', scope)
    : join(home, '.local', 'state', 'berry', 'processes', scope)
}
// A browser uses its admitted namespace's profile and ends with this
// connection. The sandbox is its isolation boundary, so Chromium's own namespace
// sandbox, which needs privileges the sandbox withholds, is not used. Its
// profile persists in this home. Chromium is a tree of processes: the
// Computer's process owner leads it as one group and confirms its end, and
// this helper exits only after that. A browser signalled once outlived its
// connection and kept writing to the profile the next connection opened.
type BrowserUse = {endpoint: Promise<string>; ended?: Promise<void>}
const browsers = new Map<string | undefined, BrowserUse>()
async function launchBrowser(scope: string | undefined, retain: (ended: Promise<void>) => void): Promise<string> {
  const started = logging.time()
  const [{chromium}, {Process}] = await Promise.all([import('playwright-core'), import('../process/process.ts'), prepareEnvironment()])
  const root = join(await realpath(homedir()), '.config', 'berry', 'browser')
  const profile = scope === undefined ? root : join(root, '.namespaces', new Content(scope, hostFrames.request).ref.slice(7))
  await mkdir(profile, {recursive: true, mode: 0o700})
  // The profile outlives each sandbox, and every sandbox has its own host name.
  // Chromium refuses a profile locked on another host, so a lock left by a
  // sandbox that no longer exists is removed; one held in this sandbox is kept.
  const lock = await readlink(join(profile, 'SingletonLock')).catch(() => undefined)
  if (lock !== undefined && !lock.startsWith(hostname() + '-'))
    await Promise.all(['SingletonLock', 'SingletonCookie', 'SingletonSocket'].map(name => rm(join(profile, name), {force: true})))
  lifetime.signal.throwIfAborted()
  let diagnostics = '', published!: (endpoint: string) => void, publishedEndpoint: string | undefined
  const endpoint = new Promise<string>(resolve => {published = resolve}), clock = new SystemClock()
  // Only the endpoint is read from its output; the rest is released as it arrives.
  const owned: InstanceType<typeof Process> = new Process({command: chromium.executablePath(), args: ['--headless', '--remote-debugging-port=0',
    '--remote-debugging-address=127.0.0.1', '--user-data-dir=' + profile, '--no-first-run', '--no-default-browser-check', '--no-sandbox',
    // This isolated profile cannot prompt for or borrow the desktop account's
    // Keychain. Without Chromium's automation setting, its network service
    // blocked even loopback navigation in native macOS qualification.
    // https://chromium.googlesource.com/chromium/src/+/HEAD/docs/mac_build_instructions.md#avoiding-system-permissions-dialogs-after-each-build
    ...process.platform === 'darwin' ? ['--use-mock-keychain'] : [],
    // MCP owns the first requested tab. A startup page can appear after CDP
    // admission and race MCP's own page creation.
    '--disable-dev-shm-usage', '--no-startup-window'], cwd: profile, timeout: null, bytes: 1048576}, environment, clock, async fragment => {
    owned.discard(owned.read().cursor)
    if (fragment.stream !== 'stderr') return
    diagnostics = (diagnostics + fragment.text).slice(-8192)
    const found = /DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[a-f0-9-]+)/.exec(diagnostics)?.[1]
    if (found && !publishedEndpoint) {
      publishedEndpoint = found; published(found)
      log.emit('info', 'browser.ready', {durationMs: log.elapsed(started)})
    }
  })
  const log = logging.scope('browser').with({targetId: new Content(profile, hostFrames.request).ref, processId: owned.pid})
  let stopping: number | undefined
  // The Process stop owns both protocol shutdown and confirmed group cleanup.
  const stop = () => {
    stopping ??= log.time()
    void owned.stop(async signal => {
      if (!publishedEndpoint) return
      const started = log.time()
      let phase = 'connect', control: Awaited<ReturnType<typeof chromium.connectOverCDP>> | undefined
      try {
        control = await chromium.connectOverCDP(publishedEndpoint, {timeout: terminationGrace})
        signal.throwIfAborted()
        phase = 'request'
        await (await control.newBrowserCDPSession()).send('Browser.close')
        log.emit('info', 'browser.protocol-close', {phase, outcome: 'accepted', durationMs: log.elapsed(started)})
      } catch (error) {
        log.emit('warn', 'browser.protocol-close', {phase, outcome: 'unknown', durationMs: log.elapsed(started), ...logError(error)})
      } finally {
        await control?.close().catch(error => log.emit('warn', 'browser.protocol-close', {
          phase: 'disconnect', outcome: 'unknown', durationMs: log.elapsed(started), ...logError(error)}))
      }
    }).catch(() => {})
  }
  lifetime.signal.addEventListener('abort', stop, {once: true})
  const ended = owned.done.catch(error => {
    log.emit('error', 'browser.failed', {phase: owned.cleanupFailure ? 'cleanup' : 'process', ...logError(error)})
  }).finally(() => {
    const status = owned.status
    log.emit(status.exitCode === 0 && !owned.cleanupFailure ? 'info' : 'warn', 'browser.ended', {
      outcome: status.state, exitCode: status.exitCode ?? undefined,
      reason: typeof status.signal === 'number' ? 'signal-' + status.signal : status.signal ?? undefined,
      complete: !owned.cleanupFailure, uptimeMs: log.elapsed(started),
      ...(stopping === undefined ? {} : {durationMs: log.elapsed(stopping)})})
    if (browsers.get(scope)?.ended === ended) browsers.delete(scope)
    lifetime.signal.removeEventListener('abort', stop)
  })
  retain(ended)
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([endpoint, ended.then(() => {throw new Error('Browser exited before it was ready')}),
      new Promise<never>((_, reject) => {timer = setTimeout(() => reject(new Error('Browser did not publish its DevTools endpoint')), 30000)})])
  } catch (error) {stop(); throw error}
  finally {clearTimeout(timer)}
}
async function execute(input: Value, signal: AbortSignal): Promise<unknown> {
  if (!isObject(input) || typeof input.action !== 'string') throw new Error('Invalid host request')
  signal.throwIfAborted()
  if (input.action === 'info') return {platform: process.platform, arch: process.arch, home: await realpath(homedir()),
    principal: process.getuid?.().toString() ?? process.env.USERNAME ?? '', node: process.execPath, preloads: modulePreloads(process.execArgv)}
  if (input.action === 'scan' || input.action === 'review') {
    if (typeof input.workspace !== 'string' || !Array.isArray(input.profiles)) throw new Error('Discovery requires an explicit workspace and profiles')
    // Discovery derives its search path from documented conventions and
    // Windows' registered environment; it never runs a login shell.
    const source = new LocalExecutableSource(input.workspace, discoveryEnvironment(process.env, input.profiles as unknown as RuntimeProfile[]))
    return input.action === 'scan' ? source.scan(input.profiles as unknown as RuntimeProfile[], signal)
      : source.review(input.candidate as RuntimeCandidate, input.profiles as unknown as RuntimeProfile[], signal)
  }
  if (input.action === 'realpath') {
    if (typeof input.path !== 'string') throw new Error('Path is required')
    return realpath(input.path)
  }
  if (input.action === 'configure') {
    const directory = input.scope === undefined ? input.directory : await ownerDirectory(input.scope)
    if (typeof input.package !== 'string' || typeof directory !== 'string' || typeof input.workspace !== 'string') throw new Error('Invalid host process scope')
    const guest = input.guest === true
    const identity = JSON.stringify([input.package, directory, input.workspace, guest])
    // Observation helpers do not load the execution/sandbox graph. Its owner
    // acquires it only when this connection receives an explicit process scope.
    const [{LocalComputerResource}, {Workspace}] = await Promise.all([
      import('./resource.ts'), import('../workspace/workspace.ts'), prepareEnvironment(),
    ])
    signal.throwIfAborted()
    if (configured !== undefined && configured !== identity) throw new Error('A host connection cannot change its process scope')
    computer ??= new LocalComputerResource(input.package, environment, new SystemClock(), undefined, undefined, directory, new Workspace(input.workspace), guest ? 'guest' : undefined, logging)
    configured = identity
    return {version: computer.version, platform: computer.platform, directory}
  }
  if (input.action === 'erase') {
    const directory = await ownerDirectory(input.scope)
    if (input.directory !== directory) throw new Error('The original native process owner location changed')
    const {ProcessOwners} = await import('./process-owners.ts')
    signal.throwIfAborted()
    await ProcessOwners.erase(directory)
    return null
  }
  if (!computer) throw new Error('Process access is not configured')
  if (input.action === 'browser') {
    const scope = input.scope
    if (scope !== undefined && (typeof scope !== 'string' || !scope || scope.length > 256)) throw new Refusal('Invalid browser namespace')
    let use = browsers.get(scope)
    if (!use) {
      const opened: BrowserUse = {endpoint: launchBrowser(scope, ended => {opened.ended = ended})}
      browsers.set(scope, opened)
      void opened.endpoint.catch(() => {if (!opened.ended && browsers.get(scope) === opened) browsers.delete(scope)})
      use = opened
    }
    return {endpoint: await use.endpoint}
  }
  if (input.action === 'workspace') {
    if (typeof input.path !== 'string' || input.scope !== undefined && typeof input.scope !== 'string') throw new Error('Project directory and optional namespace are required')
    const workspace = await computer.workspace(input.path, signal, input.scope)
    return {root: workspace.root, version: workspace.version}
  }
  const access = typeof input.workspace === 'string' ? await selectedWorkspace(input, signal) : computer
  if (input.action === 'list') {
    if (!('list' in access) || typeof input.path !== 'string' || !Number.isSafeInteger(input.limit) || Number(input.limit) < 1 || Number(input.limit) > 1000)
      throw new Refusal('Invalid directory listing')
    return access.list(input.path, Number(input.limit), signal)
  }
  if (input.action === 'file') {
    if (!('file' in access) || typeof input.path !== 'string') throw new Refusal('Invalid file request')
    const file = await access.file(input.path, signal)
    try {
      if (input.offset === undefined) return {size: file.size, etag: file.etag}
      if (!Number.isSafeInteger(input.offset) || Number(input.offset) < 0 || !Number.isSafeInteger(input.length)
        || Number(input.length) < 0 || Number(input.length) > 2097152 || input.etag !== file.etag) throw new Refusal('File changed or range is invalid')
      const chunks: Uint8Array[] = []
      for await (const chunk of file.read(Number(input.offset), Number(input.length), signal)) chunks.push(chunk)
      // Only the native host's JSON wire encodes bytes. Consumers receive the
      // same binary reader as a Computer in this process.
      return {raw: Buffer.concat(chunks).toString('base64')}
    } finally {await file.close()}
  }
  if (input.action === 'restore-file') {
    if (!('restoreFile' in access) || typeof input.source !== 'string' || typeof input.path !== 'string' || !isObject(input.expected)
      || !Number.isSafeInteger(input.expected.bytes) || typeof input.expected.sha256 !== 'string'
      || input.version !== undefined && typeof input.version !== 'string') throw new Error('Invalid workspace file transfer')
    const source = input.source
    // The destination can refuse before requesting any bytes. Open the
    // transport file only once Workspace starts consuming it.
    async function* bytes() {yield* createReadStream(source, {highWaterMark: 65536, signal})}
    return access.restoreFile(input.path, bytes(), input.expected as {bytes: number; sha256: string}, signal, input.version)
  }
  if (input.action === 'move' || input.action === 'copy') {
    if (!('move' in access) || typeof input.source !== 'string' || typeof input.path !== 'string') throw new Refusal('Invalid workspace transfer')
    await access[input.action](input.source, input.path, signal)
    return {completed: true}
  }
  if (input.action === 'directory') {
    if (typeof input.path !== 'string') throw new Error('Directory is required')
    return access.directory(input.path)
  }
  if (input.action === 'read-text' || input.action === 'write-text') {
    if (!('readText' in access) || typeof input.path !== 'string') throw new Error('Selected workspace and path are required')
    if (input.action === 'read-text') {
      // The lines travel back in one reply frame; what cannot fit is refused.
      const read = await access.readText(input.path, Number(input.line), input.limit === undefined ? undefined : Number(input.limit),
        input.maxBytes === undefined ? replyBytes : Math.min(Number(input.maxBytes), replyBytes), signal)
      if (Buffer.byteLength(JSON.stringify({id: Number.MAX_SAFE_INTEGER, value: read})) + 1 > replyBytes)
        throw new Refusal('The requested lines do not fit in one reply; request fewer lines')
      return read
    }
    if (typeof input.content !== 'string' || input.version !== undefined && typeof input.version !== 'string') throw new Error('Invalid workspace write')
    return access.writeText(input.path, input.content, input.version, signal)
  }
  if (typeof input.call !== 'string' || !input.call || input.call.length > 512) throw new Error('Original call identity is required')
  const id = input.call
  // Durable journals answer without a live connection; a supervisor recovers
  // a service from them before deciding whether to attach.
  if (input.action === 'inspect') return await computer.inspect(id) ?? null
  if (input.action === 'termination') return await computer.termination(id) ?? null
  if (input.action === 'release') {
    const retained = handles.get(id)
    if (!retained) return null
    if (!retained.handle.finished || retained.handle.cleanupFailure)
      throw new Refusal('Process termination must be confirmed before releasing its result')
    handles.delete(id)
    return null
  }
  if (input.action === 'own' || input.action === 'attach' || input.action === 'start') {
    const existing = handles.get(id)
    if (existing && input.action === 'attach' && !existing.durable) throw new Refusal('This process has no durable owner')
    if (existing && input.action !== 'attach') throw new Error('Original host call already has a connection; no launch was repeated')
    // A caller holding custody resolves credentials before the request and
    // names the values to withhold; this helper never resolves a secret.
    const redactions = input.redactions ?? []
    if (!Array.isArray(redactions) || redactions.length > 128 || redactions.some(value => typeof value !== 'string')) throw new Error('Invalid process redactions')
    let cleanup: string | undefined
    if (input.cleanup !== undefined) {
      if (input.action !== 'own' || typeof input.cleanup !== 'string' || !isObject(input.launch)
        || typeof input.launch.program !== 'string' || dirname(input.launch.program) !== input.cleanup
        || !/^berry-program-[a-zA-Z0-9]+$/.test(basename(input.cleanup))) throw new Refusal('Invalid captured program cleanup')
      cleanup = await computer.directory(input.cleanup)
    }
    // Attaching observes the same owner, including its confirmed exit. An idle
    // ACP connection retires it before continuing; this is never a new launch.
    const handle = existing?.handle ?? (input.action === 'attach' ? await computer.attach(id)
      : input.action === 'start' ? await computer.start(input.launch as Launch, input.environment as Environment, undefined, signal, undefined, {redactions: redactions as string[]})
      : await computer.own(id, input.launch as OwnedLaunch, input.environment as Environment, signal, cleanup, undefined, redactions as string[]))
    if (!existing) {
      const durable = input.action !== 'start'
      handles.set(id, {handle, durable})
      const retire = () => {if (handles.get(id)?.handle === handle) handles.delete(id)}
      // Durable output remains in the journal. Finite output needs an
      // explicit release, but only after the native spawn was acknowledged.
      if (durable) void handle.done.finally(retire).catch(() => {})
      else {
        try {await handle.ready} catch (error) {
          await handle.stop()
          await handle.done.catch(() => {})
          retire()
          throw error
        }
      }
    }
    return {context: handle.context ?? null}
  }
  // An evicted durable handle is still readable from its original journal.
  const handle = handles.get(id)?.handle ?? await computer.attach(id)
  if (input.action === 'wait') {
    signal.throwIfAborted()
    const milliseconds = Math.min(25000, Math.max(0, Number(input.milliseconds) || 0))
    let timer: ReturnType<typeof setTimeout> | undefined
    let cancel!: () => void
    try {
      await Promise.race([handle.done.catch(() => {}), new Promise<void>(resolve => {timer = setTimeout(resolve, milliseconds)}),
        new Promise<void>(resolve => {cancel = resolve; signal.addEventListener('abort', cancel, {once: true})})])
    } finally {clearTimeout(timer); signal.removeEventListener('abort', cancel)}
    return {status: handle.status, finished: handle.finished, cleanupFailure: handle.cleanupFailure?.message ?? null}
  }
  if (input.action === 'resize') {
    if (!handle.resize) throw new Refusal('This process has no terminal to resize')
    await handle.resize(Number(input.cols), Number(input.rows)); return null
  }
  if (input.action === 'write') {
    if (typeof input.chars !== 'string' || typeof input.end !== 'boolean') throw new Error('Invalid process input')
    await handle.write(input.chars, input.end, signal); return null
  }
  if (input.action === 'discard') {await handle.discard(Number(input.after)); return null}
  if (input.action === 'stop') {
    await handle.stop()
    // A failed command can still have confirmed cleanup. Preserve its terminal
    // status instead of turning the command error into an unknown stop outcome.
    await handle.done.catch(() => {})
    return {status: handle.status, finished: handle.finished, cleanupFailure: handle.cleanupFailure?.message ?? null}
  }
  if (input.action === 'read' || input.action === 'observe') {
    const observation = input.action === 'read' ? await handle.read(Number(input.after))
      : await handle.observe(Number(input.after), Math.min(1000, Number(input.milliseconds)), signal)
    // Reading output can straddle completion. Publish terminal facts from the
    // same owner snapshot as finished, never pair it with an earlier running read.
    return {observation: handle.finished ? {...observation, ...handle.status} : observation,
      finished: handle.finished, cleanupFailure: handle.cleanupFailure?.message ?? null}
  }
  throw new Error('Unsupported host request')
}
// The caller rebuilds these classes; their handling differs from a failure.
// Discovery never loads the process graph just to classify its own errors.
async function kind(error: unknown): Promise<{kind?: string}> {
  if (error instanceof Refusal) return {kind: 'refusal'}
  if (!computer) return {}
  const [{OwnerUnavailable, ProcessAbsent}, {SandboxUncertain}] = await Promise.all([import('./owner.ts'), import('../sandbox/contract.ts')])
  return error instanceof ProcessAbsent ? {kind: 'process-absent'} : error instanceof OwnerUnavailable ? {kind: 'owner-unavailable'}
    : error instanceof SandboxUncertain ? {kind: 'sandbox-uncertain'} : {}
}
const decoder = new StringDecoder('utf8'), frames = new JsonLines(hostFrames.request)
let output = Promise.resolve(), queued = 0, exiting = false
function disconnect(code: number) {
  if (exiting) return
  exiting = true; lifetime.abort(); process.stdin.destroy()
  // Original native process owners survive transport loss for later recovery.
  // Join admitted acquisitions before releasing this connection's processes:
  // an opening request may still publish its handle after cancellation.
  const started = logging.time()
  const deadline = setTimeout(() => {
    logging.emit('error', 'host.closed', {outcome: 'deadline', durationMs: logging.elapsed(started)})
    process.exit(1)
  }, hostShutdown)
  void Promise.allSettled([...requests.values()].map(request => request.done)).then(() => Promise.allSettled([
    ...[...browsers.values()].flatMap(use => [use.endpoint, use.ended]),
    ...[...handles].map(async ([id, {handle, durable}]) => {
      if (durable) return
      await handle.stop().catch(error => {
        code = 1
        logging.emit('error', 'host.process-cleanup', {targetId: new Content(id, hostFrames.request).ref, outcome: 'unknown', ...logError(error)})
      })
      await handle.done.catch(() => {})
    }),
  ])).then(() => {
    logging.emit(code ? 'warn' : 'info', 'host.closed', {outcome: code ? 'failed' : 'complete', durationMs: logging.elapsed(started)})
    return output.catch(() => {})
  }).finally(() => {
    clearTimeout(deadline); process.exit(code)
  })
}
const replyBytes = hostFrames.reply
function respond(value: unknown, diagnostic = false) {
  if (exiting && !diagnostic) return
  const bytes = JSON.stringify(value) + '\n'
  const size = Buffer.byteLength(bytes)
  // Diagnostics use the same bounded connection but cannot exhaust the space
  // reserved for replies or prevent cleanup when its reader falls behind.
  if (diagnostic && queued + size > 1048576) return
  if (size > replyBytes || queued + size > 2 * replyBytes) {disconnect(1); return}
  queued += size
  // A reply waits for its reader without a clock: a parent stalled for two
  // seconds on a loaded Mac killed a healthy helper. Its pipe closing ends the
  // write, and the queue bound limits what a slow reader holds.
  output = output.then(() => new Promise<void>((resolve, reject) => process.stdout.write(bytes, error => error ? reject(error) : resolve())))
    .finally(() => {queued -= size})
  void output.catch(() => disconnect(1))
}
process.stdin.on('data', (chunk: Buffer) => {
  try {
    for (const value of frames.push(decoder.write(chunk))) {
      const frame = value as {id: number; value: Value; stream?: true; cancel?: number}
      if (Number.isSafeInteger(frame.cancel)) {requests.get(frame.cancel!)?.controller.abort(); continue}
      const stream = frame.stream === true
      if (!Number.isSafeInteger(frame.id) || requests.has(frame.id) || lifetime.signal.aborted) throw new Error('Invalid host request identity')
      if (stream && [...requests.values()].filter(request => request.stream).length >= hostCapacity.observations) {
        respond({id: frame.id, error: 'Host observation capacity reached; nothing was started', kind: 'refusal'})
        continue
      }
      // A request keeps its caller's cancellation through the same frame owner
      // as observations. Placement adds no deadline to large file operations.
      const controller = new AbortController(), signal = AbortSignal.any([lifetime.signal, controller.signal])
      const run = async () => {
        if (!stream) return execute(frame.value, signal)
        if (!isObject(frame.value)) throw new Error('Unknown host observation')
        if (frame.value.action === 'reverse-port') {
          if (!computer) throw new Error('Computer configuration is required')
          const port = new ReversePort(token => respond({id: frame.id, value: {token}, more: true}))
          const stopped = Promise.withResolvers<void>(), stop = () => stopped.resolve()
          signal.addEventListener('abort', stop, {once: true})
          try {
            const opened = await port.open()
            signal.throwIfAborted()
            respond({id: frame.id, value: opened, more: true})
            await Promise.race([stopped.promise, port.done])
          } finally {signal.removeEventListener('abort', stop); await port.close()}
          return null
        }
        if (frame.value.action !== 'changes' || typeof frame.value.recursive !== 'boolean') throw new Error('Unknown host observation')
        const workspace = await selectedWorkspace(frame.value, signal)
        for await (const changes of workspace.changes(signal, frame.value.recursive)) respond({id: frame.id, value: changes, more: true})
        return null
      }
      const request = run().then(value => respond({id: frame.id, value}), async error => respond({id: frame.id,
        error: errorText(error), ...await kind(error).catch(() => ({}))})).finally(() => {requests.delete(frame.id)})
      requests.set(frame.id, {controller, stream, done: request})
    }
  } catch {disconnect(1)}
})
process.stdin.once('end', () => disconnect(0))
process.stdin.once('error', () => disconnect(1))
process.stdout.once('error', () => disconnect(1))
