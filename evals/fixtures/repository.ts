import {generateKeyPairSync, sign} from 'node:crypto'
import {createServer, type Server} from 'node:http'
import {mkdir, readFile, writeFile} from 'node:fs/promises'
import {dirname, join, posix} from 'node:path'
import {Worker, parentPort, workerData} from 'node:worker_threads'
import {Metadata, MetaFile, Root, Signature, Snapshot, TargetFile, Targets, Timestamp} from '@tufjs/models'
import {Feed, type RepositorySource} from '../../adapters/distribution/feed.ts'
import {blobFile, parseRelease, releasePath, selectionPath, targetPlatform, type Release, type ReleasePackage, type Target} from '../../adapters/distribution/release.ts'
import {digest, encodeBlob, locatePackageChunks, readChunk, scan, type Location} from '../../adapters/distribution/package.ts'
import type {publish} from '../../adapters/distribution/publish.ts'

// A controlled read-only repository for portable client and packaged journeys.
export class RepositoryFixture {
  readonly #directory: string
  readonly #key = generateKeyPairSync('ed25519')
  readonly #releases = new Map<string, Release>()
  readonly #files = new Map<string, Buffer>()
  readonly #root: RepositorySource['root']
  #version = 0
  #server: Server | undefined
  #source: RepositorySource | undefined

