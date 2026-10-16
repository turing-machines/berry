import {folders, type Account, type Folder} from './account.ts'

export const platforms = ['linux', 'darwin', 'win32'] as const
export type Platform = typeof platforms[number]
// One directory a convention names: the value of a variable, or a well-known
// folder, plus fixed segments. With `versions`, each child of that directory
// (newest first) followed by these segments, as version managers lay out.
export type Location = Readonly<{variable?: string; folder?: Folder; path?: readonly string[]; versions?: readonly string[]}>
export type Locations = Readonly<Partial<Record<Platform, readonly Location[]>>>

// One origin of directories on an account's executable search path: the
// search path variable itself or a package, version or vendor installer that
// places entrypoints in known directories. Each reads only the facts its own
// documentation defines and never runs the installer, a shim or a shell.
export abstract class SearchPath {
  abstract readonly name: string
  abstract readonly variables: readonly string[]
  abstract directories(account: Account, signal: AbortSignal): Promise<readonly string[]>
}

const segment = /^[^\0/\\:]{1,255}$/
export function validLocations(value: unknown): value is Locations {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  return Object.entries(value).every(([platform, list]) => (platforms as readonly string[]).includes(platform) && Array.isArray(list) && list.length <= 16
    && list.every((item: Location) => item && typeof item === 'object'
      && Object.keys(item).every(key => ['variable', 'folder', 'path', 'versions'].includes(key))
      && (item.variable === undefined) !== (item.folder === undefined)
      && (item.variable === undefined || /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(item.variable))
      && (item.folder === undefined || folders.includes(item.folder))
      && [item.path ?? [], item.versions ?? []].every(parts => Array.isArray(parts) && parts.length <= 8
        && parts.every(part => typeof part === 'string' && segment.test(part) && part !== '.' && part !== '..'))))
}

// Directories a convention defines by data alone.
export class Convention extends SearchPath {
  readonly name: string
  readonly locations: Locations
  readonly variables: readonly string[]
  constructor(name: string, locations: Locations) {
    super()
    if (!validLocations(locations)) throw new Error('Invalid search path convention ' + name)
    this.name = name; this.locations = locations
    this.variables = [...new Set(Object.values(locations).flatMap(list => list.flatMap(item => item.variable ? [item.variable] : [])))]
  }
  async directories(account: Account, signal: AbortSignal): Promise<readonly string[]> {
    const result: string[] = []
    for (const item of this.locations[account.platform as Platform] ?? []) {
      const base = item.variable ? account.directory(item.variable) : account.folder(item.folder!)
      if (base === undefined) continue
      const directory = account.path.join(base, ...item.path ?? [])
      if (!item.versions) {result.push(directory); continue}
      for (const version of await account.entries(directory, signal, 'directory')) result.push(account.path.join(directory, version, ...item.versions))
    }
    return result
  }
}

// The search path the account's environment carries.
export class PathVariable extends SearchPath {
  readonly name = 'PATH'
  readonly variables = ['PATH']
  async directories(account: Account): Promise<readonly string[]> {
    return (account.variable('PATH') ?? '').split(account.platform === 'win32' ? ';' : ':')
      .map(item => account.platform === 'win32' ? item.replace(/^"(.*)"$/, '$1') : item).filter(item => account.absolute(item))
  }
}

// macOS login shells build PATH with path_helper(8) from /etc/paths and then
// each /etc/paths.d file, one directory per line. A Finder-launched app
// inherits launchd's minimal PATH instead, so read the same files directly.
export class PathHelper extends SearchPath {
  readonly name = 'path_helper'
  readonly variables = []
  async directories(account: Account, signal: AbortSignal): Promise<readonly string[]> {
    if (account.platform !== 'darwin') return []
    const files = ['/etc/paths', ...[...await account.entries('/etc/paths.d', signal, 'file', 64)].reverse().map(name => '/etc/paths.d/' + name)]
    const result: string[] = []
    for (const file of files) for (const line of (await account.text(file, signal) ?? '').split('\n'))
      if (account.absolute(line.trim())) result.push(line.trim())
    return result
  }
}

