import type {Location, Locations, Platform} from './search-paths.ts'

// Discovery describes the entrypoint each installer writes. Native and Python
// launchers both publish executables. An npm shim must retain its package owner.
export type Distribution = Readonly<{suffix?: '.exe' | '.cmd'; locations?: Locations; package?: string}>

export function executable(locations?: Locations): Distribution {
  return locations ? {suffix: '.exe', locations} : {suffix: '.exe'}
}

export function npmPackage(name: string, native?: readonly string[]): Distribution {
  return native ? {package: name, suffix: '.exe', locations: {win32: [{folder: 'appdata', path: ['npm', 'node_modules', ...name.split('/'), ...native]}]}}
    : {package: name, suffix: '.cmd'}
}

export function mergeLocations(distributions: readonly Distribution[]): Locations {
  const merged: Partial<Record<Platform, readonly Location[]>> = {}
  for (const {locations} of distributions) for (const [platform, list] of Object.entries(locations ?? {}) as [Platform, readonly Location[]][])
    merged[platform] = [...merged[platform] ?? [], ...list]
  return merged
}
