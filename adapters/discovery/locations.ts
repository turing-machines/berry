import {readdir, realpath} from 'node:fs/promises'
import {homedir} from 'node:os'
import {delimiter, join, resolve} from 'node:path'
import {immutable} from '../../machine/memory/value.ts'
import {discoverRuntimes, inspectRuntime, type RuntimeCandidate, type RuntimeProfile} from './executables.ts'

export type ExecutableReview = Awaited<ReturnType<typeof inspectRuntime>>
export type ExecutableInventory = Awaited<ReturnType<typeof discoverRuntimes>>
export type DiscoveryLocation = Readonly<{id: string; label: string; platform: string; home: string; workspace: string}>
export type HostEndpoint = Readonly<{kind: 'wsl'; distribution: string; principal: string} | {kind: 'windows'; principal: string}>

// A source owns observation in one execution scope. It has no installation,
// grant or native-session state. Other observers can use the same locations;
// a program profile never needs to know how a host is reached.
export interface ExecutableSource {
  readonly location: DiscoveryLocation
  readonly endpoint: Readonly<{kind: 'local'}> | HostEndpoint
  scan(profiles: readonly RuntimeProfile[], signal: AbortSignal): Promise<ExecutableInventory>
  review(candidate: RuntimeCandidate, profiles: readonly RuntimeProfile[], signal: AbortSignal): Promise<ExecutableReview>
  close(): Promise<void>
}

export class LocalExecutableSource implements ExecutableSource {
  readonly location: DiscoveryLocation
  readonly endpoint = Object.freeze({kind: 'local'} as const)
  readonly #environment: Readonly<Record<string, string>>
  constructor(workspace: string, environment: Readonly<Record<string, string>>, home = homedir()) {
    this.#environment = immutable(Object.fromEntries(Object.entries(environment).filter(([key, value]) => typeof value === 'string'
      && ['PATH', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMFILES'].includes(key.toUpperCase()))))
    this.location = immutable({id: 'local', label: process.platform === 'win32' ? 'Windows' : process.platform === 'darwin' ? 'macOS' : 'Linux',
      platform: process.platform, home, workspace: resolve(workspace)})
  }
  async #scope(signal: AbortSignal) {
    const {platform, home, workspace} = this.location
    const environment = (name: string) => Object.entries(this.#environment).find(([key]) => platform === 'win32'
      ? key.toUpperCase() === name.toUpperCase() : key === name)?.[1]
    const fixed = platform === 'win32' ? [join(home, '.local', 'bin'), join(home, 'scoop', 'shims'),
      join(environment('APPDATA') ?? join(home, 'AppData', 'Roaming'), 'npm'),
      join(environment('LOCALAPPDATA') ?? join(home, 'AppData', 'Local'), 'Microsoft', 'WinGet', 'Links'),
      join(environment('ProgramFiles') ?? 'C:\\Program Files', 'nodejs')]
      : [join(home, '.local', 'bin'), join(home, '.opencode', 'bin'), join(home, '.bun', 'bin'), join(home, '.volta', 'bin'),
        join(home, '.npm-global', 'bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin']
    const paths = [...fixed, ...(environment('PATH') ?? '').split(delimiter)]
    // Version-manager layouts are bounded metadata reads. Never source shell
    // startup files or run a shim to discover which version it might select.
    const layouts = platform === 'win32' ? [] : [
      {root: join(home, '.nvm', 'versions', 'node'), suffix: ['bin']},
      {root: join(home, '.local', 'share', 'fnm', 'node-versions'), suffix: ['installation', 'bin']},
      {root: join(home, '.local', 'share', 'mise', 'installs', 'node'), suffix: ['bin']},
    ]
    let incomplete = false
    for (const layout of layouts) {
      signal.throwIfAborted()
      try {
        const entries = (await readdir(layout.root, {withFileTypes: true})).filter(entry => entry.isDirectory() && /^[a-zA-Z0-9._-]+$/.test(entry.name))
          .sort((a, b) => b.name.localeCompare(a.name, 'en', {numeric: true}))
        incomplete ||= entries.length > 12
        paths.push(...entries.slice(0, 12).map(entry => join(layout.root, entry.name, ...layout.suffix)))
      } catch (error) {if ((error as NodeJS.ErrnoException).code !== 'ENOENT') incomplete = true}
    }
    // Keep the existing workspace and its physical aliases out of discovery.
    await realpath(workspace)
    return {scope: {platform, paths, workspace}, incomplete}
  }
  async scan(profiles: readonly RuntimeProfile[], signal: AbortSignal): Promise<ExecutableInventory> {
    const {scope, incomplete} = await this.#scope(signal)
    const result = await discoverRuntimes(profiles, scope, signal)
    return immutable({...result, incomplete: incomplete || result.incomplete})
  }
  async review(candidate: RuntimeCandidate, profiles: readonly RuntimeProfile[], signal: AbortSignal): Promise<ExecutableReview> {
    return inspectRuntime(candidate, (await this.#scope(signal)).scope, profiles, signal)
  }
  async close(): Promise<void> {}
}
