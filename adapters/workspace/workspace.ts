import {fileByteLimit} from '../../runtime/memory/file.ts'
import {valuePageBytes} from '../../runtime/memory/value.ts'
import {interrupted} from '../../utils/promise.ts'
import { compare } from '../../utils/string.ts'
import {createUtf8Decoder, decodeUtf8} from '../../utils/utf8.ts'
import {isUtf8} from 'node:buffer'
import { constants, realpathSync, statSync, watch } from 'node:fs'
import { lstat, open, opendir, readdir, mkdtemp, mkdir, link, rename, rm, unlink, rmdir } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import {Content} from '../../runtime/memory/content.ts'
import {Resource} from '../resource.ts'
import {directoryName} from '../../utils/directory-name.ts'
import type {FileReader} from '../../utils/file-reader.ts'
import {fileDigest, fileVersion, fileVersionFromDigest, fileVersionFromHex, fileVersionOf, isFileVersion} from './file-version.ts'

import {WorkspaceDisk} from './disk.ts'
import {syncDirectory} from '../files/directory-sync.ts'
import {FileBusy, replaceFile} from '../files/replace.ts'
import {fileIdentity, fileReadFailure, openFile} from '../files/reader.ts'
import {Refusal} from '../refusal.ts'
import {applyFileHunks, parsePatch, PatchError, resolveHunkMatch, type HunkLocation, type PatchHunk} from '../../utils/workspace-patch.ts'

export const workspacePath = {type: 'string', description: 'Workspace-relative or in-root absolute path ("." for root).'} as const

const ignoredDirs = new Set([
  '.git', '.hg', '.svn', 'node_modules', '__pycache__', '.venv', 'venv',
  '.build-cache', '.node-compile-cache', '.tmp', '.cache', '.next', '.nuxt', '.turbo', '.parcel-cache', '.pytest_cache', '.mypy_cache', '.ruff_cache',
])

export class WorkspaceBoundary extends Refusal {}

async function readVersioned(file: FileReader, signal: AbortSignal) {
  const content = Buffer.alloc(file.size)
  let offset = 0
  const version = await fileVersion(file, signal, chunk => {
    content.set(chunk, offset)
    offset += chunk.length
  })
  return {content, version}
}

function workspaceText(...input: [Uint8Array] | [Uint8Array | undefined, TextDecoder]): string {
  if (input[0]?.includes(0)) throw new Refusal('Binary files are not supported')
  try {return input.length === 1 ? decodeUtf8(input[0]) : input[1].decode(input[0], {stream: input[0] !== undefined})}
  catch {throw new Refusal('File is not valid UTF-8')}
}

export type PatchedFile = Readonly<{path: string; version: string; bytes: number; hunks: readonly HunkLocation[]}>
export type PatchResult = Readonly<{files: readonly PatchedFile[]}>

// Filesystem capture and publication retain the same contract when a Computer
// carries them across a host boundary. The transport cannot replace this
// receipt with a pathname and make its callers reconstruct publication facts.
export interface WorkspaceFiles {
  readonly version: string
  file(path: string, signal: AbortSignal): Promise<FileReader>
  restoreFile(path: string, source: AsyncIterable<Uint8Array>, expected: Readonly<{bytes: number; sha256: string}>, signal: AbortSignal,
    version?: string): Promise<Readonly<{path: string; bytes: number; version: string}>>
}
export type SessionWorkspace = (session: string, signal: AbortSignal) => Promise<Workspace>

export type TreeEntry = Readonly<{stamp: string; mode: number; size: number | null}>

type Observed = Readonly<{version: string; bytes: number; mode: number}>

// A file's size refuses no operation here: a call bounds only what it carries,
// the window it returns or the text it is given. Files stream. A version is the
// digest of the bytes as they pass, a window holds only its own lines, an edit
// is a streamed pass per replacement, and a replacement is staged and renamed.
export class Workspace extends Resource implements WorkspaceFiles {
  static readonly interface = Object.freeze({name: 'berry.workspace', version: 1})
  readonly interfaces = Object.freeze([Workspace.interface])
  static readonly transfers = Object.freeze({upload: 'uploads', download: 'downloads'})

  // A selected destination is authoritative. Only an omitted destination uses
  // a transfer folder; untrusted display metadata must remain one portable name.
  static destination(kind: keyof typeof Workspace.transfers, filename: string, path?: string, version?: string): string {
    if (path !== undefined) return path
    if (version !== undefined) throw new Refusal('Replacing a file requires an explicit destination path')
    try {directoryName(filename)}
    catch {throw new Refusal('This filename needs an explicit destination with a valid file name')}
    return Workspace.transfers[kind] + '/' + filename
  }

  readonly root: string
  readonly version: string
  readonly maxBytes = valuePageBytes
  readonly #inode: string
  readonly #location: string
  #scopeRoot: string | undefined
  #scopePath = ''
  readonly #disk: WorkspaceDisk | undefined
  readonly #writes: {pending: Promise<void>; active: Set<Promise<unknown>>; staging: Map<string, {dev: number; ino: number}>}

