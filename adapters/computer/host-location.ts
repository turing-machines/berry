import {execFile} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {promisify} from 'node:util'
import {existsSync, readFileSync} from 'node:fs'
import {mkdir, mkdtemp, rename, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {dirname, join, win32} from 'node:path'
import {fileURLToPath} from 'node:url'
import {buildHostRuntime} from './build-host.ts'
import {nodeVersion} from './node-distribution.ts'
import {BerryDirectories} from '../discovery/berry-directories.ts'
import {HostBridge, hostFrames, type HostLaunch} from './host-bridge.ts'
import {LocalExecutableSource, wslDistributionPattern, type ExecutableSource, type DiscoveryLocation, type ExecutableInventory, type ExecutableReview, type HostEndpoint} from '../discovery/locations.ts'
import type {RuntimeCandidate, RuntimeProfile} from '../discovery/executables.ts'
import type {Value} from '../../runtime/memory/value.ts'
import {Content} from '../../runtime/memory/content.ts'
import {accountVariables, systemEnvironment} from '../secrets/environment.ts'
import {Logger, logError} from '../../utils/log.ts'

const execute = promisify(execFile)
export type HostInformation = Readonly<{platform: string; arch: string; home: string; principal: string; node: string; preloads: readonly string[]}>

// The other platform's Node is acquired when its host is first opened, never
// shipped: a Windows computer without WSL never needs Linux Node. It is the
// pinned, checksum-verified archive of the Node every package runs, moved
// into the account cache whole, so concurrent first uses converge on one
// runtime without changing the installed package.
async function helper(platform: 'linux' | 'win32', signal: AbortSignal) {
  const directory = join(new BerryDirectories().cache, 'runtimes', `${platform}-${process.arch}`, nodeVersion)
  const runtime = join(directory, platform === 'win32' ? 'node.exe' : 'node'), stamp = join(directory, 'runtime.json')
  if (!existsSync(stamp) || JSON.parse(readFileSync(stamp, 'utf8')).version !== nodeVersion) {
    const downloads = await mkdtemp(join(tmpdir(), 'berry-node-')), staging = directory + '.' + randomUUID()
    try {
      await buildHostRuntime(platform, process.arch as 'x64' | 'arm64', staging, downloads, signal)
      await mkdir(dirname(directory), {recursive: true})
      // Published runtimes are immutable. Concurrent first uses can adopt the
      // winner, never rename a binary another host is about to execute.
      try {await rename(staging, directory)}
      catch (error) {
        if (!['EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')
          || !existsSync(stamp) || JSON.parse(readFileSync(stamp, 'utf8')).version !== nodeVersion) throw error
      }
    } finally {await Promise.all([downloads, staging].map(path => rm(path, {recursive: true, force: true})))}
  }
  return {runtime, worker: fileURLToPath(new URL('./host-worker.ts', import.meta.url))}
}
const hostEnvironment = () => systemEnvironment(process.env, [...accountVariables, 'BERRY_COMPONENTS'])

async function observe(command: string, args: string[], signal: AbortSignal): Promise<string> {
  const {stdout} = await execute(command, args, {env: hostEnvironment(), windowsHide: true, timeout: 10000, maxBuffer: 65536, signal, encoding: 'buffer'})
  // wsl.exe uses UTF-16 for its own listing; child utilities emit UTF-8.
  return stdout.includes(0) ? stdout.toString('utf16le').replace(/^\uFEFF/, '') : stdout.toString('utf8')
}
function wslExecutable(): string {
  if (process.platform !== 'win32') throw new Error('WSL enumeration requires its Windows host')
  return win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'wsl.exe')
}
export async function wslDistributions(signal: AbortSignal): Promise<readonly string[]> {
  if (process.platform !== 'win32' || !existsSync(wslExecutable())) return []
  const result = await observe(wslExecutable(), ['--list', '--quiet'], signal)
  const names = result.split(/\r?\n/).map(name => name.trim()).filter(Boolean)
  if (names.length > 16 || names.some(name => !wslDistributionPattern.test(name))) throw new Error('WSL distribution list exceeds its supported bounds')
  return [...new Set(names)].filter(name => !name.startsWith('docker-desktop'))
}

export async function hostPath(endpoint: HostEndpoint, path: string, signal: AbortSignal): Promise<string> {
  if (endpoint.kind === 'wsl') {
    // UNC source checkouts can be read directly only in their original distro.
    const shared = /^\\\\(?:wsl\.localhost|wsl\$)\\([^\\]+)\\(.*)$/i.exec(path)
    if (shared && shared[1]!.toLowerCase() === endpoint.distribution.toLowerCase()) return '/' + shared[2]!.replaceAll('\\', '/')
    return (await observe(wslExecutable(), ['--distribution', endpoint.distribution, '--exec', '/usr/bin/wslpath', '-a', '-u', path], signal)).trim()
  }
  if (process.platform !== 'linux') throw new Error('Windows interop requires a WSL host')
  return (await observe('/usr/bin/wslpath', ['-a', '-w', path], signal)).trim()
}

