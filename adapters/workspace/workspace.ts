import { compare } from '../../utils/string.ts'
import {decodeUtf8} from '../../utils/utf8.ts'
import { constants, realpathSync, statSync } from 'node:fs'
import { lstat, open, opendir, mkdtemp, mkdir, link, rename, rm } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { digest, encode, immutable } from '../../machine/memory/value.ts'
import { buildDirectory, readDirectory, directoryName, DirectoryBudget, directoryAllowance, type Directory, type DirectoryAllowance } from './directory.ts'
import type { Schema } from '../../machine/control/tool-definition.ts'
import {WorkspaceDisk} from './disk.ts'

export const workspacePath: Schema = {type: 'string', description: 'Path relative to the workspace root, or an absolute path inside it. Use "." for the root. A relative name such as "workspace" names a child directory, not the root.'}

// Refusals precede publication. Other IO failures may have an uncertain effect.
export class Refusal extends Error {}

export type Edit = Readonly<{oldText: string; newText: string; replaceAll?: boolean}>

export class Workspace {
  readonly root: string
  readonly version: string
  readonly scope: string | undefined
  readonly maxBytes = 1_048_576
  readonly maxTextBytes = 32768
  readonly #identity: string
  readonly #location: string
  #scopeRoot: string | undefined
  #scopePath = ''
  readonly #disk: WorkspaceDisk | undefined
  #writes: Promise<unknown> = Promise.resolve()

