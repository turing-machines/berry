import {createHash, randomUUID} from 'node:crypto'
import {chmod, lstat, mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile} from 'node:fs/promises'
import {dirname, join, relative, resolve, sep} from 'node:path'
import {isDigest} from '../runtime/memory/reference.ts'
import {decodeCanonicalTarGz, encodeCanonicalTarGz, type ArchiveEntry, type ArchiveLimits} from '../adapters/files/archive.ts'
import type {Logger} from '../utils/log.ts'
import {conventionalEntrypoints, defaultArchivePath, evaluationDirectory, isStoredDependencySpec, manifestFilename, manifestForSingleFile, parsePackageManifest, readPackageManifest, type PackageManifest} from './package-manifest.ts'
import {packageLimits} from './package-limits.ts'

export type {ArchiveEntry}
export type PackageStoreLimits = ArchiveLimits

export type PackageRef =
  | Readonly<{kind: 'dir'; path: string}>
  | Readonly<{kind: 'digest'; sha256: string}>

export type OpenedPackage = Readonly<{
  ref: PackageRef
  manifest: PackageManifest
  rootDir: string
}>

export type PackedPackage = Readonly<{
  entries: readonly ArchiveEntry[]
  bytes: Uint8Array
  sha256: string
  manifest: PackageManifest
  rootDir: string
}>

export interface PackageLoader {
  open(ref: PackageRef, signal?: AbortSignal): Promise<OpenedPackage>
}

const defaultExcludedNames = new Set(['.git', '.berry', '.tmp', '.DS_Store', 'node_modules', '__pycache__', '.venv'])

function isExcludedSegment(segment: string): boolean {
  if (defaultExcludedNames.has(segment)) return true
  if (segment === '.env' || segment.startsWith('.env.')) return true
  if (segment.endsWith('.bundle')) return true
  return false
}

function sha256Of(bytes: Uint8Array): string {
  return 'sha256:' + createHash('sha256').update(bytes).digest('hex')
}

function digestHex(sha256: string): string {
  if (!isDigest(sha256)) throw new Error(`Invalid package digest: ${sha256}`)
  return sha256.slice('sha256:'.length)
}

export {encodeCanonicalTarGz, decodeCanonicalTarGz}

