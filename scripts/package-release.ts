import {dirname, join, relative, resolve} from 'node:path'
import {execFileSync} from 'node:child_process'
import {mkdir, readFile, readdir, writeFile} from 'node:fs/promises'
import type {Feed} from '../adapters/distribution/feed.ts'
import {targetPlatform, type Release, type Target, type CatalogEntry} from '../adapters/distribution/release.ts'
import {publish} from '../adapters/distribution/publish.ts'
import {pull} from '../adapters/distribution/pull.ts'
import {scan} from '../adapters/distribution/package.ts'
import {guardWorkload} from './workload.ts'
import {releaseSource, requireReleaseAncestor, requireReleaseJob} from './release-source.ts'
import {releaseArtifacts, releasePublisher, sha256} from './release-transport.ts'
import {extractArchive, windowsTar} from '../adapters/distribution/download.ts'

function requireExecutablePackage(item: Readonly<{command?: string; compatibility?: string}>) {
  if (!item.command || !item.compatibility) throw new Error('Package has no executable or compatibility contract')
}

export function packageRelease(id: string, version: string, catalog: Omit<CatalogEntry, 'kind'>): Omit<Release, 'packages' | 'setup'> {
  return {id, version, ...releaseSource(), catalog: {
    kind: 'package', name: catalog.name, description: catalog.description, publisher: catalog.publisher}}
}

// Optional program receipts point to the bundle prepared alongside them.
export async function preparedPackage(source: string) {
  const file = resolve(source), value = JSON.parse(await readFile(file, 'utf8'))
  if (!Array.isArray(value.packages) || value.packages.some((item: {root?: unknown}) => item?.root !== 'bundle'))
    throw new Error('A prepared release names its relative bundle beside the receipt')
  const {packages: inputs, ...metadata} = value
  const packages = inputs.map((item: {target: Target; root: string; command?: string; compatibility?: string}) => {
    requireExecutablePackage(item)
    return {...item, root: resolve(dirname(file), item.root)}
  })
  return {metadata, packages}
}

// A repeated CI run reuses the accepted bytes for its source. Native linker
// timestamps must never turn one immutable build into a different package.
export async function reusePackage(feed: Feed, id: string, target: Target,
  source: Readonly<{revision: string; build: number}>, output: string, signal: AbortSignal): Promise<boolean> {
  const release = await feed.latest(id, target, null, signal)
  if (!release || release.build < source.build) return false
  if (release.build !== source.build || release.revision !== source.revision)
    throw new Error('The package release store already advanced beyond this source')
  requireExecutablePackage(release)
  const {manifest} = await feed.manifest(release.identity, targetPlatform(target), signal)
  await mkdir(output, {recursive: false})
  await pull(feed, manifest, targetPlatform(target), null, join(output, 'bundle'), signal)
  const {identity: _, command, compatibility, ...metadata} = release
  await writeFile(join(output, 'release.json'), JSON.stringify({...metadata, packages: [{target, root: 'bundle', command, compatibility}]}) + '\n')
  console.log(JSON.stringify({event: 'package-reused', id, build: release.build, identity: release.identity}))
  return true
}

// Cache provenance is not release order. Identical accepted packages keep their
// release; changed bytes (including a revert) receive this runner's build.
export async function selectPackageSource(feed: Feed, file: string,
  source: Readonly<{revision: string; build: number}>, signal: AbortSignal): Promise<void> {
  const {metadata, packages} = await preparedPackage(file)
  const accepted = await Promise.all(packages.map(async (item: {target: Target; root: string; command?: string; compatibility?: string}) => {
    const release = await feed.latest(metadata.id, item.target, null, signal)
    if (!release) return undefined
    if (release.build > source.build || release.build === source.build && release.revision !== source.revision)
      throw new Error('The package release store already advanced beyond this source')
    const same = release.version === metadata.version && release.command === item.command
      && release.compatibility === item.compatibility && release.identity === (await scan(item.root, targetPlatform(item.target))).identity
    if (!same && release.build === source.build) throw new Error('A published package build cannot change its bytes or contract')
    return same ? release : undefined
  }))
  const first = accepted[0]
  const retained = first && accepted.every(item => item?.build === first.build && item.revision === first.revision)
  const selected = retained ? {revision: first.revision, build: first.build} : source
  await writeFile(file, JSON.stringify({...metadata, ...selected,
    packages: packages.map((item: {root: string}) => ({...item, root: relative(dirname(file), item.root)}))}) + '\n')
  console.log(JSON.stringify({event: 'package-selected', id: metadata.id, reused: !!retained, ...selected}))
}

