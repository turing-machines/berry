import {execFile} from 'node:child_process'
import {constants} from 'node:fs'
import {open, readdir} from 'node:fs/promises'
import {posix, win32} from 'node:path'
import {promisify} from 'node:util'

// Well-known folders, each named as its own operating system names it.
export const folders = ['home', 'root', 'xdg-data', 'xdg-config', 'xdg-state', 'xdg-cache', 'xdg-bin', 'application-support',
  'appdata', 'localappdata', 'programfiles', 'programdata'] as const
export type Folder = typeof folders[number]
const unix = (platform: string) => platform === 'linux' || platform === 'darwin'
export const environmentKey = (platform: string, name: string): string => platform === 'win32' ? name.toUpperCase() : name

// Later sources replace earlier values using the selected OS's name identity.
export function mergeEnvironment(platform: string, ...sources: readonly Readonly<Record<string, unknown>>[]): Record<string, string> {
  return Object.fromEntries(sources.flatMap(source => Object.entries(source)
    .filter((entry): entry is [string, string] => typeof entry[1] === 'string')
    .map(([name, value]) => [environmentKey(platform, name), value])))
}

// The OS account whose installations one execution scope observes. Search
// paths derive directories from these facts alone: environment variables,
// small configuration files and directory listings. Nothing here runs a
// program, a shell or its startup files; Windows' registered environment is
// read by a fixed system command before the account exists.
export class Account {
  readonly platform: string
  readonly home: string
  readonly path: typeof posix
  readonly #environment: Readonly<Record<string, string>>
  #incomplete = false
  constructor(platform: string, home: string, ...environments: readonly Readonly<Record<string, unknown>>[]) {
    this.platform = platform
    this.path = platform === 'win32' ? win32 : posix
    this.home = home
    this.#environment = mergeEnvironment(platform, ...environments)
  }
  // An unreadable configuration file or a truncated listing leaves absence unknown.
  get incomplete(): boolean {return this.#incomplete}
  variable(name: string): string | undefined {
    const key = environmentKey(this.platform, name)
    return Object.hasOwn(this.#environment, key) ? this.#environment[key] || undefined : undefined
  }
  absolute(value: string): boolean {
    return this.platform === 'win32' ? /^(?:[a-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+)/i.test(value) : posix.isAbsolute(value)
  }
  // An absolute directory a variable names, or nothing.
  directory(name: string): string | undefined {
    const value = this.variable(name)
    return value !== undefined && this.absolute(value) && !value.includes('\0') ? this.path.normalize(value) : undefined
  }
  folder(name: Folder): string | undefined {
    const {platform, home, path} = this
    const drive = (this.variable('SystemDrive') ?? 'C:') + '\\'
    switch (name) {
      case 'home': return home
      case 'root': return unix(platform) ? '/' : drive
      case 'xdg-data': return unix(platform) ? this.directory('XDG_DATA_HOME') ?? path.join(home, '.local', 'share') : undefined
      case 'xdg-config': return unix(platform) ? this.directory('XDG_CONFIG_HOME') ?? path.join(home, '.config') : undefined
      case 'xdg-state': return unix(platform) ? this.directory('XDG_STATE_HOME') ?? path.join(home, '.local', 'state') : undefined
      case 'xdg-cache': return unix(platform) ? this.directory('XDG_CACHE_HOME') ?? path.join(home, '.cache') : undefined
      case 'xdg-bin': return unix(platform) ? this.directory('XDG_BIN_HOME') ?? path.join(home, '.local', 'bin') : undefined
      case 'application-support': return platform === 'darwin' ? path.join(home, 'Library', 'Application Support') : undefined
      case 'appdata': return platform === 'win32' ? this.directory('APPDATA') ?? path.join(home, 'AppData', 'Roaming') : undefined
      case 'localappdata': return platform === 'win32' ? this.directory('LOCALAPPDATA') ?? path.join(home, 'AppData', 'Local') : undefined
      case 'programfiles': return platform === 'win32' ? this.directory('ProgramFiles') ?? path.join(drive, 'Program Files') : undefined
      case 'programdata': return platform === 'win32' ? this.directory('ProgramData') ?? path.join(drive, 'ProgramData') : undefined
    }
  }
  // A small configuration file's text. Absence is an answer; anything else
  // that prevents reading it makes the observation incomplete.
  async text(file: string, signal: AbortSignal): Promise<string | undefined> {
    signal.throwIfAborted()
    try {
      const text = await readText(file, 65536, false, signal)
      if (text === undefined) this.#incomplete = true
      return text
    } catch (error) {if (!absent(error)) this.#incomplete = true; return undefined}
  }
  // Entry names in one directory, newest version first. More than `limit`
  // entries makes the observation incomplete rather than silently partial.
  async entries(directory: string, signal: AbortSignal, kind: 'directory' | 'file', limit = 12): Promise<readonly string[]> {
    signal.throwIfAborted()
    let listed
    try {listed = await readdir(directory, {withFileTypes: true})}
    catch (error) {if (!absent(error)) this.#incomplete = true; return []}
    const names = listed.filter(entry => (kind === 'directory' ? entry.isDirectory() : entry.isFile()) || entry.isSymbolicLink())
      .map(entry => entry.name)
      .sort((a, b) => b.localeCompare(a, 'en', {numeric: true}))
    if (names.length > limit) this.#incomplete = true
    return names.slice(0, limit)
  }
}

// Discovery reads regular files only. Nonblocking open prevents a borrowed
// FIFO from occupying a filesystem worker before its kind can be checked.
export async function readText(file: string, limit: number, prefix = false, signal?: AbortSignal): Promise<string | undefined> {
  signal?.throwIfAborted()
  const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK)
  try {
    if (!(await handle.stat()).isFile()) return undefined
    const buffer = Buffer.alloc(limit + (prefix ? 0 : 1))
    let size = 0
    while (size < buffer.length) {
      signal?.throwIfAborted()
      const {bytesRead} = await handle.read(buffer, size, buffer.length - size, size)
      if (!bytesRead) break
      size += bytesRead
    }
    return size > limit ? undefined : buffer.subarray(0, size).toString('utf8')
  } finally {await handle.close()}
}

function absent(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

// Windows composes a session's environment from the runtime and user keys
// of the registry; a running process keeps the copy it started with. Read the
// current one through the fixed system PowerShell without profiles, so an
// installation made after Berry started is still observed.
const registered = {at: 0, value: undefined as Promise<Readonly<Record<string, string>>> | undefined}
export function registeredEnvironment(signal: AbortSignal): Promise<Readonly<Record<string, string>>> {
  if (process.platform !== 'win32') return Promise.resolve({})
  if (registered.value && Date.now() - registered.at < 300000) return registered.value
  const root = process.env.SystemRoot ?? 'C:\\Windows'
  const script = "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); $r = @{}; foreach ($t in 'Runtime', 'User') {"
    + " $v = [Environment]::GetEnvironmentVariables($t); $o = @{}; foreach ($k in $v.Keys) {$o[[string]$k] = [Environment]::ExpandEnvironmentVariables([string]$v[$k])}; $r[$t] = $o };"
    + ' $r | ConvertTo-Json -Compress -Depth 3'
  const value = promisify(execFile)(win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {timeout: 5000, maxBuffer: 1048576, windowsHide: true, signal})
    .then(({stdout}) => {
      const scopes = JSON.parse(stdout) as {Runtime?: Record<string, unknown>; User?: Record<string, unknown>}
      const runtime = mergeEnvironment('win32', scopes.Runtime ?? {}), user = mergeEnvironment('win32', scopes.User ?? {})
      // As Windows logon does: user values replace runtime ones, PATH appends.
      return Object.freeze({...runtime, ...user, PATH: [runtime.PATH, user.PATH].filter(Boolean).join(';')})
    })
  registered.at = Date.now(); registered.value = value
  value.catch(() => {if (registered.value === value) registered.value = undefined})
  return value
}
