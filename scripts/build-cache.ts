import {fingerprint, type FileDigest} from './file-fingerprint.ts'
import {contentDigest} from '../adapters/files/digest.ts'
import {createHash} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {constants, cpSync, lstatSync, mkdirSync, readFileSync, readlinkSync, readdirSync, realpathSync, statSync, existsSync} from 'node:fs'
import {mkdir, mkdtemp, readFile, rename, rm, statfs, utimes, writeFile} from 'node:fs/promises'
import {dirname, isAbsolute, join, relative, resolve} from 'node:path'
import type {DatabaseSync, StatementSync} from 'node:sqlite'
import {openDatabase} from '../adapters/storage/sqlite-database.ts'
import {databaseLease} from '../adapters/storage/sqlite-lease.ts'
import {fileURLToPath} from 'node:url'

const ownSource = fileURLToPath(import.meta.url)
export const hash = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex')

// Broad source closures deliberately favour a miss over an undeclared import.
// Generated/runtime outputs are listed separately by each build owner.
export const sourceOnly = (path: string) => /(^|\/)(node_modules|\.git|\.expo|dist|dist-android|release|generated|\.downloads|__pycache__)(\/|$)/.test(path)
  // The root runtime is source; nested runtime directories hold built artifacts.
  || /\/runtime(\/|$)/.test(path)
  // The UI build owns decoder names. Every content-addressed preview runtime
  // is generated output; a new decoder must not invalidate its own build.
  || /\/public\/(?:[a-z]+-runtime-[a-f0-9]+\.js|preview-licenses\.txt)$/.test(path)

export function buildEnvironment(expoPublic = true): string {
  return JSON.stringify(Object.entries(process.env).filter(([name]) => name.startsWith('EXPO_PUBLIC_')
    ? expoPublic : /^(NODE_OPTIONS|NODE_ENV|BABEL_ENV|CI|BERRY_WEBRTC_NATIVE_ARCHIVE|ImageOS|ImageVersion)$|^(EXPO_|METRO_)/.test(name)).sort())
}

// Worktrees and CI use the same self-contained objects. A cache object never
// depends on the continued existence or location of its producer's checkout.
export function buildCacheDirectory(root: string): string {
  if (process.env.BERRY_BUILD_CACHE) return resolve(process.env.BERRY_BUILD_CACHE)
  try {
    const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']}).trim()
    return join(common, 'berry-build-cache')
  } catch {return join(resolve(root), '.build-cache')}
}

type Receipt = {input: string; output: string; paths: string[]; bytes: number}
// A stage fingerprints with the checkout's memoized digest, so a file read
// by one stage or one invocation is not read again while it is unchanged.
type Build = {name: string; root?: string; inputs: (digest: FileDigest) => string;
  outputs: (root: string) => readonly string[]; build: () => void | Promise<void>; portable?: boolean; expoPublic?: boolean}
type Result = {reused: boolean; elapsedMs: number; input: string; output: string;
  cacheBytes: number; cacheReadMs: number; cacheWriteMs: number}

const contained = (root: string, path: string) => {
  const value = relative(root, path)
  return !isAbsolute(value) && value !== '..' && !value.startsWith('../') && !value.startsWith('..\\')
}

// Receipts and links are checked before copying or hashing. Even a malformed
// cache cannot read or overwrite a path outside its declared output closure.
function outputRoots(root: string, paths: readonly string[]): string[] | undefined {
  if (!paths.length || paths.some(path => !path || isAbsolute(path)
    || path.split(/[\\/]/).some(part => !part || part === '.' || part === '..'))) return
  const roots = paths.map(path => resolve(root, path))
  if (roots.some((path, index) => roots.some((other, at) => at !== index && contained(other, path)))) return
  try {
    if (lstatSync(root).isSymbolicLink()) return
    for (const path of roots) {
      for (let parent = dirname(path); parent !== resolve(root); parent = dirname(parent)) {
        try {if (lstatSync(parent).isSymbolicLink()) return}
        catch (error) {if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error}
      }
    }
    return roots
  } catch {return}
}

function outputBytes(root: string, paths: readonly string[]): number | undefined {
  const roots = outputRoots(root, paths)
  if (!roots) return
  let bytes = 0
  const visit = (path: string): boolean => {
    const stat = lstatSync(path)
    if (stat.isSymbolicLink()) {
      const target = readlinkSync(path)
      return !isAbsolute(target) && roots.some(output => contained(output, realpathSync(path)))
    }
    if (stat.isFile()) {bytes += stat.size; return Number.isSafeInteger(bytes)}
    return stat.isDirectory() && readdirSync(path).every(name => visit(join(path, name)))
  }
  try {return roots.every(visit) ? bytes : undefined} catch {return}
}

