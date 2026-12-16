import {directoryName} from '../../utils/directory-name.ts'
import {hasKeys, isObject} from '../../utils/object.ts'
import {compare} from '../../utils/string.ts'
import {digest, type Platform} from './package.ts'

const targets = ['win32-x64', 'win32-arm64', 'darwin-x64', 'darwin-arm64', 'linux-x64', 'linux-arm64'] as const
export type Target = typeof targets[number]
export function packageTarget(platform: string, arch: string): Target {
  return readTarget(`${platform}-${arch}`)
}
export function readTarget(value: unknown): Target {
  if (typeof value !== 'string' || !(targets as readonly string[]).includes(value)) throw new Error('Invalid package target')
  return value as Target
}
export const targetPlatform = (target: Target): Platform => target.split('-')[0] as Platform
export const blobFile = (name: string) => `blobs/${name.slice(0, 2)}/${name}`
export const setupLimit = 16 * 1024 ** 2
export const identityPattern = /^sha256:[a-f0-9]{64}$/
export const packageIdPattern = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/

// These are signed release facts. Search is a projection of this description;
// neither the service nor a client maintains a second editable package catalog.
export type CatalogEntry = Readonly<{kind: string; name: string; description: string; publisher: string;
  keywords?: readonly string[]; system?: true}>
export type ReleasePackage = Readonly<{identity: string; command?: string; compatibility?: string}>
export type Release = Readonly<{id: string; version: string; build: number; revision: string;
  packages: Readonly<Partial<Record<Target, ReleasePackage>>>; setup?: string; catalog?: CatalogEntry}>
export type Candidate = Omit<Release, 'packages'> & ReleasePackage
export function releasePath(release: Pick<Release, 'id' | 'build' | 'packages'>): string {
  const targets = Object.keys(release.packages)
  if (targets.length !== 1) throw new Error('A signed release names exactly one qualified package target')
  return `releases/${release.id}/${release.build}/${targets[0]}.json`
}
export const selectionPath = (id: string, target: Target, compatibility?: string) =>
  `packages/${id}/${target}/${compatibility === undefined ? 'latest' : digest(Buffer.from(compatibility))}.json`

function catalogEntry(value: unknown): CatalogEntry {
  if (!isObject(value) || !hasKeys(value, ['kind', 'name', 'description', 'publisher'], ['keywords', 'system'])
    || typeof value.kind !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(value.kind)
    || typeof value.name !== 'string' || !value.name.trim() || value.name.length > 256
    || typeof value.description !== 'string' || !value.description.trim() || value.description.length > 8192
    || typeof value.publisher !== 'string' || !value.publisher.trim() || value.publisher.length > 256
    || value.system !== undefined && value.system !== true
    || value.keywords !== undefined && (!Array.isArray(value.keywords) || value.keywords.length > 32
      || value.keywords.some(word => typeof word !== 'string' || !word.trim() || word.length > 64))) throw new Error('Invalid release catalog description')
  return {kind: value.kind, name: value.name, description: value.description, publisher: value.publisher,
    ...(value.system ? {system: true} : {}), ...(value.keywords ? {keywords: [...value.keywords] as string[]} : {})}
}

// Software labels, ordered builds, content identities and compatibility are
// distinct. All publication and installation boundaries use this contract.
export function parseRelease(item: unknown): Release {
  if (!isObject(item) || !hasKeys(item, ['build', 'id', 'packages', 'revision', 'version'], ['setup', 'catalog'])
    || typeof item.id !== 'string' || item.id.length > 128 || !packageIdPattern.test(item.id)
    || typeof item.version !== 'string' || !/^[0-9][0-9A-Za-z.+-]{0,127}$/.test(item.version)
    || typeof item.build !== 'number' || !Number.isSafeInteger(item.build) || item.build < 1
    || typeof item.revision !== 'string' || !/^[a-f0-9]{40}$/.test(item.revision) || !isObject(item.packages)) throw new Error('Invalid release')
  const packages: Partial<Record<Target, ReleasePackage>> = {}
  for (const [target, artifact] of Object.entries(item.packages).sort(([a], [b]) => compare(a, b))) {
    if (!isObject(artifact) || !hasKeys(artifact, ['identity'], ['command', 'compatibility'])
      || typeof artifact.identity !== 'string' || !identityPattern.test(artifact.identity)) throw new Error('Invalid release package identity or target')
    if (artifact.command !== undefined) {
      if (typeof artifact.command !== 'string' || !artifact.command) throw new Error('Invalid package command')
      for (const part of artifact.command.split('/')) directoryName(part)
    }
    if (artifact.compatibility !== undefined && (typeof artifact.compatibility !== 'string' || !/^[a-zA-Z0-9:._@-]{1,256}$/.test(artifact.compatibility)))
      throw new Error('Invalid package compatibility requirement')
    packages[readTarget(target)] = {identity: artifact.identity, ...(artifact.command === undefined ? {} : {command: artifact.command}),
      ...(artifact.compatibility === undefined ? {} : {compatibility: artifact.compatibility})}
  }
  if (!Object.keys(packages).length) throw new Error('A release ships at least one package')
  if (item.setup !== undefined && (typeof item.setup !== 'string' || !identityPattern.test(item.setup))) throw new Error('Invalid setup module identity')
  return {id: item.id, version: item.version, build: item.build, revision: item.revision, packages,
    ...(item.setup === undefined ? {} : {setup: item.setup}), ...(item.catalog === undefined ? {} : {catalog: catalogEntry(item.catalog)})}
}

