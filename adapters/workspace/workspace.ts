import { compare } from '../../utils/string.ts'
import {decodeUtf8} from '../../utils/utf8.ts'
import { constants, realpathSync, statSync } from 'node:fs'
import { lstat, open, opendir, mkdtemp, mkdir, link, rename, rm } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { digest, encode, immutable, type Json } from '../../machine/memory/value.ts'
import { directoryName, directoryFile, DirectoryBudget, directoryLimits, readRetainedDirectory, retainFileNode, type Directory, type DirectoryLimits } from './directory.ts'
import { reference } from '../../machine/memory/memory.ts'
import { fileLimits } from '../../machine/files.ts'
import type { Schema } from '../../machine/control/tool-definition.ts'
import {WorkspaceDisk} from './disk.ts'

export const workspacePath: Schema = {type: 'string', description: 'Path relative to the workspace root, or an absolute path inside it. Use "." for the root. A relative name such as "workspace" names a child directory, not the root.'}

// Refusals precede publication. Other IO failures may have an uncertain effect.
export class Refusal extends Error {}

export type Edit = Readonly<{oldText: string; newText: string; replaceAll?: boolean}>
type Observed = Readonly<{version: string; bytes: number; mode: number; dev: number; ino: number; mtimeMs: number; ctimeMs: number}>