async function publishPackage(channel: 'development' | 'stage', source: string, revision: string) {
  const {metadata, packages} = await preparedPackage(source)
  requireReleaseAncestor(metadata, revision)
  const started = performance.now()
  const result = await publish(await releasePublisher(channel), metadata, packages)
  console.log(JSON.stringify({event: 'package-published', channel, durationMs: Math.round(performance.now() - started), ...result}))
}

export async function archivePackages(packages: string, output: string, revision: string) {
  const directory = resolve(packages), destination = resolve(output), entries: string[] = []
  for (const entry of await readdir(directory, {withFileTypes: true})) {
    if (!entry.isDirectory()) continue
    const name = entry.name
    const file = join(directory, name, 'release.json')
    const prepared = await preparedPackage(file).catch(error => {if (error.code !== 'ENOENT') throw error})
    if (!prepared) continue
    requireReleaseAncestor(prepared.metadata, revision)
    entries.push(name + '/release.json', name + '/bundle')
  }
  if (!entries.length) throw new Error('Select prepared packages to archive')
  await mkdir(destination, {recursive: true})
  const archive = join(destination, 'packages.tar')
  const tar = process.platform === 'win32' ? windowsTar() : 'tar'
  execFileSync(tar, ['-cf', archive, '-C', directory, ...entries], {timeout: 600000, stdio: 'pipe'})
  await writeFile(join(destination, 'packages.json'), JSON.stringify({runtime: revision, archive: await sha256(archive)}) + '\n')
}

export async function promotePackages(run: string, revision: string, output: string) {
  const directory = resolve(output), contents = join(directory, 'packages')
  await releaseArtifacts(run, `berry-packages-windows-x64-${revision}`, directory, ['packages.tar', 'packages.json'])
  const receipt = JSON.parse(await readFile(join(directory, 'packages.json'), 'utf8'))
  if (receipt.runtime !== revision || receipt.archive !== await sha256(join(directory, 'packages.tar')))
    throw new Error('Package qualification archive does not match its receipt')
  await mkdir(contents, {recursive: true})
  await extractArchive(join(directory, 'packages.tar'), contents, AbortSignal.timeout(10 * 60 * 1000))
  for (const name of await readdir(contents))
    await publishPackage('stage', join(contents, name, 'release.json'), revision)
}

if (import.meta.main) {
  await guardWorkload()
  const [channel, source, extra] = process.argv.slice(2)
  const selected = releaseSource()
  requireReleaseJob(selected.revision)
  if (channel === '--promote' && !source && !extra) {
    const run = process.env.GITHUB_RUN_ID
    if (!run || !/^\d+$/.test(run)) throw new Error('Package promotion requires this qualified CI run')
    await promotePackages(run, selected.revision, 'ci-output/publication')
  } else if (channel === '--archive' && source && extra && process.argv.length === 5) {
    await archivePackages(source, extra, selected.revision)
  } else {
    if ((channel !== 'development' && channel !== 'stage') || !source || extra)
      throw new Error('Usage: package-release.ts <development|stage> <prepared-release.json> | --promote | --archive <packages> <output>')
    await publishPackage(channel, source, selected.revision)
  }
}
