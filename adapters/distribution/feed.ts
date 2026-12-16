import {mkdir, readFile, readdir, rm, writeFile} from 'node:fs/promises'
import {isAbsolute, join} from 'node:path'
import {Readable} from 'node:stream'
import {Updater, type Fetcher} from 'tuf-js'
import {blobFile, identityPattern, parseRelease, releasePath, selectionPath, type Release, type Target, type Candidate} from './release.ts'
import {chunkLimit, decodeBlob, digest, frameBound, manifestLimit, parseManifest, type Manifest, type Platform} from './package.ts'
import {RepositoryTransport} from './transport.ts'
import {databaseLease} from '../storage/sqlite-lease.ts'
import {openDatabase} from '../storage/sqlite-database.ts'
import {syncDirectory} from '../files/directory-sync.ts'
import {Logger, logError} from '../../utils/log.ts'
import {hasKeys, isObject} from '../../utils/object.ts'

export type RepositorySource = Readonly<{origin: string; root: Readonly<Record<string, unknown>>}>
export type RepositoryConfiguration = RepositorySource & Readonly<{cache: string; token?: string}>
export type CatalogQuery = Readonly<{search?: string; kind?: string; target?: Target; limit?: number; cursor?: string}>
export type CatalogPage = Readonly<{items: readonly Release[]; next?: string}>

// Discovery chooses candidates. Only TUF authenticates release bytes; package
// manifests and chunks then follow their signed content identities. Account or
// resource placement never changes this protocol or supplies signing authority.
export class Feed {
  readonly #transport: RepositoryTransport
  readonly #root: Buffer
  readonly #cache: string
  readonly #log: Logger
  static async open(file: string, cache: string, token?: string, log = Logger.silent()): Promise<Feed> {
    return new Feed({...await readRepositorySource(file), cache, ...(token ? {token} : {})}, fetch, log)
  }