  constructor(root: string, capacityMB?: number, identity?: string) {
    if (identity !== undefined && (identity.length !== 71 || !/^sha256:[a-f0-9]{64}$/.test(identity))) throw new Error('Workspace identity must be an explicit host scope digest')
    this.#location = resolve(root)
    this.root = realpathSync(root)
    const stat = statSync(this.root)
    if (!stat.isDirectory()) throw new Error('Workspace must be an existing directory')
    this.#identity = `${stat.dev}:${stat.ino}`
    this.scope = identity
    this.#scopeRoot = identity
    this.#disk = capacityMB === undefined ? undefined : new WorkspaceDisk(this.root, capacityMB)
    // A supplied volume scope owns capability identity. Its current mount and
    // inode only fence local access; moving that volume does not change grants.
    this.version = digest(encode({ implementation: identity === undefined ? 1 : 2,
      ...(identity === undefined ? {root: this.root, identity: this.#identity} : {scope: identity}), maxBytes: this.maxBytes,
      maxTextBytes: this.maxTextBytes, paths: ['relative', 'absolute'], ...(this.#disk ? {capacityBytes: this.#disk.bytes} : {}) }))
  }

  get pathDescription(): string {
    return this.scope === undefined
      ? `Workspace root: ${JSON.stringify(this.root)}. Paths may be relative to this root or absolute within it.`
      : 'Use paths relative to the selected workspace and "." for its root. Absolute paths are accepted only within its current host mount.'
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
    if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Refusal(`Path leaves the workspace: ${this.root}`)
    return target
  }

  async path(path: string, absent = false): Promise<string> {
    this.#disk?.observe()
    const target = this.#resolve(path), rel = relative(this.root, target)
    const root = await lstat(this.root)
    if (!root.isDirectory() || `${root.dev}:${root.ino}` !== this.#identity) throw new Refusal('Workspace root has changed')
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
    const scope = this.#scopeRoot === undefined ? undefined : digest(encode({workspace: this.#scopeRoot, directory: pathInScope}))
    const selected = new Workspace(directory, undefined, scope)
    selected.#scopeRoot = this.#scopeRoot; selected.#scopePath = pathInScope
    if (selected.root !== directory || await this.directory(path) !== directory) throw new Refusal('Project directory changed during selection')
    return selected
  }

  async list(path: string, limit: number, signal: AbortSignal) {
    if (path === '') path = '.'
    const entries: { name: string; type: string }[] = []
    let truncated = false
    for await (const entry of await opendir(await this.directory(path))) {
      signal.throwIfAborted()
      if (entries.length === limit) {
        truncated = true
        break
      }
      entries.push({ name: entry.name, type: entry.isDirectory() ? 'directory' : entry.isFile() ? 'file' : entry.isSymbolicLink() ? 'symlink' : 'special' })
    }
    entries.sort((a, b) => compare(a.name, b.name))
    return { path, entries, truncated, ...(this.#disk ? {disk: this.#disk.observe()} : {}) }
  }

  async bytes(path: string, signal: AbortSignal, maxBytes = this.maxBytes) {
    const target = await this.path(path)
    signal.throwIfAborted()
    const handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const before = await handle.stat()
      if (!before.isFile() || before.size > maxBytes) throw new Refusal(`Expected a regular file of at most ${maxBytes / 1048576} MiB (${maxBytes} bytes)`)
      const buffer = Buffer.alloc(Math.min(maxBytes + 1, before.size + 1))
      let bytes = 0
      while (bytes < buffer.length) {
        signal.throwIfAborted()
        const read = await handle.read(buffer, bytes, buffer.length - bytes, null)
        if (!read.bytesRead) break
        bytes += read.bytesRead
      }
      const after = await handle.stat(), current = await lstat(target)
      if (bytes > maxBytes) throw new Refusal(`File exceeds ${maxBytes / 1048576} MiB (${maxBytes} bytes)`)
      if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs
        || current.dev !== after.dev || current.ino !== after.ino) throw new Refusal('File changed during read')
      const content = buffer.subarray(0, bytes)
      return { content, version: `sha256:${createHash('sha256').update(content).digest('hex')}`, bytes, mode: before.mode & 0o777 }
    } finally { await handle.close() }
  }

  async read(path: string, signal: AbortSignal) {
    const value = await this.bytes(path, signal)
    let content: string
    try { content = decodeUtf8(value.content) }
    catch { throw new Refusal('File is not valid UTF-8') }
    if (content.includes('\0')) throw new Refusal('Binary files are not supported')
    return { ...value, content }
  }

  async *stream(path: string, maxBytes: number, signal: AbortSignal): AsyncIterableIterator<Uint8Array> {
    const target = await this.path(path)
    signal.throwIfAborted()
    const handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const before = await handle.stat()
      if (!before.isFile() || before.size > maxBytes) throw new Refusal(`Expected a regular file of at most ${maxBytes} bytes`)
      const buffer = Buffer.alloc(1_048_576)
      let bytes = 0
      for (;;) {
        signal.throwIfAborted()
        const read = await handle.read(buffer, 0, buffer.length, null)
        if (!read.bytesRead) break
        bytes += read.bytesRead
        if (bytes > maxBytes) throw new Refusal('File exceeds the capture allowance')
        yield buffer.subarray(0, read.bytesRead)
      }
      const after = await handle.stat(), current = await lstat(await this.path(path))
      if (bytes !== before.size || before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs
        || current.dev !== after.dev || current.ino !== after.ino) throw new Refusal('File changed during capture')
    } finally {await handle.close()}
  }

  restoreFile(path: string, source: AsyncIterable<Uint8Array>, expected: Readonly<{bytes: number; sha256: string}>, signal: AbortSignal, version?: string) {
    return this.#serialize(async () => {
      signal.throwIfAborted()
      if (version !== undefined) {
        this.#validateVersion(version)
        if (expected.bytes > this.maxBytes) throw new Refusal('Versioned file replacement is limited to 1 MiB')
      } else {
        const resolved = this.#resolve(path)
        if (resolved !== this.root) await this.#createDirectory(dirname(resolved), signal)
      }
      const target = await this.path(path, true)
      const check = async () => {
        if (version === undefined) return 0o600
        const prior = await this.bytes(path, signal)
        this.#checkVersion(version, prior.version)
        return prior.mode
      }
      const mode = await check()
      const staging = await mkdtemp(join(dirname(target), '.berry-file-'))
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
        await this.path(path, true)
        await check()
        signal.throwIfAborted()
        try {if (version === undefined) await link(staged, target); else await rename(staged, target)}
        catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Refusal('File export requires an absent destination')
          throw error
        }
        return {path, bytes, version: expected.sha256}
      } finally {await rm(staging, {recursive: true, force: true})}
    })
  }

  createDirectory(path: string, signal: AbortSignal) {
    return this.#serialize(() => this.#createDirectory(path, signal))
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
      try { await mkdir(target, { mode: 0o700 }) }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
      await this.directory(current)
    }
    return { path }
  }

  deletePath(path: string, signal: AbortSignal) {
    return this.#serialize(() => this.#deletePath(path, signal))
  }

  // Deletion is an ordinary recorded workspace operation, so that cleaning up
  // probe directories and sample records does not go through a host process.
  // The root itself, links and special files are refused like everywhere else.
  async #deletePath(path: string, signal: AbortSignal) {
    signal.throwIfAborted()
    const target = await this.path(path), rel = relative(this.root, target)
    if (!rel) throw new Refusal('The workspace root cannot be deleted')
    const stat = await lstat(target)
    const kind = stat.isDirectory() ? 'directory' as const : 'file' as const
    let entries = 0
    if (kind === 'directory') {
      // Count what goes, and refuse a tree with links or special files inside.
      const pending = [target]
      while (pending.length) {
        const directory = pending.pop()!
        for await (const entry of await opendir(directory)) {
          signal.throwIfAborted()
          if (entry.isSymbolicLink() || !(entry.isDirectory() || entry.isFile())) throw new Refusal('Links and special files are not supported')
          entries++
          if (entry.isDirectory()) pending.push(join(directory, entry.name))
        }
      }
    }
    await rm(target, { recursive: true, force: false })
    return { path, kind, ...(kind === 'directory' ? { entries } : {}) }
  }

