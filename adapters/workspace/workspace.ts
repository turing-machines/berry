import { compare } from '../../utils/string.ts'
import { constants, realpathSync, statSync } from 'node:fs'
import { lstat, open, opendir, mkdtemp, mkdir, link, rename, rm } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { digest, encode } from '../../machine/memory/value.ts'
import { buildDirectory, readDirectory, directoryName, DirectoryBudget, type Directory } from './directory.ts'

// Refusals precede publication. Other IO failures may have an uncertain effect.
export class Refusal extends Error {}

export class Workspace {
  readonly root: string
  readonly version: string
  readonly maxBytes = 1_048_576
  readonly #identity: string
  #writes: Promise<unknown> = Promise.resolve()

  constructor(root: string) {
    this.root = realpathSync(root)
    const stat = statSync(this.root)
    if (!stat.isDirectory()) throw new Error('Workspace must be an existing directory')
    this.#identity = `${stat.dev}:${stat.ino}`
    this.version = digest(encode({ implementation: 1, root: this.root, identity: this.#identity, maxBytes: this.maxBytes }))
  }

  async path(path: string, absent = false): Promise<string> {
    if (typeof path !== 'string' || !path || path.includes('\0') || isAbsolute(path)) throw new Refusal('Expected a relative workspace path')
    const target = resolve(this.root, path), rel = relative(this.root, target)
    if (rel === '..' || rel.startsWith(`..${sep}`)) throw new Refusal('Path leaves the workspace')
    const root = await lstat(this.root)
    if (!root.isDirectory() || `${root.dev}:${root.ino}` !== this.#identity) throw new Refusal('Workspace root has changed')
    const parts = rel ? rel.split(sep) : []
    let current = this.root
    for (const [index, part] of parts.entries()) {
      current = join(current, part)
      const stat = await lstat(current).catch(error => {
        if (absent && index === parts.length - 1 && error.code === 'ENOENT') return undefined
        if (error.code === 'ENOENT') throw new Refusal('Path does not exist')
        throw error
      })
      if (stat && (stat.isSymbolicLink() || !(stat.isDirectory() || stat.isFile()))) throw new Refusal('Links and special files are not supported')
      if (stat && index < parts.length - 1 && !stat.isDirectory()) throw new Refusal('Parent is not a directory')
    }
    return target
  }

  async directory(path = '.'): Promise<string> {
    const target = await this.path(path)
    if (!(await lstat(target)).isDirectory()) throw new Refusal('Expected a directory')
    return target
  }

  async list(path: string, limit: number, signal: AbortSignal) {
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
    return { path, entries, truncated }
  }

  async bytes(path: string, signal: AbortSignal) {
    const target = await this.path(path)
    signal.throwIfAborted()
    const handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const before = await handle.stat()
      if (!before.isFile() || before.size > this.maxBytes) throw new Refusal('Expected a regular file of at most 1 MiB')
      const buffer = Buffer.alloc(this.maxBytes + 1)
      let bytes = 0
      while (bytes < buffer.length) {
        signal.throwIfAborted()
        const read = await handle.read(buffer, bytes, buffer.length - bytes, null)
        if (!read.bytesRead) break
        bytes += read.bytesRead
      }
      const after = await handle.stat(), current = await lstat(target)
      if (bytes > this.maxBytes) throw new Refusal('File exceeds 1 MiB')
      if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs
        || current.dev !== after.dev || current.ino !== after.ino) throw new Refusal('File changed during read')
      const content = buffer.subarray(0, bytes)
      return { content, version: `sha256:${createHash('sha256').update(content).digest('hex')}`, bytes, mode: before.mode & 0o777 }
    } finally { await handle.close() }
  }

  async read(path: string, signal: AbortSignal) {
    const value = await this.bytes(path, signal)
    let content: string
    try { content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(value.content) }
    catch { throw new Refusal('File is not valid UTF-8') }
    if (content.includes('\0')) throw new Refusal('Binary files are not supported')
    return { ...value, content }
  }

  createDirectory(path: string, signal: AbortSignal) {
    return this.#serialize(async () => {
      signal.throwIfAborted()
      if (!path || path.includes('\0') || isAbsolute(path)) throw new Refusal('Expected a relative workspace path')
      const rel = relative(this.root, resolve(this.root, path))
      if (rel === '..' || rel.startsWith(`..${sep}`)) throw new Refusal('Path leaves the workspace')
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
    })
  }

  async window(path: string, offset: number, limit: number, signal: AbortSignal) {
    const { content, version, bytes } = await this.read(path, signal)
    const lines = content.match(/[^\n]*\n|[^\n]+$/g) ?? []
    const end = Math.min(offset + limit, lines.length)
    return { path, content: lines.slice(offset, end).join(''), version, bytes, total_lines: lines.length, offset,
      ...(end < lines.length ? { next: end } : {}) }
  }

  write(path: string, content: string, version: string | undefined, signal: AbortSignal) {
    return this.#serialize(() => this.#publish(path, content, version, signal))
  }

  edit(path: string, version: string, oldText: string, newText: string, signal: AbortSignal) {
    return this.#serialize(async () => {
      const prior = await this.read(path, signal)
      if (prior.version !== version) throw new Refusal('Version conflict; read the file again')
      const at = prior.content.indexOf(oldText)
      if (!oldText || at < 0 || prior.content.indexOf(oldText, at + 1) >= 0) throw new Refusal('oldText must match exactly once')
      return this.#publish(path, prior.content.slice(0, at) + newText + prior.content.slice(at + oldText.length), version, signal)
    })
  }

  capture(path: string, signal: AbortSignal): Promise<Uint8Array> {
    return this.#serialize(async () => {
      const budget = new DirectoryBudget()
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
            const file = await this.bytes(child, signal)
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
      return buildDirectory(tree)
    })
  }

  restore(path: string, bundle: Uint8Array, signal: AbortSignal) {
    signal.throwIfAborted()
    // Validate the entire graph and expansion allowance before creating anything.
    const { directory, root, ...totals } = readDirectory(bundle)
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

  async #publish(path: string, content: string, version: string | undefined, signal: AbortSignal) {
    signal.throwIfAborted()
    const bytes = Buffer.from(content, 'utf8')
    if (bytes.length > this.maxBytes || bytes.toString('utf8') !== content || content.includes('\0')) throw new Refusal('Expected UTF-8 text of at most 1 MiB')
    const target = await this.path(path, true)
    const check = async () => {
      if (version !== undefined) {
        const prior = await this.read(path, signal)
        if (prior.version !== version) throw new Refusal('Version conflict; read the file again')
        return prior.mode
      }
      const exists = await lstat(target).then(() => true, error => {
        if (error.code === 'ENOENT') return false
        throw error
      })
      if (exists) throw new Refusal('Destination exists; read its version before replacing')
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
      return { path, version: digest(content), bytes: bytes.length }
    } finally { await rm(staging, { recursive: true, force: true }) }
  }
}
