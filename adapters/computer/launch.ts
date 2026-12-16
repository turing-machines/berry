import {realpathSync, statSync} from 'node:fs'
import {delimiter, extname, resolve} from 'node:path'
import {capture} from '../../runtime/memory/value.ts'
import type {Clock} from '../../runtime/time/clock.ts'
import type {Launch} from '../process/contract.ts'
import type {Pty} from './pty.ts'
import {environmentKey, mergeEnvironment} from '../discovery/account.ts'
import {Process} from '../process/process.ts'
import {SecretGuard} from '../secrets/environment.ts'
import type {DockerSandboxResource} from '../sandbox/resource.ts'
import {Refusal} from '../refusal.ts'

// Resolve Windows commands before choosing pipes or ConPTY. node-pty searches
// its owner's ambient PATH and requires an extension, unlike Node's spawn.
// Both transports must use this launch's cwd and explicitly supplied PATH.
function executable(command: string, environment: Readonly<Record<string, string>>, cwd?: string): string | undefined {
  const windows = process.platform === 'win32'
  const path = Object.entries(environment).find(([key]) => environmentKey(process.platform, key) === 'PATH')?.[1]
  const explicit = windows ? /[/\\:]/.test(command) : command.includes('/')
  const directories = explicit ? [''] : [...windows && cwd ? [cwd] : [], ...path === undefined ? [] : path.split(delimiter)]
  // Match native Windows process launch: explicit extensions, then .com/.exe;
  // shell scripts and PATHEXT still require the caller to choose a shell.
  const names = windows ? [...extname(command).length > 1 ? [command] : [],
    command.replace(/\.$/, '') + '.com', command.replace(/\.$/, '') + '.exe'] : [command]
  for (const directory of directories) for (const name of names) {
    const file = resolve(cwd ?? process.cwd(), windows ? directory.replace(/^"(.*)"$/, '$1') : directory, name)
    try {if (statSync(file).isFile()) return file} catch {}
  }
  return undefined
}

// The name a launched command uses for this host's Node executable. `node` is
// that name whenever the configured PATH resolves it to this executable.
// A model that had to copy a 150-character path with a content hash into
// every command once dropped ten of its characters.
export function runtimeName(environment: Readonly<Record<string, string>>): string {
  const real = (file: string) => { try { return realpathSync(file) } catch { return undefined } }
  const own = real(process.execPath), selected = executable('node', environment), found = selected && real(selected)
  return found !== undefined && own !== undefined && (process.platform === 'win32' ? found.toLowerCase() === own.toLowerCase() : found === own) ? 'node' : process.execPath
}

export function environmentLaunch(launch: Launch, platform: string): Launch {
  launch = capture(launch, Number.MAX_SAFE_INTEGER) as Launch
  if (launch.onOutputLimit !== undefined && launch.onOutputLimit !== 'terminate' && launch.onOutputLimit !== 'truncate')
    throw new Refusal('Unknown process output limit policy')
  if (launch.onOutputLimit === 'truncate' && launch.terminal) throw new Refusal('Output truncation requires pipes')
  if(launch.orderedOutput && launch.terminal)throw new Refusal('Ordered byte output requires pipes; interactive terminals retain screen observations')
  if (launch.startup !== undefined && (launch.startup !== true || launch.terminal)) throw new Refusal('A process startup line requires stdout pipes')
  if (launch.inheritEnvironment === undefined) return launch
  const names = launch.inheritEnvironment
  if (names.length > 64 || names.some(name => !/^[a-zA-Z_][a-zA-Z0-9_]{0,127}$/.test(name))
    || new Set(names.map(name => environmentKey(platform, name))).size !== names.length)
    throw new Refusal('Process environment selection requires at most 64 distinct variable names')
  return launch
}

export function inheritedEnvironment(platform: string, environment: Readonly<Record<string, string>>, inherit: readonly string[] | undefined) {
  if (inherit === undefined) return environment
  const names = new Set(inherit.map(name => environmentKey(platform, name)))
  return Object.fromEntries(Object.entries(environment).filter(([name]) => names.has(environmentKey(platform, name))))
}

// The caller admits the launch and supplies resolved credentials. Direct and
// journaled processes use the same environment, redaction and OS transport.
export async function launchProcess(launch: Launch, platform: string, base: Readonly<Record<string, string>>, clock: Clock,
  added: Readonly<Record<string, string>>, redactions: readonly string[], check: () => void,
  sandbox?: Pick<DockerSandboxResource, 'prepare'>, emit?: ConstructorParameters<typeof Process>[3]): Promise<Process | Pty> {
  let environment = inheritedEnvironment(platform, sandbox ? {} : base, launch.inheritEnvironment)
  environment = mergeEnvironment(platform, environment, added)
  const guard = new SecretGuard(redactions), filter = () => guard.stream()
  check()
  const prepared = await sandbox?.prepare(launch, environment)
  try {
    check()
    launch = prepared?.launch ?? launch
    environment = prepared?.environment ?? environment
    if (process.platform === 'win32') {
      const command = executable(launch.command, environment, launch.cwd)
      if (!command) throw new Refusal(`Executable not found in the supplied environment: ${launch.command}`)
      launch = {...launch, command}
    }
    if (launch.terminal) {
      // A pipe launch has no native terminal dependency.
      const {Pty} = await import('./pty.ts')
      check()
      return new Pty(launch, environment, clock, filter, prepared?.close)
    }
    return new Process(launch, environment, clock, emit, filter, prepared?.close, base)
  } catch (error) {await prepared?.close(); throw error}
}