  constructor(directory: string) {
    this.#directory = directory
    const key = {keytype: 'ed25519', scheme: 'ed25519', keyval: {
      public: this.#key.publicKey.export({format: 'der', type: 'spki'}).subarray(-32).toString('hex')}}
    this.#root = JSON.parse(this.#signed(Root.fromJSON({_type: 'root', spec_version: '1.0.31', version: 1,
      expires: this.#expires(), consistent_snapshot: true, keys: {fixture: key},
      roles: Object.fromEntries(['root', 'targets', 'snapshot', 'timestamp'].map(role => [role, {keyids: ['fixture'], threshold: 1}]))})).toString())
    this.#files.set('/metadata/1.root.json', Buffer.from(JSON.stringify(this.#root)))
    this.#refresh()
  }

  get source(): RepositorySource {
    if (!this.#source) throw new Error('Open the fixture repository before reading its source')
    return this.#source
  }
  get file(): string {return join(this.#directory, 'repository.json')}
  get feed(): Feed {return new Feed({...this.source, cache: join(this.#directory, 'client')})}
  #expires(): string {return new Date(Date.now() + 86400000).toISOString()}
  #signed<T extends Root | Targets | Snapshot | Timestamp>(value: T): Buffer {
    const metadata = new Metadata(value)
    metadata.sign(bytes => new Signature({keyID: 'fixture', sig: sign(null, bytes, this.#key.privateKey).toString('hex')}))
    return Buffer.from(JSON.stringify(metadata.toJSON()))
  }
  #latest(): Release[] {
    const values = new Map<string, Release>()
    for (const release of [...this.#releases.values()].sort((a, b) => a.build - b.build))
      values.set(release.id + '/' + Object.keys(release.packages)[0], release)
    return [...values.values()]
  }
  #refresh(): void {
    const targets: Record<string, TargetFile> = {}
    const expose = (path: string, release: Release) => {
      const bytes = Buffer.from(JSON.stringify(release)), hash = digest(bytes)
      targets[path] = new TargetFile({path, length: bytes.length, hashes: {sha256: hash}})
      this.#files.set('/targets/' + posix.join(posix.dirname(path), hash + '.' + posix.basename(path)), bytes)
    }
    for (const release of [...this.#releases.values()].sort((a, b) => a.build - b.build)) {
      expose(releasePath(release), release)
      const [target, artifact] = Object.entries(release.packages)[0]!
      expose(selectionPath(release.id, target as Target), release)
      if (artifact.compatibility) expose(selectionPath(release.id, target as Target, artifact.compatibility), release)
    }
    const version = ++this.#version, common = {version, expires: this.#expires(), specVersion: '1.0.31'}
    const describe = (bytes: Buffer) => new MetaFile({version, length: bytes.length, hashes: {sha256: digest(bytes)}})
    const targetBytes = this.#signed(new Targets({...common, targets}))
    const snapshot = this.#signed(new Snapshot({...common, meta: {'targets.json': describe(targetBytes)}}))
    this.#files.set('/metadata/' + version + '.targets.json', targetBytes)
    this.#files.set('/metadata/' + version + '.snapshot.json', snapshot)
    this.#files.set('/metadata/timestamp.json', this.#signed(new Timestamp({...common, snapshotMeta: describe(snapshot)})))
  }

  async seed(metadata: Parameters<typeof publish>[1], packages: Parameters<typeof publish>[2], setup?: Uint8Array,
    signal = AbortSignal.timeout(30 * 60 * 1000)): Promise<Release> {
    signal.throwIfAborted()
    // Native engine compression must not block the scenario's account peer.
    const worker = new Worker(new URL(import.meta.url), {workerData: {directory: this.#directory, metadata, packages, setup}})
    const abort = () => {void worker.terminate()}
    signal.addEventListener('abort', abort, {once: true})
    let release: Release
    try {
      release = parseRelease(await new Promise((resolve, reject) => {
        worker.once('message', resolve)
        worker.once('error', reject)
        worker.once('exit', code => reject(signal.aborted ? signal.reason : new Error('Fixture preparation exited before its result: ' + code)))
      }))
      signal.throwIfAborted()
    } finally {signal.removeEventListener('abort', abort); await worker.terminate()}
    for (const [target, artifact] of Object.entries(release.packages)) {
      const leaf = parseRelease({...release, packages: {[target]: artifact}})
      this.#releases.set(releasePath(leaf), leaf)
    }
    this.#refresh()
    return release
  }

  async open(): Promise<Feed> {
    if (this.#server) throw new Error('Fixture repository is already open')
    const server = this.#server = createServer((request, response) => {
      if (request.method !== 'GET') {response.writeHead(405); response.end(); return}
      void (async () => {
        const url = new URL(request.url!, 'http://127.0.0.1'), path = url.pathname
        let bytes = this.#files.get(path)
        if (path === '/v1/catalog') bytes = Buffer.from(JSON.stringify({items: this.#latest().filter(release =>
          release.catalog && !release.catalog.system && (!url.searchParams.has('kind') || release.catalog.kind === url.searchParams.get('kind')))}))
        const latest = /^\/v1\/packages\/([^/]+)\/latest$/.exec(path)
        if (latest) bytes = Buffer.from(JSON.stringify([...this.#releases.values()].filter(release => release.id === latest[1]
          && release.packages[url.searchParams.get('target') as keyof Release['packages']]
          && (!url.searchParams.has('revision') || release.revision === url.searchParams.get('revision')))
          .sort((a, b) => b.build - a.build)[0] ?? null))
        if (/^\/blobs\/[a-f0-9]{2}\/[a-f0-9]{64}$/.test(path)) try {bytes = await readFile(join(this.#directory, path.slice(1)))}
        catch (error) {if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error}
        response.writeHead(bytes ? 200 : 404, {'Content-Length': bytes?.length ?? 0})
        response.end(bytes)
      })().catch(error => {response.destroy(error instanceof Error ? error : new Error(String(error)))})
    })
    await new Promise<void>((resolve, reject) => {server.once('error', reject); server.listen(0, '127.0.0.1', resolve)})
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Fixture repository has no TCP address')
    this.#source = {origin: 'http://127.0.0.1:' + address.port, root: this.#root}
    await mkdir(this.#directory, {recursive: true})
    await writeFile(this.file, JSON.stringify(this.source))
    return this.feed
  }
  async close(): Promise<void> {
    if (!this.#server) return
    this.#server.closeAllConnections()
    await new Promise<void>((resolve, reject) => this.#server!.close(error => error ? reject(error) : resolve()))
  }
}

if (parentPort) {
  const {directory, metadata, packages, setup} = workerData as {
    directory: string; metadata: Parameters<typeof publish>[1]; packages: Parameters<typeof publish>[2]; setup?: Uint8Array
  }
  const artifacts: Partial<Record<Target, ReleasePackage>> = {}, chunks = new Map<string, Location>()
  const put = async (name: string, bytes: Uint8Array) => {
    const path = join(directory, blobFile(name))
    await mkdir(dirname(path), {recursive: true})
    await writeFile(path, encodeBlob(bytes, 1))
  }
  for (const input of packages) {
    const tree = await scan(input.root, targetPlatform(input.target))
    await put(tree.identity.slice(7), tree.bytes)
    locatePackageChunks(chunks, input.root, tree.manifest)
    artifacts[input.target] = {identity: tree.identity, ...(input.command ? {command: input.command} : {}),
      ...(input.compatibility ? {compatibility: input.compatibility} : {})}
  }
  for (const [name, {path, offset, length}] of chunks) await put(name, await readChunk(path, offset, length))
  if (setup) await put(digest(setup), setup)
  parentPort.postMessage(parseRelease({...metadata, packages: artifacts, ...(setup ? {setup: 'sha256:' + digest(setup)} : {})}))
}