  constructor(root: string, capacityMB?: number, identity?: string, owner?: Workspace) {
    if (identity !== undefined && (identity.length !== 71 || !/^sha256:[a-f0-9]{64}$/.test(identity))) throw new Error('Workspace identity must be an explicit host scope digest')
    const location = resolve(root)
    let directory: string, stat
    try {directory = realpathSync(root); stat = statSync(directory)} catch (error) {fileReadFailure(error)}
    if (!stat.isDirectory()) throw new Error('Workspace must be an existing directory')
    if (owner) owner.#resolve(directory)
    const inode = `${stat.dev}:${stat.ino}`
    const selected = identity === undefined ? {root: directory, identity: inode} : {scope: identity}
    super({package: 'workspace', id: 'files', identity: identity ?? new Content(selected, 32768).ref})
    this.#location = location
    this.root = directory
    this.#inode = inode
    this.#scopeRoot = identity
    // Selecting a folder changes addressing, not publication or volume
    // ownership. Agent writes and a UI's selected folder must serialize at
    // the same owner, including the final version check and rename.
    this.#writes = owner ? owner.#writes : {pending: Promise.resolve(), active: new Set(), staging: new Map()}
    this.#disk = owner ? owner.#disk : capacityMB === undefined ? undefined : new WorkspaceDisk(this.root, capacityMB)
    // A supplied volume scope owns capability identity. Its current mount and
    // inode only fence local access; moving that volume does not change grants.
    this.version = new Content({implementation: identity === undefined ? 1 : 2, ...selected, maxBytes: this.maxBytes,
      paths: ['relative', 'absolute'], ...(this.#disk ? {capacityBytes: this.#disk.bytes} : {})}, 32768).ref
  }

  #resolve(path: string): string {
    if (typeof path !== 'string' || !path) throw new Refusal('Expected a nonempty workspace path; use "." for the workspace root')
    if (path.includes('\0')) throw new Refusal('Workspace path must not contain NUL bytes')
    // macOS exposes /var and /tmp through system links. Accept absolute paths
    // under the configured root spelling while retaining the physical boundary.
    // Links inside the workspace still go through the ordinary lstat refusal.
    const supplied = isAbsolute(path) ? relative(this.#location, path) : undefined
    const within = supplied !== undefined && supplied !== '..' && !supplied.startsWith(`..${sep}`) && !isAbsolute(supplied)
    const target = resolve(this.root, within ? supplied! : path), rel = relative(this.root, target)
    if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new WorkspaceBoundary(`Path leaves the workspace: ${this.root}`)
    return target
  }

  async path(path: string, absent = false): Promise<string> {
    this.#disk?.observe()
    const target = this.#resolve(path), rel = relative(this.root, target)
    for (const staging of this.#writes.staging.keys()) if (target === staging || target.startsWith(staging + sep))
      throw new Refusal('Path belongs to an unfinished workspace publication')
    const root = await lstat(this.root)
    if (!root.isDirectory() || `${root.dev}:${root.ino}` !== this.#inode) throw new Refusal('Workspace root has changed')
    const parts = rel ? rel.split(sep) : []
    let current = this.root
    for (const [index, part] of parts.entries()) {
      current = join(current, part)
      const stat = await lstat(current).catch(error => {
        if (absent && index === parts.length - 1 && error.code === 'ENOENT') return undefined
        if (error.code === 'ENOENT') throw new Refusal(`Path does not exist: ${JSON.stringify(relative(this.root, current))}. Paths are relative to workspace root ${JSON.stringify(this.root)}; use "." to access that root.`)
        throw error
      })
      if (stat && (stat.isSymbolicLink() || !(stat.isDirectory() || stat.isFile()))) throw new Refusal('Links and special files are not supported')
      if (stat && this.#disk && stat.dev !== root.dev) throw new Refusal('Path leaves the bounded workspace filesystem')
      if (stat && index < parts.length - 1 && !stat.isDirectory()) throw new Refusal('Parent is not a directory')
    }
    return target
  }

  async directory(path = '.'): Promise<string> {
    const target = await this.path(path === '' ? '.' : path)
    if (!(await lstat(target)).isDirectory()) throw new Refusal('Expected a directory')
    return target
  }

  async select(path: string): Promise<Workspace> {
    const directory = await this.directory(path)
    const child = relative(this.root, directory).split(sep).join('/')
    if (!child) return this
    const pathInScope = this.#scopePath ? this.#scopePath + '/' + child : child
    const scope = this.#scopeRoot === undefined ? undefined : new Content({workspace: this.#scopeRoot, directory: pathInScope}, 32768).ref
    const selected = new Workspace(directory, undefined, scope, this)
    selected.#scopeRoot = this.#scopeRoot; selected.#scopePath = pathInScope
    if (selected.root !== directory || await this.directory(path) !== directory) throw new Refusal('Project directory changed during selection')
    return selected
  }

  // An opaque application name selects a directory inside this volume. The
  // volume keeps its publication queue and quota; names neither copy files nor
  // grant access to their siblings. Provisioning is idempotent across restarts.
  async namespace(name: string, signal: AbortSignal): Promise<Workspace> {
    if (!name) throw new Refusal('A workspace namespace requires a name')
    const path = '.namespaces/' + new Content(name, 32768).ref.slice(7)
    await this.createDirectory(path, signal)
    signal.throwIfAborted()
    return this.select(path)
  }

  async *#entries(directory: string, signal: AbortSignal) {
    for await (const entry of await opendir(directory).catch(fileReadFailure)) {
      signal.throwIfAborted()
      if (this.#writes.staging.size && await this.#staged(join(directory, entry.name))) continue
      yield entry
    }
  }

  async list(path: string, limit: number, signal: AbortSignal, offset = 0, withFileSizes = false) {
    if (path === '') path = '.'
    const directory = await this.directory(path)
    const entries: {name: string; type: string; bytes?: number}[] = []
    let seen = 0, next: number | null = null
    for await (const entry of this.#entries(directory, signal)) {
      if (seen++ < offset) continue
      if (entries.length === limit) {
        next = seen - 1
        break
      }
      const info = withFileSizes && entry.isFile() ? await lstat(join(directory, entry.name)).catch(error => {
        if (error.code === 'ENOENT') return
        if (error.code === 'EACCES' || error.code === 'EPERM') return entry
        throw error
      }) : entry
      if (!info) continue
      const type = info.isDirectory() ? 'directory' : info.isFile() ? 'file' : info.isSymbolicLink() ? 'symlink' : 'special'
      entries.push({name: entry.name, type, ...(type === 'file' && 'size' in info && {bytes: info.size})})
    }
    entries.sort((a, b) => compare(a.name, b.name))
    return { path, entries, next, ...(this.#disk ? {disk: this.#disk.observe()} : {}) }
  }

  // Visit the requested folder before any subtree can exhaust the page.
  async *#searchEntries(folder: string, directory: string, signal: AbortSignal) {
    const directories: {child: string; full: string}[] = []
    for await (const entry of this.#entries(directory, signal)) {
      if (!entry.isDirectory() && !entry.isFile()) continue
      const child = folder ? folder + '/' + entry.name : entry.name
      const full = join(directory, entry.name)
      if (entry.isDirectory() && !ignoredDirs.has(entry.name)) directories.push({child, full})
      yield {child, full, descend: false, file: entry.isFile()}
    }
    for (const item of directories) yield {...item, descend: true, file: false}
  }

  async search(path: string, query: string, mode: 'path' | 'content', limit: number, signal: AbortSignal, cursor?: string, regex = false) {
    signal.throwIfAborted()
    let pattern: RegExp | undefined
    let textPattern: RegExp | undefined
    if (regex) {
      try {
        pattern = new RegExp(query, 'u')
        if (!query.includes('(?<')) textPattern = new RegExp(query, 'mu')
      } catch (error) {
        throw new Refusal('Invalid regular expression: ' + (error instanceof Error ? error.message : String(error)))
      }
    }
    const target = await this.path(path || '.')
    const rootStat = await lstat(this.root)
    if (!rootStat.isDirectory() || `${rootStat.dev}:${rootStat.ino}` !== this.#inode) throw new Refusal('Workspace root has changed')
    const rootDev = rootStat.dev
    const root = relative(this.root, target).split(sep).join('/')
    const page = (offsets: readonly number[]) => {
      const key = createHash('sha256').update(JSON.stringify([this.version, root, mode, query, regex, offsets])).digest('hex')
      return offsets.join('.') + '-' + key.slice(0, 16)
    }
    const resume = cursor?.split('-')[0]!.split('.').map(Number) ?? []
    if (cursor !== undefined && (!resume.every(n => Number.isSafeInteger(n) && n >= 0) || page(resume) !== cursor))
      throw new Refusal('Invalid search cursor. Keep path, mode, query and regex unchanged or start without a cursor.')

    const matches: {path: string; line?: number; text?: string}[] = []
    let remaining = 10000, bytes = 32 * this.maxBytes, skipped = 0
    let version: string | undefined
    const literalBranches = regex && !/[\\^$.*+?()[\]{}]/.test(query) ? query.split('|') : undefined
    const needles = !regex ? [Buffer.from(query)]
      : literalBranches && literalBranches.every(branch => branch.length > 0)
        ? literalBranches.map(branch => Buffer.from(branch))
        : undefined
    const pool: Buffer[] = []
    const checkUnstaged = (full: string) => {
      for (const staging of this.#writes.staging.keys()) {
        if (full === staging || full.startsWith(staging + sep)) throw new Refusal('Path belongs to an unfinished workspace publication')
      }
    }
    const read = async (child: string, full: string, slot: number): Promise<{size: number; skipped?: true; text?: string}> => {
      if (child === root) {
        const file = await openFile(await this.path(child), signal)
        try {
          if (file.size > this.maxBytes) return {size: 0, skipped: true}
          if (file.size > bytes) return {size: file.size}
          const observed = await readVersioned(file, signal)
          const data = observed.content
          if (data.includes(0) || !isUtf8(data)) return {size: file.size, skipped: true}
          version = observed.version
          if (needles && !needles.some(needle => data.includes(needle))) return {size: file.size}
          const text = decodeUtf8(data)
          if (textPattern && !needles && !textPattern.test(text)) return {size: file.size}
          return {size: file.size, text}
        } finally {await file.close()}
      }
      signal.throwIfAborted()
      this.#disk?.observe()
      if (this.#writes.staging.size) checkUnstaged(full)
      const handle = await open(full, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(error => {
        const code = (error as NodeJS.ErrnoException | undefined)?.code
        if (code === 'ELOOP' || code === 'ENXIO') throw new Refusal('Links and special files are not supported')
        if (code === 'EISDIR') throw new Refusal('Expected a regular file')
        fileReadFailure(error)
      })
      try {
        const stat = await handle.stat()
        if (!stat.isFile()) return {size: 0, skipped: true}
        if (this.#disk && stat.dev !== rootDev) throw new Refusal('Path leaves the bounded workspace filesystem')
        const size = stat.size
        if (size > this.maxBytes) return {size: 0, skipped: true}
        if (size > bytes) return {size}
        if (size === 0) return {size: 0}
        let buffer = pool[slot]
        if (!buffer || buffer.length < size) {
          let capacity = buffer?.length || 16384
          while (capacity < size) capacity = Math.min(this.maxBytes, capacity * 2)
          buffer = pool[slot] = Buffer.allocUnsafe(capacity)
        }
        let at = 0
        while (at < size) {
          signal.throwIfAborted()
          const {bytesRead} = await handle.read(buffer, at, size - at, at)
          if (!bytesRead) break
          at += bytesRead
        }
        const data = buffer.subarray(0, at)
        if (data.includes(0) || !isUtf8(data)) return {size: at, skipped: true}
        if (needles && !needles.some(needle => data.includes(needle))) return {size: at}
        const text = decodeUtf8(data)
        if (textPattern && !needles && !textPattern.test(text)) return {size: at}
        return {size: at, text}
      } finally {await handle.close()}
    }

    // Reserve room for the worst case before starting parallel reads. Only
    // consume results in traversal order, including skips and page boundaries.
    type Entry = {child: string; full: string; at: number; line: number}
    const scan = async (batch: Entry[]) => {
      const results = await Promise.allSettled(batch.map(({child, full}, slot) => read(child, full, slot)))
      signal.throwIfAborted()
      for (const [i, result] of results.entries()) {
        const {child, at, line} = batch[i]!
        if (matches.length === limit) return [at]
        if (result.status === 'rejected') {
          if (!(result.reason instanceof Refusal)) throw result.reason
          skipped++
          continue
        }
        const {size, text} = result.value
        if (size > bytes) return [at, line]
        bytes -= size
        if (result.value.skipped) skipped++
        if (!text) continue
        let start = 0, index = 0
        while (start < text.length) {
          const end = text.indexOf('\n', start)
          const value = text.slice(start, end < 0 ? text.length : end)
          let found = -1, length = query.length
          if (index++ >= line) {
            if (pattern) {
              const hit = pattern.exec(value)
              if (hit) {found = hit.index; length = hit[0].length}
            } else found = value.indexOf(query)
          }
          if (found >= 0) {
            if (matches.length === limit) return [at, index - 1]
            matches.push({path: child, line: index, text: value.slice(Math.max(0, found - 80), found + Math.min(length, 240) + 80)})
          }
          if (end < 0) break
          start = end + 1
        }
      }
      return null
    }

    const childDirectory = async (full: string) => {
      this.#disk?.observe()
      if (this.#writes.staging.size) checkUnstaged(full)
      const stat = await lstat(full).catch(fileReadFailure)
      if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Refusal('Links and special files are not supported')
      if (this.#disk && stat.dev !== rootDev) throw new Refusal('Path leaves the bounded workspace filesystem')
      return full
    }

    // Resume ancestors cost no page budget. Never accept a path from the cursor.
    const visit = async (folder: string, directory: string, offsets: readonly number[]): Promise<number[] | null> => {
      const offset = offsets[0] ?? 0
      let index = 0
      const batch: Entry[] = []
      for await (const {child, full, descend, file} of this.#searchEntries(folder, directory, signal)) {
        const at = index++
        if (at < offset) continue
        const inside = at === offset && offsets.length > 1
        if (batch.length && (!file || !remaining || batch.length >= Math.min(32, Math.floor(bytes / this.maxBytes)))) {
          const next = await scan(batch)
          if (next) return next
          batch.length = 0
        }
        if (!inside) {
          if (!remaining || matches.length === limit) return [at]
          remaining--
        }
        if (descend) {
          try {
            const next = await visit(child, await childDirectory(full), inside ? offsets.slice(1) : [])
            if (next) return [at, ...next]
          } catch (error) {
            signal.throwIfAborted()
            if (!(error instanceof Refusal)) throw error
            skipped++
          }
        } else if (mode === 'path') {
          if (pattern ? pattern.test(child) : child.includes(query)) matches.push({path: child})
        } else if (file) batch.push({child, full, at, line: inside ? offsets[1]! : 0})
      }
      return batch.length ? scan(batch) : null
    }
    let next = null
    if ((await lstat(target)).isDirectory()) next = await visit(root, target, resume)
    else if (mode === 'content') next = (await scan([{child: root, full: target, at: 0, line: resume[0] ?? 0}]))?.slice(1) ?? null
    else if (pattern ? pattern.test(root) : root.includes(query)) matches.push({path: root})
    return {matches, skipped, next: next && page(next), ...(version && {version})}
  }

  // Observations carry paths, not copies of file state. A slow reader gets one
  // root invalidation; cancellation releases the native watcher immediately.
  async *changes(signal: AbortSignal, recursive: boolean): AsyncIterable<readonly string[]> {
    signal.throwIfAborted()
    await this.directory('.')
    signal.throwIfAborted()
    let pending = new Set(['.']), failure: unknown, wake: (() => void) | undefined
    const watcher = watch(this.root, {recursive, persistent: false}, (_event, file) => {
      if (!file || pending.size >= 256) pending = new Set(['.'])
      else if (!pending.has('.')) pending.add(file.split(sep).join('/'))
      wake?.()
    })
    watcher.on('error', error => {failure = error; wake?.()})
    const abort = () => wake?.()
    signal.addEventListener('abort', abort, {once: true})
    try {
      for (;;) {
        signal.throwIfAborted()
        if (failure) throw failure
        if (!pending.size) {await new Promise<void>(resolve => {wake = resolve}); continue}
        const changes = [...pending]
        pending = new Set()
        yield changes
      }
    } finally {watcher.close(); signal.removeEventListener('abort', abort)}
  }

  async bytes(path: string, signal: AbortSignal, maxBytes = this.maxBytes) {
    const file = await this.file(path, signal)
    try {
      if (file.size > maxBytes) throw new Refusal(`Expected a regular file of at most ${maxBytes / 1048576} MiB (${maxBytes} bytes)`)
      return {...await readVersioned(file, signal), bytes: file.size, mode: file.mode}
    } finally {await file.close()}
  }

  // Metadata never reads the body. Each use holds one opened file and fences
  // changes/replacement before publishing another part of its representation.
  async file(path: string, signal: AbortSignal) {
    return openFile(await this.path(path), signal)
  }

  async read(path: string, signal: AbortSignal) {
    const value = await this.bytes(path, signal)
    return {...value, content: workspaceText(value.content)}
  }

  // Whole-file algorithms borrow the same opened reader as range consumers;
  // bounds and automatic closing do not introduce another filesystem reader.
  async *stream(path: string, maxBytes: number, signal: AbortSignal): AsyncIterableIterator<Uint8Array> {
    const file = await this.file(path, signal)
    try {
      if (file.size > maxBytes) throw new Refusal(`Expected a regular file of at most ${maxBytes} bytes`)
      yield* file.read(0, file.size, signal)
    } finally {await file.close()}
  }

  restoreFile(path: string, source: AsyncIterable<Uint8Array>, expected: Readonly<{bytes: number; sha256: string}>, signal: AbortSignal, version?: string) {
    expected = {bytes: expected.bytes, sha256: expected.sha256}
    return this.#track((async () => {
      const {target, mode, staging} = await this.#serialize(() => this.#stageFile(path, version, signal), signal)
      try {
        const staged = join(staging, 'content'), hash = createHash('sha256')
        const handle = await open(staged, 'wx', mode)
        let bytes = 0
        try {
          for await (const chunk of source) {
            signal.throwIfAborted()
            bytes += chunk.length
            if (bytes > expected.bytes) throw new Refusal('Retained file exceeds its declared size')
            this.#disk?.observe()
            hash.update(chunk)
            await handle.writeFile(chunk)
          }
          if (bytes !== expected.bytes || `sha256:${hash.digest('hex')}` !== expected.sha256) throw new Refusal('Retained file digest or size mismatch')
          await handle.sync()
        } finally {await handle.close()}
        await this.#serialize(() => this.#publishFile(path, staged, target, version, signal), signal)
        return {path, bytes, version: fileVersionFromDigest(expected.sha256)}
      } finally {await this.#serialize(() => this.#discardStage(staging))}
    })())
  }

  async copy(source: string, path: string, signal: AbortSignal): Promise<void> {
    const file = await this.file(source, signal)
    let bytes: number, sha256: string
    try {
      bytes = file.size
      sha256 = await fileDigest(file, signal)
    } finally {await file.close()}
    await this.restoreFile(path, this.stream(source, fileByteLimit, signal), {bytes, sha256}, signal)
  }

  move(source: string, path: string, signal: AbortSignal): Promise<void> {
    return this.#serialize(async () => {
      signal.throwIfAborted()
      const from = await this.path(source), to = await this.path(path, true)
      this.#assertUnstaged(from)
      const inside = relative(from, to)
      if (from === this.root || !inside || inside !== '..' && !inside.startsWith('..' + sep) && !isAbsolute(inside))
        throw new Refusal('A folder cannot be moved into itself or one of its children')
      const before = await lstat(from)
      if (await lstat(to).then(() => true, error => {if (error.code === 'ENOENT') return false; throw error})) throw new Refusal('Destination already exists')
      signal.throwIfAborted()
      if (before.isFile()) {
        // link is exclusive even when another writer creates the destination.
        // Never fall back to copy/delete on another volume or uncertain failure.
        try {await link(from, to)} catch (error) {
          if (['EEXIST', 'EXDEV'].includes((error as NodeJS.ErrnoException).code ?? '')) throw new Refusal('The destination exists or is on another volume')
          throw error
        }
        // Keep a durable name for the inode before removing the old one.
        await syncDirectory(dirname(to))
        const current = await lstat(from)
        if (current.dev !== before.dev || current.ino !== before.ino) throw new Error('The source changed during movement. Both paths were kept; inspect them before trying again.')
        await unlink(from)
      } else {
        // Windows refuses replacing directories. POSIX needs an exclusively
        // created empty destination; rename cannot replace it if it gains data.
        let reservation: {dev: number; ino: number} | undefined
        if (process.platform !== 'win32') {
          try {await mkdir(to)} catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Refusal('Destination already exists')
            throw error
          }
          reservation = await lstat(to)
        }
        try {await rename(from, to)} catch (error) {
          if (reservation) {
            const current = await lstat(to).catch(() => undefined)
            if (current?.dev === reservation.dev && current.ino === reservation.ino) await rmdir(to).catch(() => {})
          }
          if ((error as NodeJS.ErrnoException).code === 'EBUSY')
            throw new Refusal('This folder is in use. Stop the site or process using it before moving it.')
          throw error
        }
        if (dirname(from) !== dirname(to)) await syncDirectory(dirname(to))
      }
      await syncDirectory(dirname(from))
    }, signal)
  }

  createDirectory(path: string, signal: AbortSignal) {
    return this.#serialize(() => this.#createDirectory(path, signal), signal)
  }

  async #createDirectory(path: string, signal: AbortSignal) {
    signal.throwIfAborted()
    const rel = relative(this.root, this.#resolve(path))
    await this.directory('.')
    let current = '.'
    for (const part of rel ? rel.split(sep) : []) {
      current = join(current, part)
      const target = await this.path(current, true)
      signal.throwIfAborted()
      try {
        await mkdir(target, {mode: 0o700})
        await syncDirectory(dirname(target))
      }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
      await this.directory(current)
    }
    return { path }
  }

  // File versions are the same content digest used for writing and retaining.
  // A tree version also covers the names, kinds and versions of its descendants,
  // bounded so inspecting a large repository root never stalls the workspace.
  inspect(path: string, signal: AbortSignal) {
    return this.snapshot(async (_, confirmTree) => {
      const observed = await this.#inspect(path, signal)
      if (observed.kind === 'directory') confirmTree()
      return observed
    }, signal)
  }

  async #inspect(path: string, signal: AbortSignal, budget = {entries: 2000, bytes: 32 * this.maxBytes}): Promise<{path: string; kind: 'directory' | 'file'; version: string; bytes: number; entries: number}> {
    signal.throwIfAborted()
    const target = await this.path(path), before = await lstat(target, {bigint: true})
    if (before.isFile()) {
      const size = Number(before.size)
      if (size > budget.bytes) throw new Refusal('Directory tree exceeds inspection limit. Use files_list for browsing or inspect a specific file.')
      budget.bytes -= size
      const {version, bytes} = await this.#observe(path, signal)
      return {path, kind: 'file', version, bytes, entries: 0}
    }
    if (!before.isDirectory()) throw new Refusal('Only regular files and directories can be inspected')
    this.#assertUnstaged(target)
    const names: string[] = []
    for await (const entry of await opendir(target)) {
      signal.throwIfAborted()
      if (--budget.entries < 0) throw new Refusal('Directory tree exceeds inspection limit. Use files_list for browsing or inspect a smaller path.')
      names.push(entry.name)
    }
    const hash = createHash('sha256').update('directory\n')
    let bytes = 0, entries = 0
    for (const name of names.sort(compare)) {
      const child = await this.#inspect(join(path, name), signal, budget)
      hash.update(JSON.stringify([name, child.kind, child.version]) + '\n')
      bytes += child.bytes
      entries += 1 + child.entries
    }
    const after = await lstat(await this.path(path), {bigint: true})
    if (before.dev !== after.dev || before.ino !== after.ino || before.ctimeNs !== after.ctimeNs)
      throw new Refusal('Directory changed during inspection')
    return {path, kind: 'directory', version: fileVersionFromHex(hash.digest('hex')), bytes, entries}
  }

  // Compare under the same writer as replacements. Missing or changed bytes
  // never authorize deleting a replacement file or a different directory tree.
  deletePath(path: string, version: string, signal: AbortSignal) {
    return this.#serialize(async () => {
      const target = await this.path(path)
      if (target === this.root) throw new Refusal('The workspace root cannot be deleted')
      this.#assertUnstaged(target)
      this.#validateVersion(version)
      const current = await this.#inspect(path, signal)
      if (version !== current.version) throw new Refusal('The workspace entry changed. Inspect it before deleting.')
      signal.throwIfAborted()
      await rm(target, {recursive: current.kind === 'directory', force: false})
      await syncDirectory(dirname(target))
      return {path, kind: current.kind, ...(current.kind === 'directory' && {entries: current.entries})}
    }, signal)
  }

  // A page must advance by at least one whole line. A reader's explicit
  // transport limit is hard even for the first line.
  async window(path: string, offset: number, limit: number, signal: AbortSignal, maxBytes?: number) {
    const decoder = createUtf8Decoder(), taken: string[] = []
    const budget = maxBytes ?? this.maxBytes
    let index = 0, line = '', size = 0, partial = false
    const finish = () => {
      if (line && size <= budget) taken.push(line)
      index++; line = ''
    }
    const observed = await this.#observe(path, signal, chunk => {
      const text = workspaceText(chunk, decoder)
      for (let from = 0; from < text.length;) {
        const at = text.indexOf('\n', from)
        partial = at < 0
        if (index === offset + taken.length && taken.length < limit && size <= budget) {
          const piece = text.slice(from, partial ? text.length : at + 1)
          size += Buffer.byteLength(piece)
          if (size <= budget) line += piece
          else if (!taken.length) {
            throw new Refusal(`Text line ${offset} exceeds the ${budget} byte read limit. Process large data with code and return selected fields.`)
          }
        }
        if (partial) return
        finish(); from = at + 1
      }
    })
    workspaceText(undefined, decoder)
    if (partial) finish()
    const end = offset + taken.length
    return {path, content: taken.join(''), version: observed.version, bytes: observed.bytes, total_lines: index, offset,
      ...(end < index ? {next: end} : {})}
  }

  write(path: string, content: string, version: string | undefined, signal: AbortSignal) {
    return this.#serialize(async () => {
      signal.throwIfAborted()
      if (!content.isWellFormed() || content.includes('\0')) throw new Refusal('Expected UTF-8 text')
      const bytes = Buffer.from(content, 'utf8')
      const {target, mode, staging} = await this.#stageFile(path, version, signal)
      try {
        const staged = join(staging, 'content'), handle = await open(staged, 'wx', mode)
        try {
          await handle.writeFile(bytes)
          await handle.sync()
        } finally {await handle.close()}
        await this.#publishFile(path, staged, target, version, signal)
        return {path, version: fileVersionOf(bytes), bytes: bytes.length}
      } finally {await this.#discardStage(staging)}
    }, signal)
  }

  patch(text: string, signal: AbortSignal): Promise<PatchResult> {
    return this.#serialize(async () => {
      signal.throwIfAborted()
      let filePatches
      try {filePatches = parsePatch(text)}
      catch (error) {if (error instanceof PatchError) throw new Refusal(error.message); throw error}

      // Phase 1: resolve every target, check uniqueness, verify every version,
      // and apply all in-memory hunks before staging or publishing any file.
      type PreparedFile = {
        path: string
        target: string
        expectedVersion: string
        mode: number
        hunks: readonly PatchHunk[]
        content?: Buffer
        applied?: HunkLocation[]
        version?: string
        bytes?: number
      }
      const seenTargets = new Set<string>()
      const prepared: PreparedFile[] = []
      for (const filePatch of filePatches) {
        this.#validateVersion(filePatch.version)
        const target = await this.path(filePatch.path)
        if (seenTargets.has(target)) {
          throw new Refusal(`Duplicate file in patch: ${JSON.stringify(filePatch.path)}. Combine hunks for the same file under one '*** Update File:' header.`)
        }
        seenTargets.add(target)
        const file = await openFile(target, signal)
        let inMemory: Buffer | undefined
        let prior: Observed
        try {
          if (file.size <= this.maxBytes) {
            const observed = await readVersioned(file, signal)
            inMemory = observed.content
            prior = {version: observed.version, bytes: file.size, mode: file.mode}
          } else {
            prior = {version: await fileVersion(file, signal), bytes: file.size, mode: file.mode}
          }
        } finally {await file.close()}
        this.#checkVersion(filePatch.version, prior.version)
        if (inMemory) {
          const source = workspaceText(inMemory)
          let changed
          try {changed = applyFileHunks(source, filePatch.hunks, filePatch.path)}
          catch (error) {if (error instanceof PatchError) throw new Refusal(error.message); throw error}
          const content = Buffer.from(changed.content, 'utf8')
          prepared.push({
            path: filePatch.path, target, expectedVersion: filePatch.version, mode: prior.mode,
            hunks: filePatch.hunks, content, applied: changed.hunks,
            version: fileVersionOf(content), bytes: content.length,
          })
        } else {
          prepared.push({
            path: filePatch.path, target, expectedVersion: filePatch.version, mode: prior.mode,
            hunks: filePatch.hunks,
          })
        }
      }

      // Phase 2: stage and fsync every file (streaming any > maxBytes files)
      // before publishing any target path.
      const stagings: string[] = []
      const staged: {path: string; target: string; expectedVersion: string; output: string; version: string; bytes: number; hunks: readonly HunkLocation[]}[] = []
      try {
        for (const item of prepared) {
          signal.throwIfAborted()
          const staging = await this.#stage(item.target, 'edit')
          stagings.push(staging)
          if (item.content) {
            const output = join(staging, '0')
            const handle = await open(output, 'wx', item.mode)
            try {
              this.#disk?.observe()
              await handle.writeFile(item.content)
              await handle.sync()
            } finally {await handle.close()}
            staged.push({
              path: item.path, target: item.target, expectedVersion: item.expectedVersion,
              output, version: item.version!, bytes: item.bytes!, hunks: item.applied!,
            })
          } else {
            const applied: {old: number; next: number}[] = []
            const history: {at: number; oldLen: number; newLen: number; origMap: number[]}[] = []
            let source = item.target, result = {bytes: 0, version: item.expectedVersion}, cursor = 0
            for (const [index, hunk] of item.hunks.entries()) {
              const output = join(staging, String(index))
              const change = await this.#patchStream(source, output, hunk, index, item.path, item.mode,
                cursor, index === 0, index === item.hunks.length - 1, signal)
              const start = change.line - 1
              let orig = start
              for (let k = history.length - 1; k >= 0; k--) {
                const prev = history[k]!
                if (orig >= prev.at + prev.newLen) orig -= prev.newLen - prev.oldLen
                else if (orig >= prev.at) orig = prev.origMap[orig - prev.at]!
              }
              const delta = hunk.newLines.length - hunk.oldLines.length
              for (const prior of applied) {
                if (prior.next - 1 >= start + hunk.oldLines.length) prior.next += delta
              }
              applied.push({old: orig + 1, next: change.line})
              const origMap: number[] = []
              let oldCursor = 0
              for (const row of hunk.rows) {
                if (row.kind === 'removed') {oldCursor++; continue}
                origMap.push(row.kind === 'context' ? start + oldCursor++ : start)
              }
              history.push({at: start, oldLen: hunk.oldLines.length, newLen: hunk.newLines.length, origMap})
              cursor = start + hunk.newLines.length
              result = {bytes: change.bytes, version: change.version}
              source = output
            }
            staged.push({
              path: item.path, target: item.target, expectedVersion: item.expectedVersion,
              output: source, version: result.version, bytes: result.bytes, hunks: applied,
            })
          }
        }

        // Phase 3: re-confirm every version before publishing the first file,
        // then publish each staged file cleanly.
        for (const item of staged) await this.#confirm(item.path, item.expectedVersion, signal)
        for (const item of staged) {
          await this.#publishFile(item.path, item.output, item.target, item.expectedVersion, signal)
        }
        return {
          files: staged.map(({path, version, bytes, hunks}) => ({path, version, bytes, hunks})),
        }
      } finally {
        for (const staging of stagings) await this.#discardStage(staging)
      }
    }, signal)
  }

  // Stream a single whole-line hunk across a file larger than maxBytes without
  // buffering the file or any oversized line in memory.
  async #patchStream(source: string, output: string, hunk: PatchHunk, index: number, path: string, mode: number,
    cursor: number, checkUtf8: boolean, sync: boolean, signal: AbortSignal): Promise<{bytes: number; version: string; line: number}> {
    const {oldLines, anchor, seek, eof, rows} = hunk
    const readChunks = async function* () {
      const handle = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW)
      try {
        const buffer = Buffer.alloc(1_048_576)
        for (;;) {
          signal.throwIfAborted()
          const {bytesRead} = await handle.read(buffer, 0, buffer.length, null)
          if (!bytesRead) return
          yield buffer.subarray(0, bytesRead)
        }
      } finally {await handle.close()}
    }

    const scanStream = async (targetLines: readonly string[], anchorText: string | undefined, fromLine: number, validateUtf8: boolean) => {
      const maxKeyBytes = Math.max(4096, ...targetLines.map(line => Buffer.byteLength(line) * 2),
        anchorText ? Buffer.byteLength(anchorText) * 2 : 0)
      const decoder = validateUtf8 ? createUtf8Decoder() : undefined
      const window: ({text: string; ending: '\n' | '\r\n' | ''} | null)[] = []
      const exactMatches: number[] = []
      const exactAnchors: number[] = []
      const subAnchors: number[] = []
      const matchedEndings = new Map<number, ('\n' | '\r\n' | '')[]>()
      let trimmedMatch: number | undefined
      let lf = 0, crlf = 0, totalLines = 0
      let parts: Buffer[] = [], lineLen = 0, oversized = false, lastByte = -1

      const onLine = (ending: '\n' | '\r\n' | '') => {
        const lineIndex = totalLines++
        if (ending === '\r\n') crlf++
        else if (ending === '\n') lf++
        let entry: {text: string; ending: '\n' | '\r\n' | ''} | null = null
        if (!oversized) {
          const raw = parts.length === 1 ? parts[0]! : Buffer.concat(parts, lineLen)
          const text = decodeUtf8(ending === '\r\n' ? raw.subarray(0, raw.length - 1) : raw)
          entry = {text, ending}
          if (anchorText && lineIndex >= fromLine) {
            if (text.trim() === anchorText) exactAnchors.push(lineIndex)
            else if (text.includes(anchorText)) subAnchors.push(lineIndex)
          }
        }
        parts = []; lineLen = 0; oversized = false; lastByte = -1
        window.push(entry)
        if (window.length > targetLines.length) window.shift()
        if (window.length === targetLines.length && window.every(item => item !== null)) {
          const start = lineIndex - targetLines.length + 1
          if (start < fromLine) return
          let exact = true
          for (let k = 0; k < targetLines.length; k++) {
            if (window[k]!.text !== targetLines[k]) {exact = false; break}
          }
          if (exact) {
            exactMatches.push(start)
            matchedEndings.set(start, window.map(item => item!.ending))
          } else if (trimmedMatch === undefined) {
            let trimmed = true
            for (let k = 0; k < targetLines.length; k++) {
              if (window[k]!.text.trim() !== targetLines[k]!.trim()) {trimmed = false; break}
            }
            if (trimmed) trimmedMatch = start
          }
        }
      }

      for await (const chunk of readChunks()) {
        if (decoder) workspaceText(chunk, decoder)
        let from = 0
        for (let at = chunk.indexOf(10); at >= 0; at = chunk.indexOf(10, from)) {
          const piece = chunk.subarray(from, at)
          const cr = piece.length > 0 ? piece[piece.length - 1] === 13 : lastByte === 13
          if (!oversized) {
            if (lineLen + piece.length > maxKeyBytes) {oversized = true; parts = []}
            else if (piece.length) {parts.push(Buffer.from(piece)); lineLen += piece.length}
          }
          onLine(cr ? '\r\n' : '\n')
          from = at + 1
        }
        if (from < chunk.length) {
          const tail = chunk.subarray(from)
          lastByte = tail[tail.length - 1]!
          if (!oversized) {
            if (lineLen + tail.length > maxKeyBytes) {oversized = true; parts = []}
            else {parts.push(Buffer.from(tail)); lineLen += tail.length}
          }
        }
      }
      if (decoder) workspaceText(undefined, decoder)
      if (oversized || lineLen > 0) onLine('')
      return {exactMatches, exactAnchors, subAnchors, matchedEndings, trimmedMatch, lf, crlf, totalLines}
    }

    let searchCursor = cursor
    let validated = false
    if (seek) {
      for (const [seekIndex, seekLines] of seek.entries()) {
        const scanned = await scanStream(seekLines, undefined, searchCursor, checkUtf8 && !validated)
        validated = true
        try {searchCursor = resolveHunkMatch(scanned.exactMatches, [], searchCursor, scanned.trimmedMatch, index, path, seekIndex > 0) + seekLines.length}
        catch (error) {if (error instanceof PatchError) throw new Refusal(error.message); throw error}
      }
    }
    const scanned = await scanStream(oldLines, anchor, seek ? searchCursor : 0, checkUtf8 && !validated)
    const {exactMatches, exactAnchors, subAnchors, matchedEndings, trimmedMatch, lf, crlf, totalLines} = scanned

    const matches = eof ? exactMatches.filter(start => start + oldLines.length === totalLines) : exactMatches
    const anchors = exactAnchors.length ? exactAnchors : subAnchors
    const trimmed = eof && trimmedMatch !== undefined && trimmedMatch + oldLines.length !== totalLines ? undefined : trimmedMatch
    let start: number
    try {start = resolveHunkMatch(matches, anchors, searchCursor, trimmed, index, path, Boolean(seek))}
    catch (error) {if (error instanceof PatchError) throw new Refusal(error.message); throw error}

    const endings = matchedEndings.get(start)!
    const defaultEol: '\n' | '\r\n' = crlf > lf ? '\r\n' : '\n'
    const sliceEol = endings.find(ending => ending !== '') || defaultEol
    const lastEnding = endings[endings.length - 1]!
    const repLines: {text: string; ending: '\n' | '\r\n' | ''}[] = []
    let oldCursor = 0
    for (const row of rows) {
      if (row.kind === 'removed') {oldCursor++; continue}
      if (row.kind === 'context') {
        const existing = endings[oldCursor++]!
        repLines.push({text: row.text, ending: existing || sliceEol})
      } else {
        repLines.push({text: row.text, ending: sliceEol})
      }
    }
    if (repLines.length) repLines[repLines.length - 1]!.ending = lastEnding
    const replacement = Buffer.from(repLines.map(line => line.text + line.ending).join(''), 'utf8')

    const handle = await open(output, 'wx', mode), hash = createHash('sha256'), pending: Uint8Array[] = []
    let bytes = 0, queued = 0
    const flush = async () => {
      if (!queued) return
      this.#disk?.observe()
      await handle.writeFile(Buffer.concat(pending, queued))
      pending.length = 0; queued = 0
    }
    const write = async (part: Uint8Array) => {
      if (!part.length) return
      hash.update(part); bytes += part.length
      pending.push(Buffer.from(part)); queued += part.length
      if (queued >= 1_048_576) await flush()
    }
    const end = start + oldLines.length
    let lineIndex = 0, replaced = false
    try {
      for await (const chunk of readChunks()) {
        let from = 0
        while (from < chunk.length) {
          const at = chunk.indexOf(10, from)
          if (lineIndex < start || lineIndex >= end) {
            if (at < 0) {await write(chunk.subarray(from)); break}
            await write(chunk.subarray(from, at + 1))
            lineIndex++; from = at + 1
          } else {
            if (!replaced) {await write(replacement); replaced = true}
            if (at < 0) break
            lineIndex++; from = at + 1
          }
        }
      }
      await flush()
      if (sync) await handle.sync()
    } finally {await handle.close()}
    return {bytes, version: fileVersionFromHex(hash.digest('hex')), line: start + 1}
  }

  // Reads join earlier writes. A single file is fenced by its open descriptor.
  // A traversal also needs a stable publication across all of its entries.
  snapshot<T>(read: (staged: (path: string) => Promise<boolean>, confirmTree: () => void) => Promise<T>, signal: AbortSignal): Promise<T> {
    return this.#track((async () => {
      const publication = this.#writes.pending
      await interrupted(publication, signal)
      const value = await read(path => this.#staged(path), () => {
        if (this.#writes.pending !== publication) throw new Refusal('Workspace changed during capture')
      })
      signal.throwIfAborted()
      return value
    })())
  }

  // Archives and journal checkpoints observe the same set of files. A
  // second pass fences external writers as well as serialized publications.
  async tree(path: string, staged: (path: string) => Promise<boolean>, signal: AbortSignal) {
    const source = await this.directory(path)
    const entries = new Map<string, TreeEntry>()
    const walk = async (directory: string) => {
      signal.throwIfAborted()
      const before = await lstat(directory, {bigint: true})
      if (!before.isDirectory()) throw new Refusal('Expected a directory')
      for (const name of (await readdir(directory)).sort(compare)) {
        signal.throwIfAborted()
        const full = join(directory, name)
        if (await staged(full)) continue
        if (!name || name.includes('\\') || name.includes('\uFFFD')) throw new Refusal('Unsupported workspace name')
        const info = await lstat(full, {bigint: true})
        if (!info.isFile() && !info.isDirectory()) throw new Refusal('Workspace snapshots require regular files and directories')
        const rel = relative(source, full).split(sep).join('/')
        entries.set(rel, {mode: Number(info.mode) & 0o777, size: info.isFile() ? Number(info.size) : null, stamp: fileIdentity(info)})
        if (info.isDirectory()) await walk(full)
      }
      if (fileIdentity(before) !== fileIdentity(await lstat(directory, {bigint: true}))) throw new Refusal('Directory changed during capture')
    }
    await walk(source)
    return entries
  }

  // The writer may only populate its private staging directory. Check the
  // destination again under the volume's writer before publishing the tree.
  publishDirectory<T>(path: string, write: (stage: string, check: () => void) => Promise<T>, signal: AbortSignal): Promise<T> {
    signal.throwIfAborted()
    return this.#track((async () => {
      const absent = async () => {
        const target = await this.path(path, true)
        const exists = await lstat(target).then(() => true, error => {
          if (error.code === 'ENOENT') return false
          throw error
        })
        if (exists) throw new Refusal('Directory export requires an absent destination')
        return target
      }
      signal.throwIfAborted()
      const {target, staging} = await this.#serialize(async () => {
        const target = await absent()
        return {target, staging: await this.#stage(target, 'directory')}
      }, signal)
      try {
        const value = await write(staging, () => {signal.throwIfAborted(); this.#disk?.observe()})
        await this.#serialize(async () => {
          await absent()
          signal.throwIfAborted()
          await rename(staging, target)
        }, signal)
        return value
      } finally {await this.#serialize(() => this.#discardStage(staging))}
    })())
  }

  // Called inside publication admission so a capture cannot observe an
  // unregistered staging directory. Only these exact owned paths are hidden.
  async #stage(target: string, kind: string): Promise<string> {
    const staging = await mkdtemp(join(dirname(target), `.berry-${kind}-`))
    const {dev, ino} = await lstat(staging)
    this.#writes.staging.set(staging, {dev, ino})
    return staging
  }

  async #staged(path: string): Promise<boolean> {
    const owned = this.#writes.staging.get(path)
    if (!owned) return false
    const current = await lstat(path).catch(error => {if (error.code === 'ENOENT') return undefined; throw error})
    return current?.dev === owned.dev && current?.ino === owned.ino
  }

  #assertUnstaged(path: string): void {
    for (const staging of this.#writes.staging.keys()) if (staging.startsWith(path + sep))
      throw new Refusal('Folder contains an unfinished workspace publication')
  }

  async #discardStage(staging: string): Promise<void> {
    // Like creation, cleanup runs inside publication admission. It cannot
    // remove a replacement installed by an external writer.
    if (await this.#staged(staging)) await rm(staging, {recursive: true, force: true})
    this.#writes.staging.delete(staging)
    // Persist the published name and the removal of its sibling staging entry together.
    await syncDirectory(dirname(staging))
  }

  #serialize<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const previous = this.#writes.pending
    const result = interrupted(previous, signal).then(() => {signal?.throwIfAborted(); return work()})
    // A cancelled waiter returns promptly but cannot let later writes overtake
    // its predecessor. Keep completion alone, never a chain of settled payloads.
    // Cleanup itself remains joined and cannot be cancelled.
    this.#writes.pending = Promise.allSettled([previous, result]).then(() => {})
    return this.#track(result)
  }

  #track<T>(result: Promise<T>): Promise<T> {
    this.#writes.active.add(result)
    const finished = () => {this.#writes.active.delete(result)}
    void result.then(finished, finished)
    return result
  }

  async close(): Promise<void> {await Promise.allSettled([...this.#writes.active, this.#writes.pending])}

  // The requested lines whole, or a refusal before anything is sent: a reply
  // that would not fit what the reader can carry asks for fewer lines.
  async lines(path: string, line: number, limit: number | undefined, maxBytes: number, signal: AbortSignal) {
    if (!Number.isSafeInteger(line) || line < 1 || limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)
      || !Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new Refusal('Invalid workspace text read')
    const file = await this.window(path, line - 1, limit ?? Number.MAX_SAFE_INTEGER, signal, maxBytes)
    if (file.next !== undefined && (limit === undefined || file.next < line - 1 + limit))
      throw new Refusal('The requested lines do not fit in one reply; request fewer lines')
    return {content: file.content, version: file.version}
  }

  // The opened reader owns the length and change checks. Text and version
  // observations cover those same bytes, including the check after the final block.
  async #observe(path: string, signal: AbortSignal, visit?: (chunk: Uint8Array) => void): Promise<Observed> {
    const file = await this.file(path, signal)
    try {
      return {version: await fileVersion(file, signal, visit), bytes: file.size, mode: file.mode}
    } finally {await file.close()}
  }

  // Publication compares content: two external writes can share one metadata
  // stamp. Replacements hash the destination once, after staging is complete.
  async #confirm(path: string, version: string, signal: AbortSignal): Promise<void> {
    this.#checkVersion(version, (await this.#observe(path, signal)).version)
  }

  // A hard link publishes a creation only while the destination is absent.
  // Replacement rechecks the observed version after every wait for a file lock.
  async #publishFile(path: string, staged: string, target: string, version: string | undefined, signal: AbortSignal): Promise<void> {
    if (version === undefined) {
      await this.path(path, true)
      signal.throwIfAborted()
      try {await link(staged, target)} catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw this.#occupied(path)
        throw error
      }
      return
    }
    try {
      await replaceFile(staged, target, signal, async () => {
        await this.path(path)
        await this.#confirm(path, version, signal)
        signal.throwIfAborted()
      })
    } catch (error) {
      if (error instanceof FileBusy) throw new Refusal(error.message + '. No changes were published. Release the file or check its permissions before trying again.', {cause: error})
      throw error
    }
  }

  #checkVersion(expected: string, actual: string): void {
    if (expected !== actual) throw new Refusal(`Version conflict; expected=${expected}, current=${actual}. The requested write or edit was not applied. Read the current file, reconcile your intended change with its actual contents, and pass that read version unchanged, including the "v:" prefix. The current version alone is not a substitute for rereading changed content. Do not delete and recreate the file to bypass this check.`)
  }

  #validateVersion(version: string): void {
    if (!isFileVersion(version)) {
      throw new Refusal('Invalid file version: expected v: followed by exactly 12 lowercase hexadecimal characters (e.g. v:a1b2c3d4e5f6). Copy the version from the latest file observation unchanged; do not reconstruct it. Omit version to create a new file only.')
    }
  }

  #occupied(path: string): Refusal {
    return new Refusal(`Creating ${JSON.stringify(path)} requires an absent destination. To replace the file, pass the complete version from its latest file observation. Read the current file if you no longer have that version. Use the text editor for a small correction. Do not delete and recreate the file to bypass version checks.`)
  }

  // Staging runs under the workspace writer. Retained transfers release the
  // writer while reading their source. A text write keeps its queue position.
  async #stageFile(path: string, version: string | undefined, signal: AbortSignal) {
    signal.throwIfAborted()
    if (version !== undefined) this.#validateVersion(version)
    else {
      const resolved = this.#resolve(path)
      if (resolved !== this.root) await this.#createDirectory(dirname(resolved), signal)
    }
    const target = await this.path(path, true)
    let mode = 0o600
    if (version === undefined) {
      const current = await lstat(target).catch(error => {if (error.code !== 'ENOENT') throw error})
      if (current) throw this.#occupied(path)
    } else {
      const prior = await this.file(path, signal)
      mode = prior.mode
      await prior.close()
    }
    return {target, mode, staging: await this.#stage(target, 'file')}
  }
}
