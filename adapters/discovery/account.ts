import {execFile} from 'node:child_process'
import {open, readdir} from 'node:fs/promises'
import {posix, win32, type PlatformPath} from 'node:path'
import {promisify} from 'node:util'

// Well-known folders, each named as its own operating system names it.
export const folders = ['home', 'root', 'xdg-data', 'xdg-config', 'xdg-state', 'xdg-cache', 'xdg-bin', 'application-support',
  'appdata', 'localappdata', 'programfiles', 'programdata'] as const
export type Folder = typeof folders[number]
const unix = (platform: string) => platform === 'linux' || platform === 'darwin'

// The OS account whose installations one execution scope observes. Search
// paths derive directories from these facts alone: environment variables,
// small configuration files and directory listings. Nothing here runs a
// program, a shell or its startup files; Windows' registered environment is
// read by a fixed system command before the account exists.
export class Account {
  readonly platform: string
  readonly home: string
  readonly path: PlatformPath
  readonly #environment: ReadonlyMap<string, string>
  readonly #key: (name: string) => string
  #incomplete = false
  constructor(platform: string, home: string, environment: Readonly<Record<string, string>>) {
    this.platform = platform
    this.path = platform === 'win32' ? win32 : posix
    this.home = home
    // Windows variable names are case-insensitive; the first spelling wins.
    const key = (name: string) => platform === 'win32' ? name.toUpperCase() : name
    const entries = new Map<string, string>()
    for (const [name, value] of Object.entries(environment)) if (typeof value === 'string' && value && !entries.has(key(name))) entries.set(key(name), value)
    this.#environment = entries
    this.#key = key
  }
  // An unreadable configuration file or a truncated listing leaves absence unknown.
  get incomplete(): boolean {return this.#incomplete}
  variable(name: string): string | undefined {return this.#environment.get(this.#key(name))}
  absolute(value: string): boolean {
    return this.platform === 'win32' ? /^[a-z]:[\\/]/i.test(value) : posix.isAbsolute(value)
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
  async text(file: string, signal: AbortSignal, limit = 65536): Promise<string | undefined> {
    signal.throwIfAborted()
    let handle
    try {handle = await open(file, 'r')}
    catch (error) {if (!absent(error)) this.#incomplete = true; return undefined}
    try {
      const buffer = Buffer.alloc(limit + 1), {bytesRead} = await handle.read(buffer, 0, buffer.length, 0)
      if (bytesRead > limit) {this.#incomplete = true; return undefined}
      return buffer.subarray(0, bytesRead).toString('utf8')
    } catch (error) {if (!absent(error)) this.#incomplete = true; return undefined}
    finally {await handle.close()}
  }
  // Entry names in one directory, newest version first. More than `limit`
  // entries makes the observation incomplete rather than silently partial.
  async entries(directory: string, signal: AbortSignal, kind: 'directory' | 'file', limit = 12): Promise<readonly string[]> {
    signal.throwIfAborted()
    let listed
    try {listed = await readdir(directory, {withFileTypes: true})}
    catch (error) {if (!absent(error)) this.#incomplete = true; return []}
    const names = listed.filter(entry => (kind === 'directory' ? entry.isDirectory() : entry.isFile()) || entry.isSymbolicLink())
      .map(entry => entry.name).filter(name => /^[a-zA-Z0-9._+@-]{1,128}$/.test(name) && name !== '.' && name !== '..')
      .sort((a, b) => b.localeCompare(a, 'en', {numeric: true}))
    if (names.length > limit) this.#incomplete = true
    return names.slice(0, limit)
  }
}

function absent(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

// Windows composes a session's environment from the machine and user keys
// of the registry; a running process keeps the copy it started with. Read the
// current one through the fixed system PowerShell without profiles, so an
// installation made after Berry started is still observed.
const registered = {at: 0, value: undefined as Promise<Readonly<Record<string, string>>> | undefined}
export function registeredEnvironment(signal: AbortSignal): Promise<Readonly<Record<string, string>>> {
  if (process.platform !== 'win32') return Promise.resolve({})
  if (registered.value && Date.now() - registered.at < 300000) return registered.value
  const root = process.env.SystemRoot ?? 'C:\\Windows'
  const script = "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); $r = @{}; foreach ($t in 'Machine', 'User') {"
    + " $v = [Environment]::GetEnvironmentVariables($t); $o = @{}; foreach ($k in $v.Keys) {$o[[string]$k] = [Environment]::ExpandEnvironmentVariables([string]$v[$k])}; $r[$t] = $o };"
    + ' $r | ConvertTo-Json -Compress -Depth 3'
  const value = promisify(execFile)(win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {timeout: 5000, maxBuffer: 1048576, windowsHide: true, signal})
    .then(({stdout}) => {
      const scopes = JSON.parse(stdout) as {Machine?: Record<string, unknown>; User?: Record<string, unknown>}
      const strings = (value: Record<string, unknown> | undefined) => Object.fromEntries(Object.entries(value ?? {}).filter(([, item]) => typeof item === 'string')) as Record<string, string>
      const machine = strings(scopes.Machine), user = strings(scopes.User)
      const path = (scope: Record<string, string>) => Object.entries(scope).find(([key]) => key.toUpperCase() === 'PATH')?.[1]
      // As Windows logon does: user values replace machine ones, PATH appends.
      const merged: Record<string, string> = {...machine, ...user}
      for (const key of Object.keys(merged)) if (key.toUpperCase() === 'PATH') delete merged[key]
      merged.Path = [path(machine), path(user)].filter(Boolean).join(';')
      return Object.freeze(merged)
    })
  registered.at = Date.now(); registered.value = value
  value.catch(() => {if (registered.value === value) registered.value = undefined})
  return value
}
