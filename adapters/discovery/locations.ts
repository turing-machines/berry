import {homedir} from 'node:os'
import {resolve} from 'node:path'
import {hasKeys, isObject} from '../../utils/object.ts'
import {Account, environmentKey, registeredEnvironment} from './account.ts'
import {Convention, searchPaths} from './search-paths.ts'
import {discoverRuntimes, inspectRuntime, validateProfiles, type RuntimeCandidate, type RuntimeProfile} from './executables.ts'

export type ExecutableReview = Awaited<ReturnType<typeof inspectRuntime>>
export type ExecutableInventory = Awaited<ReturnType<typeof discoverRuntimes>>
export type DiscoveryLocation = Readonly<{id: string; label: string; platform: string; home: string; workspace: string}>
export type HostEndpoint = Readonly<{kind: 'wsl'; distribution: string; principal: string} | {kind: 'windows'; principal: string}>
export const wslDistributionPattern = /^[a-zA-Z0-9._-]{1,128}$/

// An accepted execution scope names the account discovered on that host.
export function isHostEndpoint(value: unknown): value is HostEndpoint {
  return isObject(value) && typeof value.principal === 'string' && !!value.principal
    && (value.kind === 'windows' ? hasKeys(value, ['kind', 'principal'])
      : value.kind === 'wsl' && hasKeys(value, ['kind', 'principal', 'distribution'])
        && typeof value.distribution === 'string' && wslDistributionPattern.test(value.distribution))
}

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

// Every environment variable a search path convention reads. A host passes
// only these to discovery, never its whole environment.
export const discoveryVariables: readonly string[] = Object.freeze([...new Set(['PATH', 'APPDATA', 'LOCALAPPDATA', 'ProgramFiles', 'ProgramData', 'SystemDrive',
  'XDG_DATA_HOME', 'XDG_CONFIG_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME', 'XDG_BIN_HOME', ...searchPaths.flatMap(path => path.variables)])])
export function discoveryEnvironment(environment: Readonly<Record<string, string | undefined>>, profiles: readonly RuntimeProfile[] = []): Record<string, string> {
  const names = new Set([...discoveryVariables, ...profiles.flatMap(profile => Object.values(profile.locations ?? {}).flat().flatMap(item => item.variable ? [item.variable] : []))]
    .map(name => name.toUpperCase()))
  return Object.fromEntries(Object.entries(environment).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && names.has(entry[0].toUpperCase())))
}

export class LocalExecutableSource implements ExecutableSource {
  readonly location: DiscoveryLocation
  readonly endpoint = Object.freeze({kind: 'local'} as const)
  readonly #environment: Readonly<Record<string, string>>
  constructor(workspace: string, environment: Readonly<Record<string, string>>, home = homedir()) {
    this.#environment = Object.freeze(Object.fromEntries(Object.entries(environment).filter(([, value]) => typeof value === 'string')))
    this.location = Object.freeze({id: 'local', label: process.platform === 'win32' ? 'Windows' : process.platform === 'darwin' ? 'macOS' : 'Linux',
      platform: process.platform, home, workspace: resolve(workspace)})
  }
  async #scope(profiles: readonly RuntimeProfile[], signal: AbortSignal) {
    const {platform, home, workspace} = this.location
    validateProfiles(profiles, platform)
    // An installer can replace PATH while Berry is running. Current Windows
    // registrations precede the inherited snapshot, which may still name an
    // obsolete launcher. Retain process-only paths after the current ones.
    const supplied = discoveryEnvironment(this.#environment, profiles)
    let unregistered = false
    const registered = platform === 'win32' ? discoveryEnvironment(await registeredEnvironment(signal).catch(() => {unregistered = true; return {}}), profiles) : {}
    const paths: string[] = []
    for (const value of [registered, supplied]) for (const [key, item] of Object.entries(value)) if (environmentKey(platform, key) === 'PATH') paths.push(item)
    const account = new Account(platform, home, registered, supplied, {PATH: paths.join(platform === 'win32' ? ';' : ':')})
    const vendors = profiles.flatMap(profile => profile.locations ? [new Convention(profile.id, profile.locations)] : [])
    const directories: string[] = []
    for (const source of [...searchPaths, ...vendors]) directories.push(...await source.directories(account, signal))
    return {scope: {platform, paths: directories, workspace}, incomplete: unregistered || account.incomplete}
  }
  async scan(profiles: readonly RuntimeProfile[], signal: AbortSignal): Promise<ExecutableInventory> {
    const {scope, incomplete} = await this.#scope(profiles, signal)
    const result = await discoverRuntimes(profiles, scope, signal)
    return Object.freeze({...result, incomplete: incomplete || result.incomplete})
  }
  async review(candidate: RuntimeCandidate, profiles: readonly RuntimeProfile[], signal: AbortSignal): Promise<ExecutableReview> {
    return inspectRuntime(candidate, (await this.#scope(profiles, signal)).scope, profiles, signal)
  }
  async close(): Promise<void> {}
}