  async window(path: string, offset: number, limit: number, signal: AbortSignal) {
    const { content, version, bytes } = await this.read(path, signal)
    const lines = content.match(/[^\n]*\n|[^\n]+$/g) ?? []
    let end = Math.min(offset, lines.length), size = 0
    while (end < Math.min(offset + limit, lines.length)) {
      const length = Buffer.byteLength(lines[end]!)
      if (size + length > this.maxTextBytes) {
        if (end === offset) throw new Refusal(`Text line ${offset} contains ${length} bytes; the read limit is ${this.maxTextBytes}. Process large data with code and return selected fields; use this workspace's media reader for media. Do not repeat this unchanged text read.`)
        break
      }
      size += length
      end++
    }
    return { path, content: lines.slice(offset, end).join(''), version, bytes, total_lines: lines.length, offset,
      ...(end < lines.length ? { next: end } : {}) }
  }

  write(path: string, content: string, version: string | undefined, signal: AbortSignal) {
    return this.#serialize(() => this.#publish(path, content, version, signal))
  }

  edit(path: string, version: string, oldText: string, newText: string, signal: AbortSignal) {
    return this.editMany(path, version, [{oldText, newText}], signal)
  }

  editMany(path: string, version: string, edits: readonly Edit[], signal: AbortSignal) {
    edits = immutable(edits)
    return this.#serialize(async () => {
      signal.throwIfAborted()
      this.#validateVersion(version)
      if (!edits.length || edits.length > 64) throw new Refusal('Supply 1–64 edits for one atomic file change')
      const prior = await this.read(path, signal)
      this.#checkVersion(version, prior.version)
      let content = prior.content
      for (const [index, {oldText, newText, replaceAll}] of edits.entries()) {
        const at = content.indexOf(oldText)
        if (!oldText || at < 0 || !replaceAll && content.indexOf(oldText, at + 1) >= 0) throw new Refusal(`Edit ${index}: oldText must match ${replaceAll ? 'at least once' : 'exactly once'} in ${JSON.stringify(path)}; ${!oldText ? 'it is empty' : at < 0 ? 'no match was found' : 'multiple matches were found; include enough surrounding text to identify one occurrence, or set replaceAll to replace every one'}. No edits were written. Read the current file before editing again. Edits in a batch apply in order.`)
        content = replaceAll ? content.split(oldText).join(newText) : content.slice(0, at) + newText + content.slice(at + oldText.length)
        if (Buffer.byteLength(content) > this.maxBytes) throw new Refusal('Edited file exceeds 1 MiB; no edits were written')
      }
      return this.#publish(path, content, version, signal)
    })
  }

  capture(path: string, signal: AbortSignal, allowance: DirectoryAllowance = directoryAllowance): Promise<Uint8Array> {
    allowance = immutable(allowance)
    return this.#serialize(async () => {
      const {bundle: _, ...limits} = allowance
      const budget = new DirectoryBudget(limits)
      const capture = async (path: string, depth: number): Promise<Directory> => {
        signal.throwIfAborted()
        const target = await this.directory(path), before = await lstat(target)
        const names: string[] = []
        for await (const entry of await opendir(target)) {
          signal.throwIfAborted()
          budget.enter(depth + 1)
          directoryName(entry.name)
          names.push(entry.name)
        }
        names.sort(compare)
        const children: { name: string; value: Directory | { type: 'file'; blob: string; executable: boolean } }[] = []
        for (const name of names) {
          const child = join(path, name), stat = await lstat(await this.path(child))
          if (stat.isDirectory()) children.push({ name, value: await capture(child, depth + 1) })
          else {
            const file = await this.bytes(child, signal, limits.fileBytes)
            budget.file(file.bytes)
            children.push({ name, value: { type: 'file', blob: file.content.toString('base64'), executable: Boolean(file.mode & 0o111) } })
          }
        }
        const after = await lstat(await this.directory(path))
        if (before.dev !== after.dev || before.ino !== after.ino || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) {
          throw new Refusal('Directory changed during capture')
        }
        return { type: 'directory', children }
      }
      const tree = await capture(path, 0)
      signal.throwIfAborted()
      return buildDirectory(tree, allowance)
    })
  }

  restore(path: string, bundle: Uint8Array, signal: AbortSignal, allowance: DirectoryAllowance = directoryAllowance) {
    signal.throwIfAborted()
    // Validate the entire graph and expansion allowance before creating anything.
    const { directory, root, ...totals } = readDirectory(bundle, allowance)
    return this.#serialize(async () => {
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
      const target = await absent()
      const staging = await mkdtemp(join(dirname(target), '.berry-directory-'))
      try {
        const write = async (directory: Directory, path: string): Promise<void> => {
          for (const child of directory.children) {
            signal.throwIfAborted()
            const target = join(path, child.name)
            if (child.value.type === 'directory') {
              await mkdir(target, { mode: 0o700 })
              await write(child.value, target)
            } else {
              const handle = await open(target, 'wx', child.value.executable ? 0o700 : 0o600)
              try { await handle.writeFile(Buffer.from(child.value.blob, 'base64')); await handle.sync() }
              finally { await handle.close() }
            }
          }
        }
        await write(directory, staging)
        await absent()
        signal.throwIfAborted()
        await rename(staging, target)
        return { path, root, ...totals }
      } finally { await rm(staging, { recursive: true, force: true }) }
    })
  }

  #serialize<T>(work: () => Promise<T>): Promise<T> {
    const result = this.#writes.then(work)
    this.#writes = result.catch(() => {})
    return result
  }

  async close(): Promise<void> { await this.#writes }

  #checkVersion(expected: string, actual: string): void {
    if (expected !== actual) throw new Refusal(`Version conflict; expected=${expected}, current=${actual}. The requested write or edit was not applied. Read the current file, reconcile your intended change with its actual contents, and pass that read version unchanged, including the "sha256:" prefix. The current hash alone is not a substitute for rereading changed content. Do not delete and recreate the file to bypass this check.`)
  }

  #validateVersion(version: string): void {
    if (!/^sha256:[a-f0-9]{64}$/.test(version)) {
      throw new Refusal('Invalid file version: expected sha256: followed by exactly 64 lowercase hexadecimal characters. Copy the complete version from the last successful read, write or edit unchanged; do not reconstruct it. Omit version to create a new file only.')
    }
  }

  async #publish(path: string, content: string, version: string | undefined, signal: AbortSignal) {
    signal.throwIfAborted()
    if (version !== undefined) this.#validateVersion(version)
    const bytes = Buffer.from(content, 'utf8')
    if (bytes.length > this.maxBytes) throw new Refusal(`Expected UTF-8 text of at most ${this.maxBytes / 1048576} MiB (${this.maxBytes} bytes); received ${bytes.length} bytes. No file was written. Use a bounded file or a granted process for larger data.`)
    if (bytes.toString('utf8') !== content || content.includes('\0')) throw new Refusal('Expected UTF-8 text of at most 1 MiB')
    const resolved = this.#resolve(path)
    // One queued mutation owns parent creation and file publication. A versioned
    // replacement must still find the observed file; it cannot create a new tree.
    if (version === undefined && resolved !== this.root) await this.#createDirectory(dirname(resolved), signal)
    const target = await this.path(path, true)
    const check = async () => {
      if (version !== undefined) {
        const prior = await this.bytes(path, signal)
        this.#checkVersion(version, prior.version)
        return prior.mode
      }
      const exists = await lstat(target).then(() => true, error => {
        if (error.code === 'ENOENT') return false
        throw error
      })
      if (exists) throw new Refusal(`Destination exists: ${JSON.stringify(path)}. Pass the complete version from its last successful read, write or edit; read the current file if you no longer have it. Use this workspace's text editor for a small correction. Do not delete and recreate the file to bypass version checks.`)
      return 0o600
    }
    const mode = await check()
    const staging = await mkdtemp(join(dirname(target), '.berry-write-'))
    try {
      const staged = join(staging, 'content')
      const handle = await open(staged, 'wx', mode)
      try {
        await handle.writeFile(bytes)
        await handle.sync()
      } finally { await handle.close() }
      await this.path(path, true)
      await check()
      signal.throwIfAborted()
      if (version === undefined) {
        try { await link(staged, target) }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Refusal('Destination exists; creation conflicted')
          throw error
        }
      } else await rename(staged, target)
      return { path, version: `sha256:${createHash('sha256').update(bytes).digest('hex')}`, bytes: bytes.length }
    } finally { await rm(staging, { recursive: true, force: true }) }
  }
}
