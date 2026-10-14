import {homedir} from 'node:os'
import {realpath} from 'node:fs/promises'
import {StringDecoder} from 'node:string_decoder'
import {dirname, delimiter, win32, join} from 'node:path'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {LocalExecutableSource} from '../../adapters/discovery/locations.ts'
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
// WSL interoperability inherits a Linux PATH. Read only the native account's
// registered search path through a fixed system command, without startup files.
const lifetime = new AbortController(), handles = new Map<string, ProcessHandle>()
let readyEnvironment: Promise<void> | undefined
function prepareEnvironment(): Promise<void> {
  return readyEnvironment ??= (async () => {
    if (process.platform === 'win32') {
      const root = process.env.SystemRoot ?? 'C:\\Windows'
      const {stdout} = await promisify(execFile)(win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
          "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); [Environment]::ExpandEnvironmentVariables([Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User'))"],
        {timeout: 5000, maxBuffer: 65536, windowsHide: true, signal: lifetime.signal})
      for (const name of Object.keys(environment)) if (name.toUpperCase() === 'PATH') delete environment[name]
      environment.PATH = stdout.trim()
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
async function execute(input: Json): Promise<unknown> {
  if (!isObject(input) || typeof input.action !== 'string') throw new Error('Invalid host request')
  const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(35000)])
  if (input.action === 'info') return {platform: process.platform, arch: process.arch, home: await realpath(homedir()),
    principal: process.getuid?.().toString() ?? process.env.USERNAME ?? '', node: process.execPath}
  if (input.action === 'scan' || input.action === 'review') {
    if (typeof input.workspace !== 'string' || !Array.isArray(input.profiles)) throw new Error('Discovery requires an explicit workspace and profiles')
    await prepareEnvironment()
    signal.throwIfAborted()
    const source = new LocalExecutableSource(input.workspace, environment)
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
      if(input.action==='read-text')return await access.readText(input.path,Number(input.line),input.limit===undefined ? undefined : Number(input.limit),signal)
      if(typeof input.content!=='string' || input.version!==undefined && typeof input.version!=='string')throw new Error('Invalid workspace write')
      return await access.writeText(input.path,input.content,input.version as string|undefined,signal)
    } catch(error){if(error instanceof Refusal)return {refused:true};throw error}
  }
  if (typeof input.call !== 'string' || !input.call || input.call.length > 512) throw new Error('Original call identity is required')
  const id = input.call
  if (input.action === 'own' || input.action === 'attach') {
    // Completed connections can be attached again through the durable owner;
    // do not exhaust a host merely because eight earlier turns finished.
    for (const [key, handle] of handles) if (key !== id && handle.finished) handles.delete(key)
    if (handles.size >= 8 && !handles.has(id)) throw new Error('Host process connection capacity reached')
    if (handles.has(id)) throw new Error('Original host call already has a connection; no launch was repeated')
    const handle = input.action === 'attach' ? await computer.attach(id)
      : await computer.own(id, input.launch as Launch, input.environment as Environment, signal)
    handles.set(id, handle)
    void handle.done.catch(() => {})
    return {context: handle.context ?? null}
  }
  const handle = handles.get(id)
  if (!handle) throw new Error('Original process connection is unavailable')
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
function respond(value: unknown) {
  if (exiting) return
  const bytes = JSON.stringify(value) + '\n'
  const size = Buffer.byteLength(bytes)
  if (size > 4 * 1048576 || queued + size > 8 * 1048576) {disconnect(1); return}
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
    const request = execute(frame.value).then(value => respond({id: frame.id, value}), error => respond({id: frame.id,
      error: error instanceof Error ? error.message : 'Host operation failed'})).finally(() => requests.delete(request))
    requests.add(request)
  }
})
process.stdin.once('end', () => disconnect(0))
process.stdin.once('error', () => disconnect(1))
process.stdout.once('error', () => disconnect(1))