  constructor(configuration: RepositoryConfiguration, request: typeof fetch = fetch, log = Logger.silent()) {
    if (!isAbsolute(configuration.cache) || !isObject(configuration.root))
      throw new Error('A repository requires an installed trust root and a private metadata cache')
    this.#transport = new RepositoryTransport(configuration.origin, configuration.token, request)
    this.#root = Buffer.from(JSON.stringify(configuration.root))
    if (this.#root.length > 1024 * 1024) throw new Error('The installed repository trust root exceeds its byte bound')
    this.#cache = join(configuration.cache, digest(Buffer.concat([Buffer.from(configuration.origin), this.#root])))
    this.#log = log.scope('distribution')
  }

  async #releases(entries: readonly (string | Release)[], signal: AbortSignal): Promise<readonly (Release | null)[]> {
    await mkdir(this.#cache, {recursive: true})
    const release = await databaseLease(join(this.#cache, 'writer.sqlite'), signal)
    const directory = join(this.#cache, 'metadata')
    const releaseFile = 'release'
    let database: ReturnType<typeof openDatabase> | undefined
    try {
      database = openDatabase(join(this.#cache, 'metadata.sqlite'))
      database.exec('CREATE TABLE IF NOT EXISTS metadata (name TEXT PRIMARY KEY, bytes BLOB NOT NULL) STRICT')
      // The SDK overwrites files in place. Its workspace is disposable; only
      // the transaction below publishes a confirmed lookup's new trust floor.
      await rm(directory, {recursive: true, force: true})
      await mkdir(directory, {mode: 0o700})
      let needsRoot = true
      const workspace = database.prepare('SELECT name, bytes FROM metadata WHERE name != ?')
      for (const row of workspace.iterate(releaseFile)) {
        await writeFile(join(directory, row.name as string), row.bytes as Uint8Array, {mode: 0o600})
        if (row.name === 'root.json') needsRoot = false
      }
      if (needsRoot) await writeFile(join(directory, 'root.json'), this.#root, {mode: 0o600})
      const transport = this.#transport
      const read = (url: string, limit: number) => {
        if (![transport.origin + '/metadata/', transport.origin + '/targets/'].some(prefix => url.startsWith(prefix)))
          throw new Error('Metadata cannot redirect repository authority')
        return transport.read(url.slice(transport.origin.length), limit, signal)
      }
      const fetcher: Fetcher = {downloadBytes: read, downloadFile: async (url, limit, handler) => {
        // Target downloads run serially under the writer lease.
        const file = join(directory, 'download')
        await writeFile(file, await read(url, limit), {mode: 0o600})
        return handler(file)
      }}
      const updater = new Updater({metadataDir: directory, metadataBaseUrl: transport.origin + '/metadata/', fetcher,
        config: {rootMaxLength: 1024 * 1024, targetsMaxLength: 8 * 1024 ** 2, snapshotMaxLength: 1024 * 1024, timestampMaxLength: 16384}})
      await updater.refresh()
      const verified: (Release | null)[] = []
      let downloaded: Buffer | undefined
      for (const entry of entries) {
        signal.throwIfAborted()
        const target = await updater.getTargetInfo(typeof entry === 'string' ? entry : releasePath(entry))
        if (!target) {verified.push(null); continue}
        if (target.length > 1024 * 1024) throw new Error('A signed release exceeds its byte bound')
        if (typeof entry !== 'string') {
          // Discovery already supplied these exact canonical bytes. TUF verifies
          // them against its signed target without fetching another copy.
          await target.verify(Readable.from([Buffer.from(JSON.stringify(entry))]))
          verified.push(entry)
          continue
        }
        // Verify the same bounded bytes that the parser consumes.
        const cached = database.prepare('SELECT bytes FROM metadata WHERE name = ? AND length(bytes) = ?').get(releaseFile, target.length)
        let content = cached?.bytes as Uint8Array | undefined
        if (content) {
          try {await target.verify(Readable.from([content]))}
          catch {content = undefined}
        }
        if (!content) {
          const file = await updater.downloadTarget(target, join(directory, releaseFile), transport.origin + '/targets/')
          content = downloaded = await readFile(file)
        }
        verified.push(parseRelease(JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(content))))
      }
      database.exec('BEGIN IMMEDIATE')
      try {
        const save = database.prepare('INSERT INTO metadata (name, bytes) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET bytes=excluded.bytes WHERE bytes != excluded.bytes')
        for (const file of await readdir(directory)) if (file.endsWith('.json')) save.run(file, await readFile(join(directory, file)))
        if (downloaded) save.run(releaseFile, downloaded)
        database.exec('COMMIT')
      } catch (error) {
        database.exec('ROLLBACK')
        throw error
      }
      await syncDirectory(this.#cache)
      return verified
    } finally {
      try {database?.close(); await rm(directory, {recursive: true, force: true})}
      finally {release()}
    }
  }

  async latest(id: string, target: Target, after: number | null, signal: AbortSignal, compatibility?: string, revision?: string): Promise<Candidate | null> {
    if (after !== null && (!Number.isSafeInteger(after) || after < 0)) throw new Error('Invalid installed build')
    const started = this.#log.time()
    try {
      let entry: string | Release
      if (revision !== undefined) {
        const query = new URLSearchParams({target, revision, ...(compatibility === undefined ? {} : {compatibility})})
        const input = await this.#transport.json('/v1/packages/' + encodeURIComponent(id) + '/latest?' + query, signal)
        if (input === null) {await this.#releases([], signal); return null}
        entry = parseRelease(input)
      } else entry = selectionPath(id, target, compatibility)
      const release = (await this.#releases([entry], signal))[0]
      if (!release || after !== null && release.build <= after) return null
      const artifact = release.packages[target]
      if (release.id !== id || !artifact
        || compatibility !== undefined && artifact.compatibility !== compatibility || revision !== undefined && release.revision !== revision)
        throw new Error('Repository returned a release outside the requested selection')
      this.#log.emit('info', 'distribution.selected', {targetId: id, mode: target, artifactId: artifact.identity,
        outcome: 'completed', durationMs: this.#log.elapsed(started)})
      const {packages: _, ...metadata} = release
      return {...metadata, ...artifact}
    } catch (error) {
      this.#log.emit('warn', 'distribution.selected', {targetId: id, mode: target, ...logError(error),
        outcome: signal.aborted ? 'cancelled' : 'failed', durationMs: this.#log.elapsed(started)})
      throw error
    }
  }

  async catalog(query: CatalogQuery, signal: AbortSignal): Promise<CatalogPage> {
    const params = new URLSearchParams({q: query.search ?? '', limit: String(query.limit ?? 50),
      ...(query.kind ? {kind: query.kind} : {}), ...(query.target ? {target: query.target} : {}), ...(query.cursor ? {cursor: query.cursor} : {})})
    const value = await this.#transport.json('/v1/catalog?' + params, signal)
    if (!isObject(value) || !hasKeys(value, ['items'], ['next']) || !Array.isArray(value.items) || value.items.length > (query.limit ?? 50)
      || value.next !== undefined && (typeof value.next !== 'string' || value.next.length > 1024)) throw new Error('Invalid repository catalog page')
    const checked = await this.#releases(value.items.map(parseRelease), signal)
    if (checked.some(release => !release)) throw new Error('Repository discovery names an unavailable signed release')
    const items = checked as readonly Release[]
    if (items.some(release => !release.catalog || release.catalog.system || query.kind && release.catalog.kind !== query.kind
      || query.target && !release.packages[query.target])) throw new Error('Repository catalog returned an unavailable package')
    return {items, ...(value.next === undefined ? {} : {next: value.next})}
  }

  async blob(name: string, limit: number, signal: AbortSignal): Promise<Buffer> {
    if (!/^[a-f0-9]{64}$/.test(name)) throw new Error('Invalid package blob name')
    return decodeBlob(await this.#transport.read('/' + blobFile(name), frameBound(limit), signal), name, limit)
  }

  async manifest(identity: string, platform: Platform, signal: AbortSignal): Promise<Readonly<{manifest: Manifest; bytes: Buffer}>> {
    if (!identityPattern.test(identity)) throw new Error('Invalid package identity')
    const bytes = await this.blob(identity.slice(7), manifestLimit, signal)
    return {manifest: parseManifest(bytes, platform), bytes}
  }

  chunk(name: string, signal: AbortSignal): Promise<Buffer> {return this.blob(name, chunkLimit, signal)}
}

// This file is installed out of band with the application or host configuration.
// Reading an endpoint can never establish its own signing authority.
export async function readRepositorySource(file: string): Promise<RepositorySource> {
  const bytes = await readFile(file)
  if (bytes.length > 1024 * 1024) throw new Error('Repository configuration exceeds its byte bound')
  return parseRepositorySource(JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes)))
}

export function parseRepositorySource(source: unknown): RepositorySource {
  if (!isObject(source) || !hasKeys(source, ['origin', 'root']) || typeof source.origin !== 'string' || !isObject(source.root))
    throw new Error('Repository configuration requires its API origin and installed TUF root')
  new RepositoryTransport(source.origin)
  if (Buffer.byteLength(JSON.stringify(source)) > 1024 * 1024) throw new Error('Repository configuration exceeds its byte bound')
  return {origin: source.origin, root: source.root}
}