async function readIgnoreRules(rootDir: string): Promise<readonly string[]> {
  try {
    const text = await readFile(join(rootDir, '.berryignore'), 'utf8')
    return text.split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('#'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

function matchesIgnore(relPath: string, rules: readonly string[]): boolean {
  for (const rule of rules) {
    const clean = rule.replace(/^\/+/, '').replace(/\/+$/, '')
    if (!clean) continue
    if (relPath === clean || relPath.startsWith(clean + '/')) return true
    if (clean.startsWith('*.') && relPath.endsWith(clean.slice(1))) return true
  }
  return false
}

async function collectDirectoryEntries(rootDir: string, limits: PackageStoreLimits, signal?: AbortSignal): Promise<readonly ArchiveEntry[]> {
  const realRoot = await realpath(rootDir)
  const ignoreRules = await readIgnoreRules(realRoot)
  let output = defaultArchivePath(realRoot, {})
  const entries: ArchiveEntry[] = []
  let totalBytes = 0

  async function walk(currentDir: string): Promise<void> {
    signal?.throwIfAborted()
    const items = await readdir(currentDir, {withFileTypes: true})
    items.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const item of items) {
      signal?.throwIfAborted()
      if (isExcludedSegment(item.name) || currentDir === realRoot && item.name === evaluationDirectory) continue
      const fullPath = join(currentDir, item.name)
      if (fullPath === output) continue
      const rel = relative(realRoot, fullPath).split(sep).join('/')
      if (matchesIgnore(rel, ignoreRules)) continue
      const info = await lstat(fullPath)
      if (info.isSymbolicLink()) {
        throw new Error(`Symbolic links are not allowed in Berry packages: ${rel}`)
      }
      if (info.isDirectory()) {
        await walk(fullPath)
        continue
      }
      if (!info.isFile()) continue
      if (entries.length >= limits.maxFiles) throw new Error(`Package exceeds file count limit (${limits.maxFiles})`)
      if (info.size > limits.maxFileBytes) throw new Error(`Package file exceeds byte limit: ${rel}`)
      totalBytes += info.size
      if (totalBytes > limits.maxUnpackedBytes) throw new Error(`Package exceeds unpacked byte limit (${limits.maxUnpackedBytes})`)
      const bytes = await readFile(fullPath)
      if (rel === manifestFilename) output = defaultArchivePath(realRoot, manifestFromBytes(bytes, false))
      entries.push(Object.freeze({path: rel, bytes, executable: (info.mode & 0o111) !== 0}))
    }
  }

  await walk(realRoot)
  return entries
}

async function makeTreeWritable(dir: string): Promise<void> {
  try {
    await chmod(dir, 0o700)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw error
  }
  const items = await readdir(dir, {withFileTypes: true})
  for (const item of items) {
    const full = join(dir, item.name)
    if (item.isDirectory()) await makeTreeWritable(full)
    else await chmod(full, 0o600).catch(() => {})
  }
}

async function makeTreeReadOnly(dir: string): Promise<void> {
  const items = await readdir(dir, {withFileTypes: true})
  for (const item of items) {
    const full = join(dir, item.name)
    if (item.isDirectory()) {
      await makeTreeReadOnly(full)
      await chmod(full, 0o755)
    } else {
      const info = await stat(full)
      await chmod(full, (info.mode & 0o111) !== 0 ? 0o555 : 0o444)
    }
  }
  await chmod(dir, 0o755)
}

function manifestFromBytes(bytes: Uint8Array, stored: boolean): PackageManifest {
  let parsed: unknown
  try {parsed = JSON.parse(Buffer.from(bytes).toString('utf8'))}
  catch (cause) {throw new Error('Invalid JSON in ' + manifestFilename, {cause})}
  return parsePackageManifest(parsed, stored ? {stored: true} : undefined)
}

function validateManifestInEntries(entries: readonly ArchiveEntry[], stored: boolean): PackageManifest {
  const manifestEntry = entries.find(entry => entry.path === manifestFilename)
  if (manifestEntry) return manifestFromBytes(manifestEntry.bytes, stored)
  for (const fallback of conventionalEntrypoints) {
    if (entries.some(entry => entry.path === fallback)) return Object.freeze({main: fallback})
  }
  throw new Error(`Package archive is missing ${manifestFilename} or a conventional entrypoint.`)
}

export class PackageStore implements PackageLoader {
  readonly #dir: string
  readonly #blobsDir: string
  readonly #unpackedDir: string
  readonly #opened = new Map<string, OpenedPackage>()
  readonly #limits: PackageStoreLimits
  readonly #directories: boolean
  readonly #log: Logger | undefined

  constructor(dir: string, limits: ArchiveLimits = packageLimits, log?: Logger, directories = true) {
    this.#directories = directories
    this.#dir = resolve(dir)
    this.#blobsDir = join(this.#dir, 'blobs')
    this.#unpackedDir = join(this.#dir, 'unpacked')
    this.#limits = Object.freeze({...limits})
    this.#log = log?.scope('package-store')
  }

  get directory(): string {return this.#dir}
  get limits(): PackageStoreLimits {return this.#limits}

  #blobPath(sha256: string): string {return join(this.#blobsDir, digestHex(sha256) + '.tgz')}
  #unpackedPath(sha256: string): string {return join(this.#unpackedDir, digestHex(sha256))}

  // Single SSOT for canonical closure packing: resolves local directory
  // dependencies depth-first into exact sha256 digests inside each packed
  // archive's berry.json so stored packages never retain filesystem paths.
  async packClosure(dir: string, signal?: AbortSignal): Promise<readonly PackedPackage[]> {
    signal?.throwIfAborted()
    const packed = new Map<string, PackedPackage>()
    const visiting = new Set<string>()
    const seenDigests = new Set<string>()
    const ordered: PackedPackage[] = []

    const visit = async (currentDir: string): Promise<PackedPackage> => {
      signal?.throwIfAborted()
      const realRoot = await realpath(currentDir)
      const cached = packed.get(realRoot)
      if (cached) return cached
      if (visiting.has(realRoot)) throw new Error(`Circular package dependency detected at ${realRoot}`)
      visiting.add(realRoot)
      try {
        const entries = await collectDirectoryEntries(realRoot, this.#limits, signal)
        const manifest = validateManifestInEntries(entries, false)
        let finalEntries = entries
        let finalManifest = manifest

        if (manifest.dependencies) {
          let rewritten = false
          const resolved: Record<string, string> = {}
          for (const depName of Object.keys(manifest.dependencies).sort()) {
            const spec = manifest.dependencies[depName]!
            if (isStoredDependencySpec(spec)) {
              resolved[depName] = spec
            } else {
              const depPath = resolve(realRoot, spec)
              let isDir = false
              try {isDir = (await stat(depPath)).isDirectory()} catch {}
              if (!isDir) throw new Error(`Dependency package "${depName}" not found at "${spec}" (from ${realRoot}).`)
              const depPkg = await visit(depPath)
              resolved[depName] = depPkg.sha256
              rewritten = true
            }
          }
          if (rewritten) {
            Object.freeze(resolved)
            finalManifest = Object.freeze({...manifest, dependencies: resolved})
            const manifestBytes = Buffer.from(JSON.stringify(finalManifest, null, 2) + '\n', 'utf8')
            finalEntries = entries.map(entry =>
              entry.path === manifestFilename ? Object.freeze({...entry, bytes: manifestBytes}) : entry)
          }
        }

        const bytes = encodeCanonicalTarGz(finalEntries, this.#limits)
        const sha256 = sha256Of(bytes)
        const result: PackedPackage = Object.freeze({bytes, sha256, manifest: finalManifest, rootDir: realRoot, entries: finalEntries})
        packed.set(realRoot, result)
        if (!seenDigests.has(sha256)) {
          seenDigests.add(sha256)
          ordered.push(result)
        }
        return result
      } finally {
        visiting.delete(realRoot)
      }
    }

    const root = await visit(dir)
    if (ordered.at(-1)?.sha256 !== root.sha256) ordered.push(root)
    return ordered
  }

  async packDirectory(dir: string, signal?: AbortSignal): Promise<Readonly<{bytes: Uint8Array; sha256: string; manifest: PackageManifest}>> {
    const root = (await this.packClosure(dir, signal)).at(-1)!
    return Object.freeze({bytes: root.bytes, sha256: root.sha256, manifest: root.manifest})
  }

  async #storeArchive(bytes: Uint8Array, entries: readonly ArchiveEntry[], manifest: PackageManifest, signal?: AbortSignal): Promise<Readonly<{sha256: string; manifest: PackageManifest}>> {
    const sha256 = sha256Of(bytes)
    signal?.throwIfAborted()
    await mkdir(this.#blobsDir, {recursive: true, mode: 0o700})
    await mkdir(this.#unpackedDir, {recursive: true, mode: 0o700})

    const blobPath = this.#blobPath(sha256)
    try {
      const existing = await readFile(blobPath)
      if (sha256Of(existing) !== sha256) throw new Error(`Corrupted stored package blob: ${sha256}`)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      const tmpBlob = join(this.#blobsDir, `.tmp-${randomUUID()}`)
      await writeFile(tmpBlob, bytes, {mode: 0o444})
      try {await rename(tmpBlob, blobPath)}
      catch (renameError) {
        await rm(tmpBlob, {force: true}).catch(() => {})
        throw renameError
      }
    }

    await this.#ensureUnpacked(sha256, entries, signal)
    this.#log?.emit('debug', 'package.stored', {valueId: sha256, count: entries.length})
    return Object.freeze({sha256, manifest})
  }

  async put(source: string | Uint8Array, signal?: AbortSignal): Promise<Readonly<{sha256: string; manifest: PackageManifest}>> {
    signal?.throwIfAborted()
    if (typeof source === 'string') {
      if (!this.#directories) throw new Error('Supply an archive or a retained package digest')
      const info = await stat(source)
      if (info.isDirectory()) {
        const closure = await this.packClosure(source, signal)
        let root!: Readonly<{sha256: string; manifest: PackageManifest}>
        for (const item of closure) {
          root = await this.#storeArchive(item.bytes, item.entries, item.manifest, signal)
        }
        return root
      }
      if (info.isFile()) {
        const bytes = await readFile(source)
        const entries = decodeCanonicalTarGz(bytes, this.#limits)
        const manifest = validateManifestInEntries(entries, true)
        return this.#storeArchive(bytes, entries, manifest, signal)
      }
      throw new Error(`Unsupported package source: ${source}`)
    }
    const entries = decodeCanonicalTarGz(source, this.#limits)
    const manifest = validateManifestInEntries(entries, true)
    return this.#storeArchive(source, entries, manifest, signal)
  }

  async #ensureUnpacked(sha256: string, entries: readonly ArchiveEntry[], signal?: AbortSignal): Promise<string> {
    const target = this.#unpackedPath(sha256)
    try {
      if ((await stat(target)).isDirectory()) return target
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    const tmpDir = join(this.#unpackedDir, `.tmp-${randomUUID()}`)
    await mkdir(tmpDir, {recursive: true, mode: 0o700})
    try {
      for (const entry of entries) {
        signal?.throwIfAborted()
        const dest = join(tmpDir, ...entry.path.split('/'))
        await mkdir(dirname(dest), {recursive: true, mode: 0o700})
        await writeFile(dest, entry.bytes, {mode: entry.executable ? 0o755 : 0o644})
      }
      await makeTreeReadOnly(tmpDir)
      try {
        await rename(tmpDir, target)
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code === 'EEXIST' || code === 'ENOTEMPTY') {
          await makeTreeWritable(tmpDir).catch(() => {})
          await rm(tmpDir, {recursive: true, force: true}).catch(() => {})
          return target
        }
        throw error
      }
      return target
    } catch (error) {
      await makeTreeWritable(tmpDir).catch(() => {})
      await rm(tmpDir, {recursive: true, force: true}).catch(() => {})
      throw error
    }
  }

  async verify(sha256: string, signal?: AbortSignal): Promise<PackageManifest | false> {
    signal?.throwIfAborted()
    const blobPath = this.#blobPath(sha256)
    let bytes: Uint8Array
    try {
      bytes = await readFile(blobPath)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
      throw error
    }
    if (sha256Of(bytes) !== sha256) return false
    const entries = decodeCanonicalTarGz(bytes, this.#limits)
    const manifest = validateManifestInEntries(entries, true)
    const unpacked = this.#unpackedPath(sha256)
    try {
      if (!(await stat(unpacked)).isDirectory()) return manifest
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return manifest
      throw error
    }
    for (const entry of entries) {
      signal?.throwIfAborted()
      const filePath = join(unpacked, ...entry.path.split('/'))
      let diskBytes: Uint8Array
      try {diskBytes = await readFile(filePath)}
      catch {return false}
      if (diskBytes.byteLength !== entry.bytes.byteLength || sha256Of(diskBytes) !== sha256Of(entry.bytes)) {
        return false
      }
    }
    return manifest
  }

  async readArchive(sha256: string, signal?: AbortSignal): Promise<Uint8Array> {
    signal?.throwIfAborted()
    const bytes = await readFile(this.#blobPath(sha256))
    if (sha256Of(bytes) !== sha256) throw new Error(`Package integrity failure: ${sha256}`)
    return bytes
  }

  async open(ref: PackageRef, signal?: AbortSignal): Promise<OpenedPackage> {
    signal?.throwIfAborted()
    if (ref.kind === 'dir') {
      const target = resolve(ref.path)
      if (!this.#directories && (!target.startsWith(this.#unpackedDir + sep) || !(await realpath(target)).startsWith(this.#unpackedDir + sep))) throw new Error('Package directory is outside this runtime store')
      const info = await stat(target)
      if (info.isFile()) {
        const single = manifestForSingleFile(target)
        return Object.freeze({ref: Object.freeze({kind: 'dir', path: single.rootDir}), manifest: single.manifest, rootDir: single.rootDir})
      }
      if (!info.isDirectory()) throw new Error(`Package path is neither a directory nor a file: ${ref.path}`)
      const rootDir = await realpath(target)
      const manifest = await readPackageManifest(rootDir)
      return Object.freeze({ref: Object.freeze({kind: 'dir', path: rootDir}), manifest, rootDir})
    }

    const cached = this.#opened.get(ref.sha256)
    if (cached) return cached
    const bytes = await this.readArchive(ref.sha256, signal)
    const entries = decodeCanonicalTarGz(bytes, this.#limits)
    const manifest = validateManifestInEntries(entries, true)
    const rootDir = await this.#ensureUnpacked(ref.sha256, entries, signal)
    const opened = Object.freeze({ref: Object.freeze({kind: 'digest', sha256: ref.sha256}), manifest, rootDir})
    this.#opened.set(ref.sha256, opened)
    return opened
  }

  async listDigests(): Promise<readonly string[]> {
    let items: string[]
    try {items = await readdir(this.#blobsDir)}
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
    const digests: string[] = []
    for (const item of items) {
      if (!item.endsWith('.tgz')) continue
      const candidate = 'sha256:' + item.slice(0, -4)
      if (isDigest(candidate)) digests.push(candidate)
    }
    return digests.sort()
  }

  async delete(sha256: string): Promise<boolean> {
    this.#opened.delete(sha256)
    const blobPath = this.#blobPath(sha256)
    const unpackedPath = this.#unpackedPath(sha256)
    let existed = false
    try {
      await stat(blobPath)
      existed = true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    await makeTreeWritable(unpackedPath).catch(() => {})
    await rm(unpackedPath, {recursive: true, force: true})
    await chmod(blobPath, 0o600).catch(() => {})
    await rm(blobPath, {force: true})
    if (existed) this.#log?.emit('debug', 'package.deleted', {valueId: sha256})
    return existed
  }
}
