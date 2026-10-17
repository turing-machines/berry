import {homedir, hostname, userInfo} from 'node:os'
import {mkdir, readlink, realpath, rm} from 'node:fs/promises'
import {StringDecoder} from 'node:string_decoder'
import {dirname, delimiter, join} from 'node:path'
import {execFile, spawn} from 'node:child_process'
import {promisify} from 'node:util'
import {LocalExecutableSource, discoveryEnvironment} from '../../adapters/discovery/locations.ts'
import {registeredEnvironment} from '../../adapters/discovery/account.ts'
import type {RuntimeCandidate, RuntimeProfile} from '../../adapters/discovery/executables.ts'
import {Workspace, Refusal} from '../../adapters/workspace/workspace.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {isObject} from '../../utils/object.ts'
import type {LocalComputerResource} from './resource.ts'
import type {Launch, ProcessHandle} from '../../machine/computer.ts'
import type {Environment} from '../../machine/secrets.ts'
import type {Json} from '../../machine/memory/value.ts'
import type {ComputerWorkspace} from './contract.ts'

// This shipped helper runs in the selected OS/principal. Discovery is read-only;
// after explicit configuration, actual work uses the ordinary durable Computer.
const environment = Object.fromEntries(Object.entries(process.env).filter(([key, value]) => value !== undefined
  && ['PATH', 'LANG', 'LC_ALL', 'LC_CTYPE', 'SYSTEMROOT', 'TEMP', 'TMP', 'TMPDIR', 'PATHEXT', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMFILES'].includes(key.toUpperCase()))) as Record<string, string>
const lifetime = new AbortController(), handles = new Map<string, ProcessHandle>()
// Processes see the account's own search path, as its own terminal does.
// Windows registers it; a Linux account assembles it in its login shell's
// startup files (nvm, pyenv, ~/.local/bin), so that shell reports it, as VS
// Code and Zed resolve it. Discovery never runs this; only configured work does.
// A failing or slow read leaves the inherited path, not a broken Computer.
async function accountPath(): Promise<string | undefined> {
  const run = promisify(execFile)
  if (process.platform === 'win32') return (await registeredEnvironment(lifetime.signal).catch(() => undefined))?.Path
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
    if (path) {
      for (const name of Object.keys(environment)) if (name.toUpperCase() === 'PATH') delete environment[name]
      environment.PATH = path
    }
    environment.PATH = dirname(process.execPath) + delimiter + (environment.PATH ?? environment.Path ?? '')
      + delimiter + join(homedir(), '.local', 'bin')
  })()
}
let computer: LocalComputerResource | undefined, configured: string | undefined
const requests = new Set<Promise<void>>()
const workspaces = new Map<string, ComputerWorkspace>()
async function ownerDirectory(scope: Json | undefined): Promise<string> {
  if (typeof scope !== 'string' || !/^[a-f0-9]{64}$/.test(scope)) throw new Error('An exact machine process scope is required')
  const home = await realpath(homedir())
  return process.platform === 'win32' ? join(home, 'AppData', 'Local', 'Berry', 'processes', scope)
    : join(home, '.local', 'state', 'berry', 'processes', scope)
}
// A hosted machine's browser: one headless Chromium per connection, ending
// with it. The sandbox is its isolation boundary, so Chromium's own namespace
// sandbox, which needs privileges the sandbox withholds, is not used. Its
// profile persists in this home.
let browser: Promise<string> | undefined
async function launchBrowser(): Promise<string> {
  const [{chromium}] = await Promise.all([import('playwright-core'), prepareEnvironment()])
  const profile = join(await realpath(homedir()), '.config', 'berry', 'browser')
  await mkdir(profile, {recursive: true, mode: 0o700})
  // The profile outlives each sandbox, and every sandbox has its own host name.
  // Chromium refuses a profile locked on another host, so a lock left by a
  // sandbox that no longer exists is removed; one held in this sandbox is kept.
  const lock = await readlink(join(profile, 'SingletonLock')).catch(() => undefined)
  if (lock !== undefined && !lock.startsWith(hostname() + '-'))
    await Promise.all(['SingletonLock', 'SingletonCookie', 'SingletonSocket'].map(name => rm(join(profile, name), {force: true})))
  lifetime.signal.throwIfAborted()
  const child = spawn(chromium.executablePath(), ['--headless', '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1',
    '--user-data-dir=' + profile, '--no-first-run', '--no-default-browser-check', '--no-sandbox', '--disable-dev-shm-usage', 'about:blank'],
  {env: environment, stdio: ['ignore', 'ignore', 'pipe']})
  lifetime.signal.addEventListener('abort', () => child.kill(), {once: true})
  return new Promise<string>((resolve, reject) => {
    let diagnostics = ''
    const timer = setTimeout(() => {child.kill(); reject(new Error('Browser did not publish its DevTools endpoint'))}, 30000)
    child.once('error', error => {clearTimeout(timer); reject(error)})
    child.once('exit', () => {clearTimeout(timer); browser = undefined; reject(new Error('Browser exited before it was ready'))})
    child.stderr.on('data', (chunk: Buffer) => {
      diagnostics = (diagnostics + chunk.toString('utf8')).slice(-8192)
      const endpoint = /DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[a-f0-9-]+)/.exec(diagnostics)?.[1]
      if (endpoint) {clearTimeout(timer); resolve(endpoint)}
    })
  })
}
async function execute(input: Json): Promise<unknown> {
  if (!isObject(input) || typeof input.action !== 'string') throw new Error('Invalid host request')
  const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(35000)])
  if (input.action === 'info') return {platform: process.platform, arch: process.arch, home: await realpath(homedir()),
    principal: process.getuid?.().toString() ?? process.env.USERNAME ?? '', node: process.execPath}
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
    if (typeof input.component !== 'string' || typeof directory !== 'string' || typeof input.workspace !== 'string') throw new Error('Invalid host process scope')
    const projects = input.projectRoots ?? []
    if (!Array.isArray(projects) || projects.length > 32 || projects.some(path => typeof path !== 'string')) throw new Error('Invalid project roots')
    const identity = JSON.stringify([input.component, directory, input.workspace, projects])
    // Observation helpers do not load the execution/sandbox graph. Its owner
    // acquires it only when this connection receives an explicit process scope.
    const [{LocalComputerResource}] = await Promise.all([import('./resource.ts'), prepareEnvironment()])
    signal.throwIfAborted()
    if (configured !== undefined && configured !== identity) throw new Error('A host connection cannot change its process scope')
    computer ??= new LocalComputerResource(input.component, environment, new SystemClock(), undefined, undefined, directory, new Workspace(input.workspace), projects as string[])
    configured = identity
    return {version: computer.version, platform: computer.platform, directory}
  }
  if (input.action === 'erase') {
    const directory = await ownerDirectory(input.scope)
    if (input.directory !== directory) throw new Error('The original native process owner location changed')
    const {ProcessOwners} = await import('./owner.ts')
    signal.throwIfAborted()
    await ProcessOwners.erase(directory)
    return null
  }
  if (!computer) throw new Error('Process access is not configured')
  if (input.action === 'browser') return {endpoint: await (browser ??= launchBrowser())}
  if (input.action === 'workspace') {
    if (typeof input.path !== 'string') throw new Error('Project directory is required')
    const workspace = await computer.workspace(input.path, signal)
    if (workspaces.size >= 64 && !workspaces.has(workspace.root)) throw new Error('Project workspace capacity reached')
    const prior = workspaces.get(workspace.root)
    if (prior && prior.version !== workspace.version) throw new Error('Selected project directory changed')
    workspaces.set(workspace.root, workspace)
    return {root: workspace.root, version: workspace.version}
  }
  const access = typeof input.workspace === 'string' ? workspaces.get(input.workspace) : computer
  if (!access || 'version' in access && input.workspace !== undefined && access.version !== input.workspaceVersion) throw new Error('Original project workspace is unavailable')
  if (input.action === 'import-file') {
    if (!('importFile' in access) || typeof input.source !== 'string' || typeof input.path !== 'string' || !isObject(input.expected)
      || !Number.isSafeInteger(input.expected.bytes) || typeof input.expected.sha256 !== 'string') throw new Error('Invalid workspace file transfer')
    return access.importFile(input.source, input.path, input.expected as {bytes: number; sha256: string}, signal)
  }
  if (input.action === 'directory') {
    if (typeof input.path !== 'string') throw new Error('Directory is required')
    return access.directory(input.path)
  }
  if(input.action==='read-text' || input.action==='write-text') {
    if(typeof input.path!=='string')throw new Error('Workspace path is required')
    try {
      if(input.action==='read-text') {
        // The lines travel back in one reply frame; what cannot fit is refused.
        const read=await access.readText(input.path,Number(input.line),input.limit===undefined ? undefined : Number(input.limit),
          input.maxBytes===undefined ? replyBytes : Math.min(Number(input.maxBytes),replyBytes),signal)
        if(Buffer.byteLength(JSON.stringify({id:Number.MAX_SAFE_INTEGER,value:read}))+1>replyBytes)
          throw new Refusal('The requested lines do not fit in one reply; request fewer lines')
        return read
      }
      if(typeof input.content!=='string' || input.version!==undefined && typeof input.version!=='string')throw new Error('Invalid workspace write')
      return await access.writeText(input.path,input.content,input.version as string|undefined,signal)
    } catch(error){if(error instanceof Refusal)return {refused:true};throw error}
  }
  if (typeof input.call !== 'string' || !input.call || input.call.length > 512) throw new Error('Original call identity is required')
  const id = input.call
  // Durable journals answer without a live connection; a supervisor recovers
  // a service from them before deciding whether to attach.
  if (input.action === 'inspect') return await computer.inspect(id) ?? null
  if (input.action === 'termination') return await computer.termination(id) ?? null
  if (input.action === 'own' || input.action === 'attach' || input.action === 'start') {
    // Completed connections can be attached again through the durable owner;
    // do not exhaust a host merely because eight earlier turns finished.
    for (const [key, handle] of handles) if (key !== id && handle.finished) handles.delete(key)
    if (handles.size >= 8 && !handles.has(id)) throw new Error('Host process connection capacity reached')
    if (handles.has(id)) throw new Error('Original host call already has a connection; no launch was repeated')
    // A caller holding custody resolves credentials before the request and
    // names the values to withhold; this helper never resolves a secret.
    const redactions = input.redactions ?? []
    if (!Array.isArray(redactions) || redactions.length > 128 || redactions.some(value => typeof value !== 'string')) throw new Error('Invalid process redactions')
    const handle = input.action === 'attach' ? await computer.attach(id)
      : input.action === 'start' ? await computer.start(input.launch as Launch, input.environment as Environment, undefined, signal, redactions as string[])
      : await computer.own(id, input.launch as Launch, input.environment as Environment, signal, undefined, redactions as string[])
    handles.set(id, handle)
    void handle.done.catch(() => {})
    return {context: handle.context ?? null}
  }
  const handle = handles.get(id)
  if (!handle) throw new Error('Original process connection is unavailable')
  if (input.action === 'wait') {
    const milliseconds = Math.min(25000, Math.max(0, Number(input.milliseconds) || 0))
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([handle.done.catch(() => {}), new Promise<void>(resolve => {timer = setTimeout(resolve, milliseconds)}), new Promise<void>(resolve => lifetime.signal.addEventListener('abort', () => resolve(), {once: true}))])
    clearTimeout(timer)
    return {finished: handle.finished, cleanupFailure: handle.cleanupFailure?.message ?? null}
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
  if (input.action === 'stop') {await handle.stop(); await handle.done; return {cleanupFailure: handle.cleanupFailure?.message ?? null}}
  if (input.action === 'read' || input.action === 'observe') {
    const observation = input.action === 'read' ? await handle.read(Number(input.after))
      : await handle.observe(Number(input.after), Math.min(1000, Number(input.milliseconds)), signal)
    return {observation, finished: handle.finished, cleanupFailure: handle.cleanupFailure?.message ?? null}
  }
  throw new Error('Unsupported host request')
}
// The caller rebuilds these classes; their handling differs from a failure.
// Discovery never loads the process graph just to classify its own errors.
async function kind(error: unknown): Promise<{kind?: string}> {
  if (error instanceof Refusal) return {kind: 'refusal'}
  if (!computer) return {}
  const [{OwnerUnavailable}, {SandboxUncertain}, {ProcessAbsent}] = await Promise.all([import('./owner.ts'), import('../sandbox/contract.ts'), import('./contract.ts')])
  return error instanceof ProcessAbsent ? {kind: 'process-absent'} : error instanceof OwnerUnavailable ? {kind: 'owner-unavailable'}
    : error instanceof SandboxUncertain ? {kind: 'sandbox-uncertain'} : {}
}
const decoder = new StringDecoder('utf8')
let buffer = '', output = Promise.resolve(), queued = 0, exiting = false
function disconnect(code: number) {
  if (exiting) return
  exiting = true; lifetime.abort(); process.stdin.destroy()
  // Transport loss is not process cleanup. Original native owners retain their
  // finite deadlines and can only be attached/stopped by subsequent recovery.
  // Join admitted callbacks and pending output. The deadline bounds an
  // uncooperative operation; an idle helper has no reason to wait a full second.
  const deadline = setTimeout(() => process.exit(code), 1000)
  void Promise.allSettled([...requests]).then(() => output.catch(() => {})).finally(() => {
    clearTimeout(deadline); process.exit(code)
  })
}
const replyBytes = 4 * 1048576
function respond(value: unknown) {
  if (exiting) return
  const bytes = JSON.stringify(value) + '\n'
  const size = Buffer.byteLength(bytes)
  if (size > replyBytes || queued + size > 8 * 1048576) {disconnect(1); return}
  queued += size
  const timer = setTimeout(() => disconnect(1), 2000)
  output = output.then(() => new Promise<void>((resolve, reject) => process.stdout.write(bytes, error => error ? reject(error) : resolve())))
    .finally(() => {queued -= size; clearTimeout(timer)})
  void output.catch(() => disconnect(1))
}
process.stdin.on('data', (chunk: Buffer) => {
  buffer += decoder.write(chunk)
  if (Buffer.byteLength(buffer) > 2 * 1048576) {disconnect(1); return}
  for (;;) {
    const end = buffer.indexOf('\n')
    if (end < 0) break
    const line = buffer.slice(0, end); buffer = buffer.slice(end + 1)
    let frame: {id: number; value: Json}
    try {
      frame = JSON.parse(line) as typeof frame
      if (!Number.isSafeInteger(frame.id) || requests.size >= 32 || lifetime.signal.aborted) throw new Error('Host capacity refused')
    } catch {disconnect(1); return}
    const request = execute(frame.value).then(value => respond({id: frame.id, value}), async error => respond({id: frame.id,
      error: error instanceof Error ? error.message : 'Host operation failed', ...await kind(error).catch(() => ({}))})).finally(() => requests.delete(request))
    requests.add(request)
  }
})
process.stdin.once('end', () => disconnect(0))
process.stdin.once('error', () => disconnect(1))
process.stdout.once('error', () => disconnect(1))