async function readReceipt(path: string, input: string): Promise<Receipt | undefined> {
  try {
    const value = JSON.parse(await readFile(path, 'utf8'))
    if (value?.input === input && /^[a-f0-9]{64}$/.test(value.output) && Array.isArray(value.paths)
      && value.paths.every((path: unknown) => typeof path === 'string') && Number.isSafeInteger(value.bytes) && value.bytes >= 0)
      return value
  } catch {}
}

// As in git's index and Bazel's digest cache, an unchanged (path, device,
// inode, size, mtime, ctime) reuses the content digest of its last read.
// Writing bytes, setting times, linking or renaming changes the ctime on ext4,
// APFS and NTFS alike. A digest read within two seconds of the file's last
// change is not retained (git's racy-entry rule). Each checkout keeps its own
// memo beside its local receipts; a copied checkout has other identities.
class DigestMemo {
  readonly #database: DatabaseSync
  readonly #lookup: StatementSync
  readonly #pending = new Map<string, {identity: string; digest: string}>()
  constructor(root: string) {
    mkdirSync(join(root, '.build-cache'), {recursive: true})
    this.#database = openDatabase(join(root, '.build-cache/digests.sqlite'))
    this.#database.exec(`PRAGMA busy_timeout=10000; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;
      CREATE TABLE IF NOT EXISTS digests(path TEXT PRIMARY KEY, identity TEXT NOT NULL, digest TEXT NOT NULL, observed INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS digests_observed ON digests(observed);
      DELETE FROM digests WHERE observed < ${Date.now() - 7 * 24 * 3600 * 1000}`)
    this.#lookup = this.#database.prepare('SELECT digest FROM digests WHERE path = ? AND identity = ?')
  }
  readonly digest: FileDigest = (path, stat) => {
    const changed = stat.ctimeNs > stat.mtimeNs ? stat.ctimeNs : stat.mtimeNs
    const identity = [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':')
    const pending = this.#pending.get(path)
    if (pending?.identity === identity) return pending.digest
    const known = stat.ino ? this.#lookup.get(path, identity) : undefined
    if (known) return String(known.digest)
    const digest = contentDigest(path)
    if (stat.ino && BigInt(Date.now()) * 1_000_000n - changed > 2_000_000_000n) this.#pending.set(path, {identity, digest})
    if (this.#pending.size >= 4096) this.flush()
    return digest
  }
  flush(): void {
    if (!this.#pending.size) return
    const insert = this.#database.prepare('INSERT OR REPLACE INTO digests(path, identity, digest, observed) VALUES (?, ?, ?, ?)')
    this.#database.exec('BEGIN IMMEDIATE')
    try {
      for (const [path, {identity, digest}] of this.#pending) insert.run(path, identity, digest, Date.now())
      this.#database.exec('COMMIT')
      this.#pending.clear()
    } catch (error) {this.#database.exec('ROLLBACK'); throw error}
  }
  close(): void {
    try {this.flush()} finally {this.#database.close()}
  }
}

// Copy-on-write (or ordinary copies) keeps a restored build independent. Cache
// objects are immutable; hardlinks would let the build corrupt future restores.
async function restoreOutputs(root: string, source: string, previous: Receipt, outputs: Build['outputs']): Promise<boolean> {
  // The cache can be a separate mounted volume; promote from the checkout's
  // filesystem so a verified cache hit never depends on a cross-device rename.
  const temporary = await mkdtemp(join(root, '.build-restore-'))
  try {
    if (!outputRoots(root, previous.paths) || outputBytes(source, previous.paths) !== previous.bytes) return false
    for (const path of previous.paths) {
      await mkdir(dirname(join(temporary, path)), {recursive: true})
      // Build workers copy synchronously: per-entry worker round trips dominate
      // large dependency trees. Node retains the same clone/copy semantics.
      cpSync(join(source, path), join(temporary, path), {recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE})
    }
    // A concurrently edited, retired or corrupt donor is a miss, never evidence.
    if (outputBytes(temporary, previous.paths) !== previous.bytes || fingerprint(temporary, previous.paths) !== previous.output) return false
    // The build owner discovers its closure in the staged files, before a
    // receipt can introduce even one undeclared file into the checkout.
    if (JSON.stringify(outputs(temporary)) !== JSON.stringify(previous.paths)) return false
    // Missing siblings do not authorize replacing an edited local output.
    for (const path of previous.paths) if (existsSync(join(root, path))
      && fingerprint(root, [path]) !== fingerprint(temporary, [path])) return false
    for (const path of previous.paths) {
      await mkdir(dirname(join(root, path)), {recursive: true})
      await rm(join(root, path), {recursive: true, force: true})
      await rename(join(temporary, path), join(root, path))
    }
    // The verified files move by rename under the output writer lease. Their
    // bytes do not change at promotion and need no second content scan.
    return true
  } catch (error) {
    if (!['ENOENT', 'ENOTDIR', 'ELOOP'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
    return false
  } finally {await rm(temporary, {recursive: true, force: true})}
}

async function retain(cache: string, limit: number, current: string, reserve = 0): Promise<void> {
  const stages = join(cache, 'stages'), entries: {path: string; stage: string; time: number; bytes: number}[] = []
  if (!existsSync(stages)) return
  for (const stage of readdirSync(stages)) {
    if (!/^[a-z0-9-]+$/.test(stage)) continue
    for (const input of readdirSync(join(stages, stage))) {
      if (!/^[a-f0-9]{64}$/.test(input)) continue
      const path = join(stages, stage, input), receipt = await readReceipt(join(path, 'receipt.json'), input)
      try {entries.push({path, stage, time: statSync(join(path, 'receipt.json')).mtimeMs, bytes: receipt?.bytes ?? limit + 1})}
      catch (error) {if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error}
    }
  }
  const volume = await statfs(cache)
  limit = Math.max(0, Math.min(limit, entries.reduce((sum, entry) => sum + entry.bytes, 0) + volume.bavail * volume.bsize - reserve))
  let bytes = 0
  const counts = new Map<string, number>()
  for (const entry of entries.sort((a, b) => Number(b.path === current) - Number(a.path === current)
    || b.time - a.time || a.path.localeCompare(b.path))) {
    const count = (counts.get(entry.stage) ?? 0) + 1
    if (count > 8 || bytes + entry.bytes > limit) await rm(entry.path, {recursive: true, force: true})
    else {bytes += entry.bytes; counts.set(entry.stage, count)}
  }
}

async function storeOutputs(cache: string, directory: string, root: string, receipt: Receipt, limit: number, unchanged: () => void): Promise<boolean> {
  const skip = () => {
    unchanged()
    console.log(JSON.stringify({event: 'build-cache-skipped', reason: 'disk-space', bytes: receipt.bytes}))
    return false
  }
  let temporary: string | undefined
  try {
    // Evict before making another copy, leaving room for an equally sized peer.
    // The publisher lease protects retention, never an entire build or copy.
    const reserved = await databaseLease(join(cache, 'locks', 'publish.sqlite'), AbortSignal.timeout(600000))
    try {await retain(cache, limit - receipt.bytes, directory, receipt.bytes * 2)} finally {reserved()}
    const volume = await statfs(cache)
    if (volume.bavail * volume.bsize < receipt.bytes * 2) return skip()
    temporary = await mkdtemp(join(cache, '.prepare-'))
    for (const path of receipt.paths) {
      await mkdir(dirname(join(temporary, 'files', path)), {recursive: true})
      cpSync(join(root, path), join(temporary, 'files', path), {recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE})
    }
    if (outputBytes(join(temporary, 'files'), receipt.paths) !== receipt.bytes
      || fingerprint(join(temporary, 'files'), receipt.paths) !== receipt.output) throw new Error('Build outputs changed while caching')
    unchanged()
    await writeFile(join(temporary, 'receipt.json'), JSON.stringify(receipt) + '\n')
    const release = await databaseLease(join(cache, 'locks', 'publish.sqlite'), AbortSignal.timeout(600000))
    try {
      await mkdir(dirname(directory), {recursive: true})
      await rm(directory, {recursive: true, force: true})
      await rename(temporary, directory)
      await retain(cache, limit, directory)
    } finally {release()}
    return true
  } catch (error) {
    const failure = error as NodeJS.ErrnoException
    // cpSync can carry raw Win32 ERROR_DISK_FULL (112) or
    // ERROR_HANDLE_DISK_FULL (39), with a misleading POSIX code.
    if (failure.code === 'ENOSPC' || failure.code === 'EDQUOT'
      || failure.syscall === 'cp' && (failure.errno === 112 || failure.errno === 39)) return skip()
    throw error
  } finally {if (temporary) await rm(temporary, {recursive: true, force: true})}
}

// Only successful builds publish immutable objects. Missing/corrupt objects
// rebuild and edited local outputs rebuild. CI checks use the same objects
// through ci-stage; local behavioral tests always execute.
export async function cachedBuild(options: Build): Promise<Result> {
  const root = resolve(options.root ?? process.cwd()), cache = buildCacheDirectory(root)
  if (!/^[a-z0-9-]+$/.test(options.name)) throw new Error('Invalid build stage')
  await mkdir(cache, {recursive: true})
  const limit = Number(process.env.BERRY_BUILD_CACHE_BYTES ?? 2 * 1024 ** 3)
  if (!Number.isSafeInteger(limit) || limit < 0) throw new Error('BERRY_BUILD_CACHE_BYTES must be a non-negative safe integer')
  // Each checkout owns its mutable outputs. Portable builds additionally join
  // one producer for the exact input; different inputs remain independent.
  const memo = new DigestMemo(root)
  const started = Date.now(), release = await databaseLease(join(root, '.build-cache', options.name + '.sqlite'), AbortSignal.timeout(600000))
  let releaseInput: (() => void) | undefined
  try {
    const identity = () => hash(JSON.stringify([process.version, process.platform, process.arch,
      buildEnvironment(options.expoPublic), hash(readFileSync(ownSource)), hash(readFileSync(new URL('./file-fingerprint.ts', import.meta.url))),
      hash(readFileSync(new URL('../adapters/files/digest.ts', import.meta.url))), options.inputs(memo.digest)]))
    const input = identity(), paths = options.outputs(root)
    const directory = join(cache, 'stages', options.name, input)
    const local = join(root, '.build-cache/receipts', options.name + '.json')
    if (options.portable !== false && limit > 0) {
      await mkdir(join(cache, 'locks'), {recursive: true})
      // The OS releases SQLite's lock even when CI kills the producer. Read
      // the receipt after acquiring it: a preceding producer may have finished.
      releaseInput = await databaseLease(join(cache, 'locks', options.name + '-' + input + '.sqlite'), AbortSignal.timeout(3600000))
    }
    const previous = options.portable === false ? undefined : await readReceipt(join(directory, 'receipt.json'), input)
    const remember = async (receipt: Receipt) => {
      await mkdir(dirname(local), {recursive: true})
      await writeFile(local, JSON.stringify(receipt) + '\n')
    }
    const unchanged = () => {if (identity() !== input) throw new Error('Build inputs changed during ' + options.name + '; result was not cached')}
    const hit = async (receipt: Receipt): Promise<Result> => {
      unchanged()
      await remember(receipt)
      if (previous) await utimes(join(directory, 'receipt.json'), new Date(), new Date()).catch(() => {})
      const result = {reused: true, elapsedMs: Date.now() - started, input, output: receipt.output,
        cacheBytes: previous?.bytes ?? 0, cacheReadMs: Date.now() - started, cacheWriteMs: 0}
      console.log(JSON.stringify({build: options.name, ...result})); return result
    }
    // The same receipt verifies outputs wherever they live. Evicting a shared
    // object cannot invalidate an intact checkout, including assembled outputs
    // whose reusable ingredients already occupy the portable cache.
    const localReceipt = await readReceipt(local, input)
    if ((localReceipt || previous) && outputBytes(root, paths) !== undefined) {
      const output = fingerprint(root, paths, undefined, memo.digest)
      for (const receipt of [localReceipt, previous])
        if (receipt?.output === output && JSON.stringify(receipt.paths) === JSON.stringify(paths)) return await hit(receipt)
    }
    if (previous && paths.length
      && paths.every(path => previous.paths.includes(path)) && paths.some(path => !existsSync(resolve(root, path)))
      && await restoreOutputs(root, join(directory, 'files'), previous, options.outputs)) {
      // Some owners discover content-addressed filenames from generated outputs.
      // Re-evaluate their closure after restoring it, before certifying a hit.
      const restored = options.outputs(root)
      if (JSON.stringify(restored) === JSON.stringify(previous.paths)) return await hit(previous)
    }
    const cacheReadMs = Date.now() - started
    console.log(JSON.stringify({build: options.name, status: 'building'}))
    await options.build()
    unchanged()
    const completed = options.outputs(root)
    if (!completed.length || completed.some(path => !existsSync(resolve(root, path)))) throw new Error('Build outputs missing: ' + options.name)
    const output = fingerprint(root, completed, undefined, memo.digest), bytes = outputBytes(root, completed), writing = Date.now()
    // Leave room for peer stages. Otherwise an assembled package displaces
    // the runtime and shell it needs, rebuilding them on every fresh runner.
    const cacheable = options.portable !== false && bytes !== undefined && bytes <= limit / 2 && limit > 0
    const stored = cacheable && await storeOutputs(cache, directory, root, {input, output, paths: [...completed], bytes}, limit, unchanged)
    if (bytes !== undefined) await remember({input, output, paths: [...completed], bytes})
    const result = {reused: false, elapsedMs: Date.now() - started, input, output,
      cacheBytes: stored ? bytes : 0, cacheReadMs, cacheWriteMs: Date.now() - writing}
    console.log(JSON.stringify({build: options.name, ...result})); return result
  } finally {
    try {releaseInput?.()} finally {try {memo.close()} finally {release()}}
  }
}
