import type {Location, Locations, Platform} from './search-paths.ts'

// How a program reaches an account, by the distribution kinds the ACP
// registry names (binary, npx, uvx). Each kind knows the Windows entrypoint
// file its installers write and any directories of its own; the generic
// search paths already cover package and version manager directories.
export abstract class Distribution {
  readonly locations: Locations
  readonly packages: readonly string[] = []
  constructor(locations: Locations = {}) {this.locations = locations}
  abstract windowsCommands(command: string): readonly string[]
}

// A native executable from a release archive, a vendor install script or a
// system package manager (Homebrew, Scoop, WinGet, Chocolatey).
export class Binary extends Distribution {
  windowsCommands(command: string): readonly string[] {return [command + '.exe']}
}

// A package from the npm registry installed globally by npm, pnpm, Yarn or a
// Node version manager. Windows gets a cmd-shim of its Node bin. A package
// whose bin is a native `.exe` is started from the package itself, in npm's
// default Windows prefix, because its shim cannot run without a shell.
export class NpmPackage extends Distribution {
  override readonly packages: readonly string[]
  readonly #native: boolean
  constructor(name: string, native?: readonly string[]) {
    super(native ? {win32: [{folder: 'appdata', path: ['npm', 'node_modules', ...name.split('/'), ...native]}]} : {})
    this.packages = [name]; this.#native = !!native
  }
  windowsCommands(command: string): readonly string[] {return [command + (this.#native ? '.exe' : '.cmd')]}
}

// A package from PyPI installed as a tool by uv or pipx. Windows gets an
// executable console-script launcher.
export class PythonPackage extends Distribution {
  windowsCommands(command: string): readonly string[] {return [command + '.exe']}
}

// A launcher script a vendor installer writes on Unix-like systems. Its
// Windows counterpart starts through a shell, so none is offered there.
export class UnixLauncher extends Distribution {
  windowsCommands(): readonly string[] {return []}
}

export function mergeLocations(distributions: readonly Distribution[]): Locations {
  const merged: Partial<Record<Platform, readonly Location[]>> = {}
  for (const {locations} of distributions) for (const [platform, list] of Object.entries(locations) as [Platform, readonly Location[]][])
    merged[platform] = [...merged[platform] ?? [], ...list]
  return merged
}
