import {randomUUID} from 'node:crypto'
import {open, type FileHandle} from 'node:fs/promises'
import {parseRelease, targetPlatform, type Release, type ReleasePackage, type Target} from './release.ts'
import {digest, encodeBlobAsync, locatePackageChunks, readChunkInto, scan, type Location} from './package.ts'
import {each} from './concurrency.ts'
import {RepositoryTransport} from './transport.ts'
import {hasKeys, isObject} from '../../utils/object.ts'

// Already-compressed files gain nothing from higher zstd levels.
const precompressed = /\.(?:gz|tgz|zip|zst|br|xz|bz2|png|jpe?g|webp|woff2?)$/i

// The same API publishes every package. The repository accepts one immutable
// release identity only after its complete closure exists. Repeating that exact
// build reconciles the accepted bytes; changed input cannot replace a release.
export async function publish(destination: RepositoryTransport, metadata: Omit<Release, 'packages' | 'setup'>,
  packages: readonly (Readonly<{target: Target; root: string}> & Partial<ReleasePackage>)[], setup?: Uint8Array,
  signal = AbortSignal.timeout(60 * 60 * 1000)): Promise<Release> {
  if (new Set(packages.map(item => item.target)).size !== packages.length) throw new Error('Repeated package target')
  const scanned = await Promise.all(packages.map(async item => {
    const content = await scan(item.root, targetPlatform(item.target), undefined, signal)
    if (item.identity !== undefined && item.identity !== content.identity) throw new Error('Package files changed after qualification: ' + item.target)
    return {...item, ...content}
  }))
  const module = setup && digest(setup)
  const release = parseRelease({...metadata, packages: Object.fromEntries(scanned.map(item => [item.target, {identity: item.identity,
    ...(item.command === undefined ? {} : {command: item.command}), ...(item.compatibility === undefined ? {} : {compatibility: item.compatibility})}])),
    ...(module ? {setup: 'sha256:' + module} : {})})
  const path = '/v1/publications/' + randomUUID(), begun = await destination.json(path, signal, 'PUT', release)
  if (!isObject(begun) || !hasKeys(begun, ['id', 'committed']) || path !== '/v1/publications/' + begun.id || typeof begun.committed !== 'boolean')
    throw new Error('Repository did not acknowledge the publication identity')
  if (!begun.committed) {
    const sources = new Map<string, Uint8Array | Location>()
    for (const item of scanned) {
      sources.set(item.identity.slice(7), item.bytes)
      locatePackageChunks(sources, item.root, item.manifest)
    }
    if (module) sources.set(module, setup!)
    const offered = new Set<string>()
    const checkOffer = async () => {
      signal.throwIfAborted()
      const result = await destination.json(path + '/missing', signal, 'POST', [...offered])
      if (!Array.isArray(result) || result.some(name => !offered.has(name)))
        throw new Error('Repository requested bytes outside this publication')
      // The names left in this offer are cached. All have already been visited
      // by the inventory iterator, so removing them cannot skip a future offer.
      for (const name of result) offered.delete(name)
      for (const cached of offered) sources.delete(cached)
      offered.clear()
    }
    for (const name of sources.keys()) {
      offered.add(name)
      if (offered.size === 4096) await checkOffer()
    }
    if (offered.size) await checkOffer()
    // Keep each multi-chunk file open only while its missing chunks upload so
    // large archives do not open and close thousands of descriptors.
    const remaining = new Map<string, number>()
    for (const source of sources.values())
      if (!(source instanceof Uint8Array)) remaining.set(source.path, (remaining.get(source.path) ?? 0) + 1)
    const handles = new Map<string, Promise<FileHandle>>()
    const readSource = async (location: Location): Promise<Buffer> => {
      let opening = handles.get(location.path)
      if (!opening) {opening = open(location.path, 'r'); handles.set(location.path, opening)}
      let handle: FileHandle | undefined
      try {
        handle = await opening
        const bytes = Buffer.alloc(location.length)
        await readChunkInto(handle, bytes, location.offset, signal)
        return bytes
      } finally {
        const left = (remaining.get(location.path) ?? 1) - 1
        if (left <= 0) {
          remaining.delete(location.path)
          handles.delete(location.path)
          await handle?.close().catch(() => {})
        } else remaining.set(location.path, left)
      }
    }
    try {
      await each(sources, 32, signal, async ([name, source]) => {
        const frame = source instanceof Uint8Array
          ? await encodeBlobAsync(source, 19)
          : await encodeBlobAsync(await readSource(source), precompressed.test(source.path) ? 1 : 3)
        await destination.read(path + '/blobs/' + name, 1024, signal, 'PUT', frame, 'application/zstd')
      })
    } finally {
      await Promise.all([...handles.values()].map(opening => opening.then(handle => handle.close(), () => {})))
    }
  }
  const accepted = parseRelease(await destination.json(path + '/commit', signal, 'POST'))
  if (JSON.stringify(accepted) !== JSON.stringify(release)) throw new Error('Repository acknowledged a different release')
  return accepted
}
