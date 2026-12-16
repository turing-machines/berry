import type {PackageRecord, DeploymentRecord, DeploymentPage} from '../server/routes.ts'
import {mkdirSync} from 'node:fs'
import {dirname, join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {isDigest} from '../runtime/memory/reference.ts'
import type {Logger} from '../utils/log.ts'
import {isPackageName, type PackageManifest} from './package-manifest.ts'
import {PackageStore, type PackageStoreLimits} from './package-store.ts'
import {openDatabase} from '../adapters/storage/sqlite-database.ts'
import {requireCheckpointedFile, sqliteSnapshot} from '../adapters/storage/sqlite-inspection.ts'

export function packageStorage(state: string, limits?: PackageStoreLimits, log?: Logger, directories?: boolean) {
  return {path: join(state, 'registry.sqlite'), store: new PackageStore(join(state, 'packages'), limits, log, directories)}
}

export type GCResult = Readonly<{
  deleted: readonly string[]
  retained: readonly string[]
}>

// A rollback creates a new deployment of an existing digest. Only the latest
// deployment of the installed digest is active; removing the package releases it.
const activeDeployment = `
  SELECT d.id FROM packages p JOIN deployments d ON d.name = p.name AND d.digest = p.active_digest
  WHERE p.name = $name ORDER BY d.id DESC LIMIT 1
`

// Authoritative package registry for one runtime instance, stored strictly
// outside session History. Owns named pointers, deployment history, atomic
// rollback, and PackageStore garbage collection.
export class PackageRegistry {
  readonly #db: DatabaseSync
  readonly #store: PackageStore
  readonly #log: Logger | undefined

  constructor(databasePath: string, store: PackageStore, log?: Logger) {
    if (databasePath !== ':memory:') mkdirSync(dirname(databasePath), {recursive: true})
    this.#db = new DatabaseSync(databasePath)
    this.#store = store
    this.#log = log?.scope('package-registry')
    this.#db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS packages (
        name          TEXT PRIMARY KEY,
        active_digest TEXT NOT NULL,
        updated_at    INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS deployments (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        name       TEXT NOT NULL,
        digest     TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_deployments_name_id ON deployments (name, id DESC);
    `)
  }

  static async inspect(state: string, signal: AbortSignal) {
    const {store, path} = packageStorage(state)
    const identity = requireCheckpointedFile(path)
    using db = openDatabase(path, {readOnly: 'immutable'})
    if (db.prepare('PRAGMA integrity_check(1)').get()?.integrity_check !== 'ok') throw new Error('Package registry is damaged')
    const digests = await store.listDigests()
    const manifests = new Map<string, PackageManifest>()
    for (const digest of digests) {
      const manifest = await store.verify(digest, signal)
      if (!manifest) throw new Error('Damaged package archive ' + digest)
      manifests.set(digest, manifest)
    }
    const roots = db.prepare('SELECT active_digest AS digest FROM packages UNION SELECT digest FROM deployments').all()
    await this.#closure(roots.map(row => String(row.digest)), digest => {
      const manifest = manifests.get(digest)
      if (!manifest) throw new Error('Missing deployed package archive ' + digest)
      return manifest
    }, signal)
    const packages = Number(db.prepare('SELECT count(*) AS count FROM packages').get()!.count)
    return {packages, registry: await sqliteSnapshot(path, identity, signal), digests}
  }

  get store(): PackageStore {return this.#store}

  static async #closure(roots: readonly string[], read: (digest: string) => PackageManifest | Promise<PackageManifest>, signal?: AbortSignal): Promise<Set<string>> {
    const visited = new Set<string>()
    const queue: {digest: string; from?: string; dep?: string}[] = roots.map(digest => ({digest}))
    while (queue.length) {
      signal?.throwIfAborted()
      const item = queue.pop()!
      if (visited.has(item.digest)) continue
      visited.add(item.digest)
      let manifest
      try {
        manifest = await read(item.digest)
      } catch (cause) {
        if (item.dep) throw new Error(`Missing or invalid dependency "${item.dep}" (${item.digest}) required by ${item.from}`, {cause})
        throw cause
      }
      for (const [dep, spec] of Object.entries(manifest.dependencies ?? {})) {
        if (isDigest(spec) && !visited.has(spec)) {
          queue.push({digest: spec, from: manifest.name ?? item.digest, dep})
        }
      }
    }
    return visited
  }

  async deploy(name: string, digest: string, signal?: AbortSignal): Promise<DeploymentRecord> {
    signal?.throwIfAborted()
    if (!isPackageName(name)) throw new Error(`Invalid package name: ${name}`)
    if (!isDigest(digest)) throw new Error(`Invalid package digest: ${digest}`)
    // Verify the digest and its full transitive sha256 closure exist in PackageStore before pointing to it.
    await PackageRegistry.#closure([digest], async sha256 => (await this.#store.open({kind: 'digest', sha256}, signal)).manifest, signal)
    signal?.throwIfAborted()
    const now = Date.now()
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      const active = this.#db.prepare(`SELECT id, name, digest, created_at AS createdAt
        FROM deployments WHERE id = (${activeDeployment}) AND digest = $digest`).get({$name: name, $digest: digest}) as DeploymentRecord | undefined
      if (active) {
        this.#db.exec('COMMIT')
        return Object.freeze({...active})
      }
      const insert = this.#db.prepare('INSERT INTO deployments (name, digest, created_at) VALUES (?, ?, ?)')
      const result = insert.run(name, digest, now)
      const upsert = this.#db.prepare(`
        INSERT INTO packages (name, active_digest, updated_at) VALUES (?, ?, ?)
        ON CONFLICT(name) DO UPDATE SET active_digest = excluded.active_digest, updated_at = excluded.updated_at
      `)
      upsert.run(name, digest, now)
      this.#db.exec('COMMIT')
      const record: DeploymentRecord = Object.freeze({id: Number(result.lastInsertRowid), name, digest, createdAt: now})
      this.#log?.emit('info', 'package.deployed', {targetId: name, valueId: digest, revision: record.id})
      return record
    } catch (error) {
      this.#db.exec('ROLLBACK')
      throw error
    }
  }

  async rollback(name: string, deploymentId: number, signal?: AbortSignal): Promise<DeploymentRecord> {
    signal?.throwIfAborted()
    if (!isPackageName(name)) throw new Error(`Invalid package name: ${name}`)
    if (!Number.isSafeInteger(deploymentId) || deploymentId < 1) throw new Error(`Invalid deployment id: ${deploymentId}`)
    const row = this.#db.prepare('SELECT id, name, digest FROM deployments WHERE id = ? AND name = ?').get(deploymentId, name) as {id: number; name: string; digest: string} | undefined
    if (!row) throw new Error(`Deployment #${deploymentId} not found for package ${name}`)
    return this.deploy(name, row.digest, signal)
  }

  remove(name: string): boolean {
    if (!isPackageName(name)) throw new Error(`Invalid package name: ${name}`)
    const result = this.#db.prepare('DELETE FROM packages WHERE name = ?').run(name)
    const removed = Number(result.changes) > 0
    if (removed) this.#log?.emit('info', 'package.removed', {targetId: name})
    return removed
  }

  deleteDeployment(name: string, deploymentId: number): boolean {
    if (!isPackageName(name)) throw new Error(`Invalid package name: ${name}`)
    if (!Number.isSafeInteger(deploymentId) || deploymentId < 1) throw new Error(`Invalid deployment id: ${deploymentId}`)
    const result = this.#db.prepare(`
      DELETE FROM deployments WHERE name = $name AND id = $id AND id IS NOT (${activeDeployment})
    `).run({$name: name, $id: deploymentId})
    const deleted = Number(result.changes) > 0
    if (!deleted && this.#db.prepare('SELECT 1 FROM deployments WHERE name = ? AND id = ?').get(name, deploymentId)) {
      throw new Error('Cannot delete the active deployment; roll back or remove the package first.')
    }
    if (deleted) this.#log?.emit('info', 'package.deployment.deleted', {targetId: name, revision: deploymentId})
    return deleted
  }

  resolve(name: string): string | undefined {
    if (!isPackageName(name)) return undefined
    const row = this.#db.prepare('SELECT active_digest FROM packages WHERE name = ?').get(name) as {active_digest: string} | undefined
    return row?.active_digest
  }

  installed(name: string) {
    const sha256 = this.resolve(name)
    if (!sha256) throw new Error('Package not found: ' + name)
    return {kind: 'digest', sha256} as const
  }

  resolveBinding(binding: string) {
    const digest = this.resolve(binding)
    if (digest) return {name: binding, digest}
    const slash = binding.lastIndexOf('/')
    if (slash < 1) return
    const name = binding.slice(0, slash)
    const parent = this.resolve(name)
    if (parent) return {name, digest: parent, entry: binding.slice(slash + 1)}
  }

  get(name: string): PackageRecord | undefined {
    if (!isPackageName(name)) return undefined
    const row = this.#db.prepare('SELECT name, active_digest, updated_at FROM packages WHERE name = ?').get(name) as {name: string; active_digest: string; updated_at: number} | undefined
    if (!row) return undefined
    return Object.freeze({name: row.name, activeDigest: row.active_digest, updatedAt: row.updated_at})
  }

  list({after, limit = 50}: {after?: string | null; limit?: number} = {}, include?: (name: string) => boolean) {
    limit = Math.min(Math.max(1, limit), 200)
    const items: PackageRecord[] = []
    const rows = this.#db.prepare('SELECT name, active_digest, updated_at FROM packages WHERE name > ? ORDER BY name')
    for (const row of rows.iterate(after ?? '')) {
      const name = String(row.name)
      if (include && !include(name)) continue
      if (items.length === limit) return Object.freeze({items, next: items.at(-1)!.name})
      items.push(Object.freeze({name, activeDigest: String(row.active_digest), updatedAt: Number(row.updated_at)}))
    }
    return Object.freeze({items, next: null})
  }

  history(name: string, options?: {before?: number | null; limit?: number}): DeploymentPage {
    if (!isPackageName(name)) throw new Error(`Invalid package name: ${name}`)
    const limit = Math.min(Math.max(1, options?.limit ?? 25), 200)
    const before = options?.before ?? null
    const rows = this.#db.prepare(`
      SELECT id, name, digest, created_at, id IS (${activeDeployment}) AS active
      FROM deployments WHERE name = $name ${before === null ? '' : 'AND id < $before'}
      ORDER BY id DESC LIMIT $limit
    `).all({$name: name, $limit: limit + 1, ...(before !== null && {$before: before})}) as
      {id: number; name: string; digest: string; created_at: number; active: number}[]
    const hasMore = rows.length > limit
    const slice = hasMore ? rows.slice(0, limit) : rows
    const items = slice.map(row => Object.freeze({id: row.id, name: row.name, digest: row.digest, createdAt: row.created_at, active: Boolean(row.active)}))
    return Object.freeze({items, next: hasMore ? items.at(-1)!.id : null})
  }

  async gc(pinnedDigests: ReadonlySet<string>, options?: {retainDeploymentsPerPackage?: number; signal?: AbortSignal}): Promise<GCResult> {
    const retainPerPkg = Math.max(0, options?.retainDeploymentsPerPackage ?? 5)
    const roots = new Set<string>(pinnedDigests)

    const activeRows = this.#db.prepare('SELECT active_digest FROM packages').all() as {active_digest: string}[]
    for (const row of activeRows) roots.add(row.active_digest)

    if (retainPerPkg > 0) {
      const names = this.#db.prepare('SELECT DISTINCT name FROM deployments').all() as {name: string}[]
      const recentStmt = this.#db.prepare('SELECT digest FROM deployments WHERE name = ? ORDER BY id DESC LIMIT ?')
      for (const {name} of names) {
        const recent = recentStmt.all(name, retainPerPkg) as {digest: string}[]
        for (const row of recent) roots.add(row.digest)
      }
    }

    // Finish marking before sweeping. A damaged reachable archive must not release its dependencies.
    const protectedDigests = await PackageRegistry.#closure([...roots],
      async sha256 => (await this.#store.open({kind: 'digest', sha256}, options?.signal)).manifest, options?.signal)
    const stored = await this.#store.listDigests()
    const deleted: string[] = []
    const retained: string[] = []
    for (const digest of stored) {
      if (protectedDigests.has(digest)) {
        retained.push(digest)
      } else {
        if (await this.#store.delete(digest)) deleted.push(digest)
      }
    }

    if (deleted.length) {
      this.#db.exec('BEGIN IMMEDIATE')
      try {
        const prune = this.#db.prepare('DELETE FROM deployments WHERE digest = ?')
        for (const digest of deleted) prune.run(digest)
        this.#db.exec('COMMIT')
      } catch (error) {
        this.#db.exec('ROLLBACK')
        throw error
      }
    }
    return Object.freeze({deleted, retained})
  }

  close(): void {
    this.#db.close()
  }
}