export async function openHost(endpoint: HostEndpoint, signal: AbortSignal, log = Logger.silent()): Promise<Readonly<{bridge: HostBridge; information: HostInformation}>> {
  let launch: HostLaunch
  if (endpoint.kind === 'wsl') {
    const {runtime, worker} = await helper('linux', signal)
    // No login shell or startup script runs. Only system env and our pinned
    // helper execute; candidate programs remain inert throughout discovery.
    // Translate both paths inside this one WSL launch, avoiding two additional
    // Windows-to-WSL process launches just to locate the shipped helper.
    launch = {command: wslExecutable(), args: ['--distribution', endpoint.distribution, '--exec', '/bin/sh', '-c',
      'berry_node=$(/usr/bin/wslpath -a -u "$1") && berry_worker=$(/usr/bin/wslpath -a -u "$2") && '
      + 'exec /usr/bin/env -i HOME="$HOME" USER="$USER" PATH=/usr/local/bin:/usr/bin:/bin "$berry_node" "$berry_worker"',
      'berry-host', runtime, worker], environment: hostEnvironment()}
  } else {
    const {runtime, worker} = await helper('win32', signal)
    launch = {command: runtime, args: [await hostPath(endpoint, worker, signal)], environment: hostEnvironment()}
  }
  signal.throwIfAborted()
  const bridge = new HostBridge(launch, log)
  try {
    const information = await bridge.request<HostInformation>({action: 'info'}, signal)
    if (endpoint.principal && information.principal !== endpoint.principal
      || information.platform !== (endpoint.kind === 'wsl' ? 'linux' : 'win32')) throw new Error('The execution host principal or platform changed')
    return {bridge, information}
  } catch (error) {await bridge.close(); throw error}
}

export class HostExecutableSource implements ExecutableSource {
  readonly location: DiscoveryLocation
  readonly endpoint: HostEndpoint
  readonly #bridge: HostBridge
  private constructor(endpoint: HostEndpoint, bridge: HostBridge, information: HostInformation, workspace: string) {
    this.endpoint = Object.freeze({...endpoint, principal: information.principal})
    this.#bridge = bridge
    this.location = Object.freeze({id: endpoint.kind === 'wsl' ? 'wsl:' + endpoint.distribution + ':' + information.principal : 'windows:' + information.principal,
      label: endpoint.kind === 'wsl' ? endpoint.distribution : 'Windows', platform: information.platform, home: information.home, workspace})
  }
  static async open(endpoint: HostEndpoint, workspace: string, signal: AbortSignal): Promise<HostExecutableSource> {
    const {bridge, information} = await openHost(endpoint, signal)
    try {
      const nativeWorkspace = await hostPath(endpoint, workspace, signal)
      const physical = await bridge.request<string>({action: 'realpath', path: nativeWorkspace}, signal)
      return new HostExecutableSource(endpoint, bridge, information, physical)
    } catch (error) {await bridge.close(); throw error}
  }
  scan(profiles: readonly RuntimeProfile[], signal: AbortSignal): Promise<ExecutableInventory> {
    return this.#bridge.request({action: 'scan', workspace: this.location.workspace, profiles} as Value, signal)
  }
  review(candidate: RuntimeCandidate, profiles: readonly RuntimeProfile[], signal: AbortSignal): Promise<ExecutableReview> {
    return this.#bridge.request({action: 'review', workspace: this.location.workspace, candidate, profiles} as Value, signal)
  }
  close(): Promise<void> {return this.#bridge.close()}
}

export async function executableSources(workspace: string, environment: Readonly<Record<string, string>>, signal: AbortSignal,
  inspect: (source: ExecutableSource, order: number) => Promise<void>, log = Logger.silent()): Promise<readonly string[]> {
  // Each host can be observed as soon as it is ready. Acquiring a cold foreign
  // runtime must never hold the local inventory behind its network or startup.
  const endpoints: HostEndpoint[] = [], unavailable: string[] = []
  const results = await Promise.allSettled([inspect(new LocalExecutableSource(workspace, environment), 0), (async () => {
    if (process.platform === 'win32') {
      try {endpoints.push(...(await wslDistributions(signal)).map(distribution => ({kind: 'wsl' as const, distribution, principal: ''})))}
      catch (error) {log.emit('warn', 'discovery.source-failed', {phase: 'enumerate', ...logError(error)}); unavailable.push('WSL could not be inspected')}
    } else if (process.platform === 'linux' && existsSync('/proc/sys/fs/binfmt_misc/WSLInterop')) {
      endpoints.push({kind: 'windows', principal: ''})
    }
    await Promise.all(endpoints.map(async (endpoint, index) => {
      try {await inspect(await HostExecutableSource.open(endpoint, workspace, signal), index + 1)}
      catch (error) {
        log.emit('warn', 'discovery.source-failed', {phase: 'prepare', targetId: new Content(endpoint, hostFrames.request).ref, ...logError(error)})
        unavailable.push(endpoint.kind === 'wsl' ? endpoint.distribution : 'Windows')
      }
    }))
  })()])
  for (const result of results) if (result.status === 'rejected') throw result.reason
  signal.throwIfAborted()
  return unavailable
}
