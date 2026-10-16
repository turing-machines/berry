import {realpath} from 'node:fs/promises'
import {homedir} from 'node:os'
import {resolve} from 'node:path'
import {immutable} from '../../machine/memory/value.ts'
import {Account, registeredEnvironment} from './account.ts'
import {Convention, searchPaths} from './search-paths.ts'
import {discoverRuntimes, inspectRuntime, validateProfiles, type RuntimeCandidate, type RuntimeProfile} from './executables.ts'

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
    this.#environment = immutable(Object.fromEntries(Object.entries(environment).filter(([, value]) => typeof value === 'string')))
    this.location = immutable({id: 'local', label: process.platform === 'win32' ? 'Windows' : process.platform === 'darwin' ? 'macOS' : 'Linux',
      platform: process.platform, home, workspace: resolve(workspace)})
  }
  async #scope(profiles: readonly RuntimeProfile[], signal: AbortSignal) {
    const {platform, home, workspace} = this.location
    validateProfiles(profiles, platform)
    // The supplied environment is what this process was started with; on
    // Windows the registered one is current. Search both search paths.
    const supplied = discoveryEnvironment(this.#environment, profiles)
    let unregistered = false
    const registered = platform === 'win32' ? discoveryEnvironment(await registeredEnvironment(signal).catch(() => {unregistered = true; return {}}), profiles) : {}
    const environment: Record<string, string> = {...registered, ...supplied}, paths: string[] = []
    for (const value of [supplied, registered]) for (const [key, item] of Object.entries(value)) if (key.toUpperCase() === 'PATH') paths.push(item)
    for (const key of Object.keys(environment)) if (key.toUpperCase() === 'PATH') delete environment[key]
    const account = new Account(platform, home, {...environment, PATH: paths.join(platform === 'win32' ? ';' : ':')})
    const vendors = profiles.flatMap(profile => profile.locations ? [new Convention(profile.id, profile.locations)] : [])
    const directories: string[] = []
    for (const source of [...searchPaths, ...vendors]) directories.push(...await source.directories(account, signal))
    // Keep the existing workspace and its physical aliases out of discovery.
    await realpath(workspace)
    return {scope: {platform, paths: directories, workspace}, incomplete: unregistered || account.incomplete}
  }
  async scan(profiles: readonly RuntimeProfile[], signal: AbortSignal): Promise<ExecutableInventory> {
    const {scope, incomplete} = await this.#scope(profiles, signal)
    const result = await discoverRuntimes(profiles, scope, signal)
    return immutable({...result, incomplete: incomplete || result.incomplete})
  }
  async review(candidate: RuntimeCandidate, profiles: readonly RuntimeProfile[], signal: AbortSignal): Promise<ExecutableReview> {
    return inspectRuntime(candidate, (await this.#scope(profiles, signal)).scope, profiles, signal)
  }
  async close(): Promise<void> {}
}
