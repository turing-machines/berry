import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {existsSync} from 'node:fs'
import {win32} from 'node:path'
import {fileURLToPath} from 'node:url'
import {HostBridge, type HostLaunch} from '../../adapters/discovery/bridge.ts'
import {LocalExecutableSource, type ExecutableSource, type DiscoveryLocation, type ExecutableInventory, type ExecutableReview, type HostEndpoint} from '../../adapters/discovery/locations.ts'
import type {RuntimeCandidate, RuntimeProfile} from '../../adapters/discovery/executables.ts'
import {immutable, type Json} from '../../machine/memory/value.ts'

const execute = promisify(execFile)
export type HostInformation = Readonly<{platform: string; arch: string; home: string; principal: string; node: string}>

function helper(platform: 'linux' | 'win32') {
  const runtime = fileURLToPath(new URL(`./runtime/${platform}-${process.arch}/${platform === 'win32' ? 'node.exe' : 'node'}`, import.meta.url))
  if (!existsSync(runtime)) throw new Error('The shipped ' + platform + ' host runtime is unavailable')
  // A distribution ships the worker as one bundled module (desktop-runtime);
  // a source checkout loads its TypeScript graph.
  const bundled = fileURLToPath(new URL('./host-worker.mjs', import.meta.url))
  return {runtime, worker: existsSync(bundled) ? bundled : fileURLToPath(new URL('./host-worker.ts', import.meta.url))}
}
const hostEnvironment = () => Object.fromEntries(Object.entries(process.env).filter(([name, value]) => value !== undefined
  && ['PATH', 'SYSTEMROOT', 'TEMP', 'TMP', 'TMPDIR', 'LANG', 'LC_ALL', 'LC_CTYPE', 'HOME', 'USERPROFILE', 'USERNAME', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMFILES'].includes(name.toUpperCase()))) as Record<string, string>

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
  if (names.length > 16 || names.some(name => !/^[a-zA-Z0-9._-]{1,128}$/.test(name))) throw new Error('WSL distribution list exceeds its supported bounds')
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

export async function openHost(endpoint: HostEndpoint, signal: AbortSignal): Promise<HostBridge> {
  let launch: HostLaunch
  if (endpoint.kind === 'wsl') {
    const {runtime, worker} = helper('linux')
    // No login shell or startup script runs. Only system env and our pinned
    // helper execute; candidate programs remain inert throughout discovery.
    // Translate both paths inside this one WSL launch, avoiding two additional
    // Windows-to-WSL process launches just to locate the shipped helper.
    launch = {command: wslExecutable(), args: ['--distribution', endpoint.distribution, '--exec', '/bin/sh', '-c',
      'berry_node=$(/usr/bin/wslpath -a -u "$1") && berry_worker=$(/usr/bin/wslpath -a -u "$2") && exec /usr/bin/env -i HOME="$HOME" USER="$USER" PATH=/usr/local/bin:/usr/bin:/bin "$berry_node" "$berry_worker"',
      'berry-host', runtime, worker], environment: hostEnvironment()}
  } else {
    const {runtime, worker} = helper('win32'), source = await hostPath(endpoint, worker, signal)
    launch = {command: runtime, args: [source], environment: hostEnvironment()}
  }
  signal.throwIfAborted()
  const bridge = new HostBridge(launch)
  try {
    const info = await bridge.request<HostInformation>({action: 'info'}, signal)
    if (endpoint.principal && info.principal !== endpoint.principal
      || info.platform !== (endpoint.kind === 'wsl' ? 'linux' : 'win32')) throw new Error('The execution host principal or platform changed')
    return bridge
  } catch (error) {await bridge.close(); throw error}
}

export class HostExecutableSource implements ExecutableSource {
  readonly location: DiscoveryLocation
  readonly endpoint: HostEndpoint
  readonly #bridge: HostBridge
  private constructor(endpoint: HostEndpoint, bridge: HostBridge, information: HostInformation, workspace: string) {
    this.endpoint = immutable({...endpoint, principal: information.principal})
    this.#bridge = bridge
    this.location = immutable({id: endpoint.kind === 'wsl' ? 'wsl:' + endpoint.distribution + ':' + information.principal : 'windows:' + information.principal,
      label: endpoint.kind === 'wsl' ? 'WSL · ' + endpoint.distribution : 'Windows', platform: information.platform, home: information.home, workspace})
  }
  static async open(endpoint: HostEndpoint, workspace: string, signal: AbortSignal): Promise<HostExecutableSource> {
    const bridge = await openHost(endpoint, signal)
    try {
      const info = await bridge.request<HostInformation>({action: 'info'}, signal)
      const nativeWorkspace = await hostPath(endpoint, workspace, signal)
      const physical = await bridge.request<string>({action: 'realpath', path: nativeWorkspace}, signal)
      return new HostExecutableSource(endpoint, bridge, info, physical)
    } catch (error) {await bridge.close(); throw error}
  }
  scan(profiles: readonly RuntimeProfile[], signal: AbortSignal): Promise<ExecutableInventory> {
    return this.#bridge.request({action: 'scan', workspace: this.location.workspace, profiles} as Json, signal)
  }
  review(candidate: RuntimeCandidate, profiles: readonly RuntimeProfile[], signal: AbortSignal): Promise<ExecutableReview> {
    return this.#bridge.request({action: 'review', workspace: this.location.workspace, candidate, profiles} as Json, signal)
  }
  close(): Promise<void> {return this.#bridge.close()}
}

export async function executableSources(workspace: string, environment: Readonly<Record<string, string>>, signal: AbortSignal): Promise<{
  sources: readonly ExecutableSource[]; unavailable: readonly string[]
}> {
  const local = new LocalExecutableSource(workspace, environment)
  const endpoints: HostEndpoint[] = [], unavailable: string[] = []
  if (process.platform === 'win32') {
    try {endpoints.push(...(await wslDistributions(signal)).map(distribution => ({kind: 'wsl' as const, distribution, principal: ''})))}
    catch {unavailable.push('WSL could not be inspected')}
  } else if (process.platform === 'linux' && existsSync('/proc/sys/fs/binfmt_misc/WSLInterop')) {
    endpoints.push({kind: 'windows', principal: ''})
  }
  const results = await Promise.allSettled(endpoints.map(endpoint => HostExecutableSource.open(endpoint, workspace, signal)))
  const sources: ExecutableSource[] = [local]
  results.forEach((result, index) => {
    if (result.status === 'fulfilled') sources.push(result.value)
    else unavailable.push(endpoints[index]!.kind === 'wsl' ? 'WSL · ' + (endpoints[index] as Extract<HostEndpoint, {kind: 'wsl'}>).distribution : 'Windows')
  })
  if (signal.aborted) {await Promise.allSettled(sources.map(source => source.close())); signal.throwIfAborted()}
  return {sources, unavailable}
}