// npm installs global entrypoints in `<prefix>/bin` (Windows: `<prefix>`).
// The prefix comes from `npm_config_prefix` or the user npmrc `prefix` key.
export class NpmPrefix extends SearchPath {
  readonly name = 'npm'
  readonly variables = ['npm_config_prefix', 'NPM_CONFIG_PREFIX', 'npm_config_userconfig', 'NPM_CONFIG_USERCONFIG']
  async directories(account: Account, signal: AbortSignal): Promise<readonly string[]> {
    const {path, home} = account, windows = account.platform === 'win32'
    const expand = (value: string) => value.replace(/^~(?=[\\/]|$)/, home)
      .replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, name: string) => name === 'HOME' ? home : account.variable(name) ?? '\0')
    const configuration = account.directory('npm_config_userconfig') ?? account.directory('NPM_CONFIG_USERCONFIG') ?? path.join(home, '.npmrc')
    const configured = /^[ \t]*prefix[ \t]*=[ \t]*(.+?)[ \t]*$/m.exec(await account.text(configuration, signal) ?? '')?.[1]?.replace(/^(["'])(.*)\1$/, '$2')
    const prefixes = [account.variable('npm_config_prefix') ?? account.variable('NPM_CONFIG_PREFIX'), configured]
      .flatMap(value => value === undefined ? [] : [expand(value)]).filter(value => account.absolute(value) && !value.includes('\0'))
    if (windows) prefixes.push(path.join(account.folder('appdata')!, 'npm'))
    return prefixes.map(prefix => windows ? path.normalize(prefix) : path.join(prefix, 'bin'))
  }
}

// Go installs into GOBIN, else the first GOPATH entry's bin, else ~/go/bin.
export class GoPath extends SearchPath {
  readonly name = 'go'
  readonly variables = ['GOBIN', 'GOPATH']
  async directories(account: Account): Promise<readonly string[]> {
    const paths = (account.variable('GOPATH') ?? '').split(account.platform === 'win32' ? ';' : ':').filter(item => account.absolute(item))
    return [account.directory('GOBIN'), ...paths.map(item => account.path.join(item, 'bin')), account.path.join(account.home, 'go', 'bin')]
      .filter((item): item is string => item !== undefined)
  }
}

// NixOS and home-manager install a user's packages into a profile named
// after the account (nixpkgs users-groups.nix).
export class NixUserProfile extends SearchPath {
  readonly name = 'nix-user'
  readonly variables = ['USER']
  async directories(account: Account): Promise<readonly string[]> {
    const user = account.variable('USER') ?? account.path.basename(account.home)
    return account.platform === 'win32' || !/^[a-zA-Z0-9._-]{1,64}$/.test(user) ? [] : ['/etc/profiles/per-user/' + user + '/bin']
  }
}

const home = (...path: string[]): Location => ({folder: 'home', path})
const root = (...path: string[]): Location => ({folder: 'root', path})
const all = (...locations: Location[]): Locations => ({linux: locations, darwin: locations, win32: locations})
const unix = (...locations: Location[]): Locations => ({linux: locations, darwin: locations})
// pnpm 11 and later keep global bins in `<home>/bin`; earlier versions in `<home>`.
const pnpm = (base: Location): readonly Location[] => [{...base, path: [...base.path ?? [], 'bin']}, base]
const versions = (base: Location, ...suffix: string[]): Location => ({...base, versions: suffix})

// The conventions observed in every execution scope, in the order a person's
// own terminal would usually prefer them. Directories that do not exist cost
// one failed lookup; vendor installers add theirs through program profiles.
// Each follows the owner's documentation or source (verified 2026-10-16).
export const searchPaths: readonly SearchPath[] = Object.freeze([
  new PathVariable(),
  new PathHelper(),
  // uv and pipx tools, vendor install scripts and systemd's file hierarchy.
  new Convention('user', {...unix({folder: 'xdg-bin'}, home('bin')), win32: [home('.local', 'bin')]}),
  new Convention('uv', all({variable: 'UV_TOOL_BIN_DIR'}, {variable: 'XDG_BIN_HOME'})),
  new Convention('pipx', all({variable: 'PIPX_BIN_DIR'}, {variable: 'PIPX_GLOBAL_BIN_DIR'})),
  new NpmPrefix(),
  new Convention('npm-global', unix(home('.npm-global', 'bin'))),
  new Convention('pnpm', {
    linux: [{variable: 'PNPM_CONFIG_GLOBAL_BIN_DIR'}, ...pnpm({variable: 'PNPM_HOME'}), ...pnpm({variable: 'XDG_DATA_HOME', path: ['pnpm']}),
      ...pnpm(home('.local', 'share', 'pnpm')), ...pnpm(home('.pnpm'))],
    darwin: [{variable: 'PNPM_CONFIG_GLOBAL_BIN_DIR'}, ...pnpm({variable: 'PNPM_HOME'}), ...pnpm({variable: 'XDG_DATA_HOME', path: ['pnpm']}),
      ...pnpm(home('Library', 'pnpm')), ...pnpm(home('.pnpm'))],
    win32: [{variable: 'PNPM_CONFIG_GLOBAL_BIN_DIR'}, ...pnpm({variable: 'PNPM_HOME'}), ...pnpm({variable: 'XDG_DATA_HOME', path: ['pnpm']}),
      ...pnpm({folder: 'localappdata', path: ['pnpm']}), ...pnpm(home('.pnpm'))],
  }),
  new Convention('yarn', {...unix(home('.yarn', 'bin'), {folder: 'xdg-config', path: ['yarn', 'global', 'node_modules', '.bin']}),
    win32: [{folder: 'localappdata', path: ['Yarn', 'bin']}, home('.yarn', 'bin')]}),
  new Convention('bun', all({variable: 'BUN_INSTALL_BIN'}, {variable: 'BUN_INSTALL', path: ['bin']}, {variable: 'XDG_CACHE_HOME', path: ['.bun', 'bin']}, home('.bun', 'bin'))),
  new Convention('deno', all({variable: 'DENO_INSTALL_ROOT', path: ['bin']}, {variable: 'DENO_INSTALL_ROOT'}, home('.deno', 'bin'))),
  new Convention('volta', {...unix({variable: 'VOLTA_HOME', path: ['bin']}, home('.volta', 'bin')),
    win32: [{variable: 'VOLTA_HOME', path: ['bin']}, {folder: 'localappdata', path: ['Volta', 'bin']}]}),
  // Node version managers: each installed version's prefix holds its global bins.
  new Convention('nvm', {
    ...unix(versions({variable: 'NVM_DIR', path: ['versions', 'node']}, 'bin'), versions(home('.nvm', 'versions', 'node'), 'bin'),
      versions({folder: 'xdg-config', path: ['nvm', 'versions', 'node']}, 'bin')),
    // nvm-windows 1.x links the active version; 2.x keeps versions per user.
    win32: [{variable: 'NVM_SYMLINK'}, versions({variable: 'NVM_HOME'}), versions({folder: 'localappdata', path: ['nvm']}), versions({folder: 'appdata', path: ['nvm']}),
      root('nvm4w', 'nodejs'), versions({folder: 'localappdata', path: ['Author Software', 'nvm', 'installs']}), {folder: 'programfiles', path: ['nodejs']}],
  }),
  new Convention('fnm', {
    ...unix(versions({variable: 'FNM_DIR', path: ['node-versions']}, 'installation', 'bin'), versions({folder: 'xdg-data', path: ['fnm', 'node-versions']}, 'installation', 'bin'),
      versions(home('.fnm', 'node-versions'), 'installation', 'bin')),
    darwin: [versions({variable: 'FNM_DIR', path: ['node-versions']}, 'installation', 'bin'), versions({folder: 'xdg-data', path: ['fnm', 'node-versions']}, 'installation', 'bin'),
      versions(home('.fnm', 'node-versions'), 'installation', 'bin'), versions({folder: 'application-support', path: ['fnm', 'node-versions']}, 'installation', 'bin')],
    win32: [versions({variable: 'FNM_DIR', path: ['node-versions']}, 'installation'), versions({folder: 'appdata', path: ['fnm', 'node-versions']}, 'installation')],
  }),
  new Convention('mise', unix(versions({variable: 'MISE_DATA_DIR', path: ['installs', 'node']}, 'bin'), versions({folder: 'xdg-data', path: ['mise', 'installs', 'node']}, 'bin'))),
  new Convention('asdf', unix(versions({variable: 'ASDF_DATA_DIR', path: ['installs', 'nodejs']}, 'bin'), versions(home('.asdf', 'installs', 'nodejs'), 'bin'))),
  new Convention('nodenv', unix(versions({variable: 'NODENV_ROOT', path: ['versions']}, 'bin'), versions(home('.nodenv', 'versions'), 'bin'))),
  new Convention('n', unix({variable: 'N_PREFIX', path: ['bin']})),
  new Convention('homebrew', {linux: [{variable: 'HOMEBREW_PREFIX', path: ['bin']}, root('home', 'linuxbrew', '.linuxbrew', 'bin'), home('.linuxbrew', 'bin')],
    darwin: [{variable: 'HOMEBREW_PREFIX', path: ['bin']}, root('opt', 'homebrew', 'bin'), root('usr', 'local', 'bin')]}),
  new Convention('macports', {darwin: [root('opt', 'local', 'bin')]}),
  new Convention('nix', unix(home('.nix-profile', 'bin'), {folder: 'xdg-state', path: ['nix', 'profile', 'bin']},
    root('nix', 'var', 'nix', 'profiles', 'default', 'bin'), root('run', 'current-system', 'sw', 'bin'))),
  new NixUserProfile(),
  new Convention('snap', {linux: [root('snap', 'bin')]}),
  new Convention('python-user', {darwin: [versions(home('Library', 'Python'), 'bin')], win32: [versions({folder: 'appdata', path: ['Python']}, 'Scripts')]}),
  new Convention('cargo', all({variable: 'CARGO_INSTALL_ROOT', path: ['bin']}, {variable: 'CARGO_HOME', path: ['bin']}, home('.cargo', 'bin'))),
  new GoPath(),
  new Convention('scoop', {win32: [{variable: 'SCOOP', path: ['shims']}, home('scoop', 'shims'),
    {variable: 'SCOOP_GLOBAL', path: ['shims']}, {folder: 'programdata', path: ['scoop', 'shims']}]}),
  new Convention('winget', {win32: [{folder: 'localappdata', path: ['Microsoft', 'WinGet', 'Links']}, {folder: 'programfiles', path: ['WinGet', 'Links']}]}),
  new Convention('chocolatey', {win32: [{variable: 'ChocolateyInstall', path: ['bin']}, {folder: 'programdata', path: ['chocolatey', 'bin']}]}),
  new Convention('system', unix(root('usr', 'local', 'bin'), root('usr', 'bin'), root('bin'))),
])