// A file's size refuses no operation here: a call bounds only what it carries,
// the window it returns or the text it is given. Files stream. A version is the
// digest of the bytes as they pass, a window holds only its own lines, an edit
// is a streamed pass per replacement, and a replacement is staged and renamed.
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

  // A part of a file where it lies, of any file size. Size and modification time
  // identify which file the part came from, so parts of one file can be joined.
  async range(path: string, offset: number, length: number, signal: AbortSignal) {
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length < 0) throw new Refusal('Invalid file range')
    const target = await this.path(path)
    signal.throwIfAborted()
    const handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const before = await handle.stat()
      if (!before.isFile()) throw new Refusal('Expected a regular file')
      const buffer = Buffer.alloc(Math.min(length, Math.max(0, before.size - offset)))
      let read = 0
      while (read < buffer.length) {
        signal.throwIfAborted()
        const {bytesRead} = await handle.read(buffer, read, buffer.length - read, offset + read)
        if (!bytesRead) break
        read += bytesRead
      }
      const after = await handle.stat()
      if (read !== buffer.length || after.size !== before.size || after.mtimeMs !== before.mtimeMs) throw new Refusal('File changed during read')
      return {bytes: buffer, size: before.size, modified: before.mtimeMs}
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
      if (version !== undefined) this.#validateVersion(version)
      else {
        const resolved = this.#resolve(path)
        if (resolved !== this.root) await this.#createDirectory(dirname(resolved), signal)
      }
      const target = await this.path(path, true)
      const prior = version === undefined ? undefined : await this.#observe(path, signal)
      if (prior) this.#checkVersion(version!, prior.version)
      const mode = prior?.mode ?? 0o600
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
        if (prior) await this.#confirm(path, version!, prior, signal)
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

  // A window of a UTF-8 file's lines, read as the file streams: only the
  // window's lines are held, and the version and totals describe the whole file.
  async window(path: string, offset: number, limit: number, signal: AbortSignal, maxBytes = this.maxTextBytes) {
    const decoder = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}), taken: string[] = [], last = offset + limit
    let index = 0, line = '', length = 0, size = 0, full = false, oversized: number | undefined
    const finish = () => {
      if (index >= offset && index < last && !full) {
        if (size + length > maxBytes) {full = true; if (index === offset) oversized = length}
        else {taken.push(line); size += length}
      }
      index++; line = ''; length = 0
    }
    const add = (text: string) => {
      if (text.includes('\0')) throw new Refusal('Binary files are not supported')
      for (let from = 0; from < text.length;) {
        const at = text.indexOf('\n', from), piece = at < 0 ? text.slice(from) : text.slice(from, at + 1)
        length += Buffer.byteLength(piece)
        // A line is held only while it can still join the window.
        if (index >= offset && index < last && !full && length <= maxBytes) line += piece
        if (at < 0) return
        finish(); from = at + 1
      }
    }
    const decode = (chunk?: Buffer) => {
      try {return chunk ? decoder.decode(chunk, {stream: true}) : decoder.decode()}
      catch {throw new Refusal('File is not valid UTF-8')}
    }
    const observed = await this.#scan(path, signal, chunk => add(decode(chunk)))
    add(decode())
    if (length) finish()
    if (oversized !== undefined) throw new Refusal(`Text line ${offset} contains ${oversized} bytes; the read limit is ${maxBytes}. Process large data with code and return selected fields; use this workspace's media reader for media. Do not repeat this unchanged text read.`)
    const end = offset + taken.length
    return { path, content: taken.join(''), version: observed.version, bytes: observed.bytes, total_lines: index, offset,
      ...(end < index ? { next: end } : {}) }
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
      for (const {oldText, newText} of edits) for (const value of [oldText, newText])
        if (typeof value !== 'string' || Buffer.from(value).toString('utf8') !== value || value.includes('\0')) throw new Refusal('Expected UTF-8 text')
      const target = await this.path(path)
      const prior = await this.#observe(path, signal)
      this.#checkVersion(version, prior.version)
      const staging = await mkdtemp(join(dirname(target), '.berry-edit-'))
      try {
        // Each edit is one streamed pass over the previous result, so edits
        // apply in order and nothing is written unless every edit applies.
        let source = target, result = {bytes: prior.bytes, version: prior.version}
        for (const [index, edit] of edits.entries()) {
          const output = join(staging, String(index))
          result = await this.#replace(source, output, edit, index, path, prior.mode, index === 0, signal)
          source = output
        }
        await this.path(path)
        await this.#confirm(path, version, prior, signal)
        signal.throwIfAborted()
        await rename(source, target)
        return { path, version: result.version, bytes: result.bytes }
      } finally { await rm(staging, { recursive: true, force: true }) }
    })
  }

  // One edit over a streamed file. Its occurrences are counted overlapping, as
  // indexOf finds them, and replaced non-overlapping, as split and join do; a
  // valid UTF-8 needle matches its bytes only on character boundaries.
  async #replace(source: string, output: string, {oldText, newText, replaceAll}: Edit, index: number, path: string, mode: number,
    text: boolean, signal: AbortSignal) {
    const needle = Buffer.from(oldText), replacement = Buffer.from(newText), decoder = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true})
    const refuse = (reason: string) => new Refusal(`Edit ${index}: oldText must match ${replaceAll ? 'at least once' : 'exactly once'} in ${JSON.stringify(path)}; ${reason}. No edits were written. Read the current file before editing again. Edits in a batch apply in order.`)
    if (!oldText) throw refuse('it is empty')
    const read = async function* () {
      const handle = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW)
      try {
        const buffer = Buffer.alloc(1_048_576)
        for (;;) {
          signal.throwIfAborted()
          const {bytesRead} = await handle.read(buffer, 0, buffer.length, null)
          if (!bytesRead) return
          yield buffer.subarray(0, bytesRead)
        }
      } finally { await handle.close() }
    }
    // A match can span two reads: keep the bytes that could still begin one.
    const tail = needle.length - 1
    let carry = Buffer.alloc(0), found = 0
    for await (const chunk of read()) {
      if (text) {
        if (chunk.includes(0)) throw new Refusal('Binary files are not supported')
        try { decoder.decode(chunk, {stream: true}) } catch { throw new Refusal('File is not valid UTF-8') }
      }
      const window = Buffer.concat([carry, chunk])
      for (let at = window.indexOf(needle); at >= 0; at = window.indexOf(needle, at + 1)) {
        if (++found > 1 && !replaceAll) throw refuse('multiple matches were found; include enough surrounding text to identify one occurrence, or set replaceAll to replace every one')
      }
      carry = Buffer.from(window.subarray(Math.max(0, window.length - tail)))
    }
    if (text) try { decoder.decode() } catch { throw new Refusal('File is not valid UTF-8') }
    if (!found) throw refuse('no match was found')
    const handle = await open(output, 'wx', mode), hash = createHash('sha256'), pending: Uint8Array[] = []
    let bytes = 0, queued = 0
    // Output leaves in whole chunks, however many replacements it holds.
    const flush = async () => {
      if (!queued) return
      this.#disk?.observe()
      await handle.write(Buffer.concat(pending, queued))
      pending.length = 0; queued = 0
    }
    const write = async (part: Uint8Array) => {
      if (!part.length) return
      hash.update(part); bytes += part.length
      pending.push(part); queued += part.length
      if (queued >= 1_048_576) await flush()
    }
    try {
      let rest = Buffer.alloc(0), replaced = false
      for await (const chunk of read()) {
        const window = Buffer.concat([rest, chunk])
        let from = 0
        for (let at = replaced && !replaceAll ? -1 : window.indexOf(needle); at >= 0; at = replaceAll ? window.indexOf(needle, from) : -1) {
          await write(window.subarray(from, at)); await write(replacement)
          from = at + needle.length; replaced = true
        }
        const keep = replaced && !replaceAll ? window.length : Math.max(from, window.length - tail)
        await write(window.subarray(from, keep))
        rest = Buffer.from(window.subarray(keep))
      }
      await write(rest)
      await flush()
      await handle.sync()
    } finally { await handle.close() }
    return { bytes, version: `sha256:${hash.digest('hex')}` }
  }

  // A directory retained value by value through put. Each file streams page by
  // page, so neither a file nor the snapshot is ever held whole.
  capture(path: string, put: (value: Json) => Promise<string>, signal: AbortSignal, limits: DirectoryLimits = directoryLimits) {
    limits = immutable(limits)
    return this.#serialize(async () => {
      const budget = new DirectoryBudget(limits)
      let bytes = 0
      const capture = async (path: string, depth: number): Promise<string> => {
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
        const children: Json[] = []
        for (const name of names) {
          const child = join(path, name), stat = await lstat(await this.path(child))
          if (stat.isDirectory()) children.push({ name, value: reference(await capture(child, depth + 1)) })
          else {
            budget.file()
            const node = await retainFileNode(put, this.stream(child, fileLimits.bytes, signal), name, Boolean(stat.mode & 0o111), signal)
            bytes += stat.size
            children.push({ name, value: reference(await put(node)) })
          }
        }
        const after = await lstat(await this.directory(path))
        if (before.dev !== after.dev || before.ino !== after.ino || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) {
          throw new Refusal('Directory changed during capture')
        }
        return put({ type: 'directory', children })
      }
      const root = await capture(path, 0)
      signal.throwIfAborted()
      return { root, ...budget.totals, bytes }
    })
  }

  // The graph's whole shape is read before anything is created; files stream
  // into a staged directory that appears only once every file is complete.
  restore(path: string, read: (ref: string) => Json | Promise<Json>, root: string, signal: AbortSignal, limits: DirectoryLimits = directoryLimits) {
    signal.throwIfAborted()
    return this.#serialize(async () => {
      const { directory, root: _, ...totals } = await readRetainedDirectory(read, root, limits)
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
      let bytes = 0
      try {
        const write = async (directory: Directory, path: string): Promise<void> => {
          for (const child of directory.children) {
            signal.throwIfAborted()
            const target = join(path, child.name)
            if (child.value.type === 'directory') {
              await mkdir(target, { mode: 0o700 })
              await write(child.value, target)
              continue
            }
            const file = child.value, hash = createHash('sha256')
            const handle = await open(target, 'wx', file.executable ? 0o700 : 0o600)
            try {
              for await (const chunk of directoryFile(read, file, signal)) {
                this.#disk?.observe()
                hash.update(chunk); bytes += chunk.length
                await handle.write(chunk)
              }
              if ('file' in file && `sha256:${hash.digest('hex')}` !== file.file.sha256) throw new Error('Retained directory file digest mismatch')
              await handle.sync()
            } finally { await handle.close() }
          }
        }
        await write(directory, staging)
        await absent()
        signal.throwIfAborted()
        await rename(staging, target)
        return { path, root, ...totals, bytes }
      } finally { await rm(staging, { recursive: true, force: true }) }
    })
  }

  #serialize<T>(work: () => Promise<T>): Promise<T> {
    const result = this.#writes.then(work)
    this.#writes = result.catch(() => {})
    return result
  }

  async close(): Promise<void> { await this.#writes }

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

  // Streams a regular file to visit; a change during the read refuses.
  async #scan(path: string, signal: AbortSignal, visit: (chunk: Buffer) => void): Promise<Observed> {
    const target = await this.path(path)
    signal.throwIfAborted()
    const handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const before = await handle.stat()
      if (!before.isFile()) throw new Refusal('Expected a regular file')
      const buffer = Buffer.alloc(1_048_576), hash = createHash('sha256')
      let bytes = 0
      for (;;) {
        signal.throwIfAborted()
        const {bytesRead} = await handle.read(buffer, 0, buffer.length, null)
        if (!bytesRead) break
        const chunk = buffer.subarray(0, bytesRead)
        bytes += bytesRead; hash.update(chunk); visit(chunk)
      }
      const after = await handle.stat(), current = await lstat(target)
      if (bytes !== before.size || before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs
        || current.dev !== after.dev || current.ino !== after.ino) throw new Refusal('File changed during read')
      return {version: `sha256:${hash.digest('hex')}`, bytes, mode: before.mode & 0o777, dev: after.dev, ino: after.ino, mtimeMs: after.mtimeMs, ctimeMs: after.ctimeMs}
    } finally { await handle.close() }
  }

  #observe(path: string, signal: AbortSignal): Promise<Observed> {return this.#scan(path, signal, () => {})}

  // The file a replacement read must still be the file it replaces. An
  // untouched file is; a touched one is read again and must keep its version.
  async #confirm(path: string, version: string, prior: Observed, signal: AbortSignal): Promise<void> {
    const current = await lstat(await this.path(path))
    if (current.isFile() && current.dev === prior.dev && current.ino === prior.ino && current.size === prior.bytes
      && current.mtimeMs === prior.mtimeMs && current.ctimeMs === prior.ctimeMs) return
    this.#checkVersion(version, (await this.#observe(path, signal)).version)
  }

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
    if (bytes.toString('utf8') !== content || content.includes('\0')) throw new Refusal('Expected UTF-8 text')
    const resolved = this.#resolve(path)
    // One queued mutation owns parent creation and file publication. A versioned
    // replacement must still find the observed file; it cannot create a new tree.
    if (version === undefined && resolved !== this.root) await this.#createDirectory(dirname(resolved), signal)
    const target = await this.path(path, true)
    const absent = async () => {
      const exists = await lstat(target).then(() => true, error => {
        if (error.code === 'ENOENT') return false
        throw error
      })
      if (exists) throw new Refusal(`Destination exists: ${JSON.stringify(path)}. Pass the complete version from its last successful read, write or edit; read the current file if you no longer have it. Use this workspace's text editor for a small correction. Do not delete and recreate the file to bypass version checks.`)
    }
    const prior = version === undefined ? undefined : await this.#observe(path, signal)
    if (prior) this.#checkVersion(version!, prior.version); else await absent()
    const mode = prior?.mode ?? 0o600
    const staging = await mkdtemp(join(dirname(target), '.berry-write-'))
    try {
      const staged = join(staging, 'content')
      const handle = await open(staged, 'wx', mode)
      try {
        await handle.writeFile(bytes)
        await handle.sync()
      } finally { await handle.close() }
      await this.path(path, true)
      if (prior) await this.#confirm(path, version!, prior, signal); else await absent()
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
