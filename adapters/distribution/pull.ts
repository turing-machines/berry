import {createHash} from 'node:crypto'
import {createReadStream, type Stats} from 'node:fs'
import {link, lstat, mkdir, open, readdir, rm, symlink} from 'node:fs/promises'
import {posix, dirname, join} from 'node:path'
import {chunkLimit, digest, isLink, locateChunks, readChunk, readChunkInto, scanEntries, separateTrees, type Entry, type Location, type Manifest, type PackageFile, type Platform} from './package.ts'
import {each} from './concurrency.ts'
import {Semaphore} from '../../utils/semaphore.ts'
import {syncDirectory} from '../files/directory-sync.ts'

// The source of the blobs a manifest names: a release feed.
export type Blobs = Readonly<{chunk(name: string, signal: AbortSignal): Promise<Buffer>}>

// Decoded package bytes acquired from the feed versus reused locally. Transport
// compression is outside this owner; these are not wire-byte measurements.
export type Acquisition = Readonly<{bytes: number; cacheBytes: number; durationMs: number}>
type Phase = 'reuse' | 'transfer'
type Reading = {length: number; pending: Promise<Buffer>; location: Location | undefined}

function openWritable(path: string) {
  return open(path, 'r+').catch(error => {if (error.code !== 'EACCES' && error.code !== 'EPERM') throw error})
}

async function matchesFile(path: string, expected: string, held: Stats, signal: AbortSignal, source?: string): Promise<boolean> {
  if (source && held.nlink > 1) {
    const original = await lstat(source).catch(error => {if (error.code !== 'ENOENT') throw error})
    // The source scan already verified this immutable file. A retained link
    // must not open the running installed executable for writing on Windows.
    if (original && original.dev === held.dev && original.ino === held.ino) return true
  }
  const handle = process.platform === 'win32' ? await openWritable(path) : await open(path, 'r')
  if (!handle) return false
  const whole = createHash('sha256')
  try {
    for await (const bytes of createReadStream(path, {fd: handle.fd, autoClose: false, signal})) whole.update(bytes)
    if (whole.digest('hex') !== expected) return false
    // A previous attempt may have written every byte but failed its flush.
    // Matching buffered bytes alone cannot make a resumed package durable.
    await handle.sync()
    return true
  } finally {await handle.close()}
}

// Assemble a package's tree at `target` from what `installation` holds and the
// blobs it lacks. What is installed is read from its bytes, never from a
// record, so drift cannot mislead the assembly; an empty or absent
// installation is a first install. A file the installation holds unchanged
// becomes a hard link: real-time protection already scanned it, while a fresh
// file is scanned on first open (128 s over a fully written package, 1 s over
// links). Every other file is written once, in its place, from chunks a file
// already holds (the installation's, or a verified range this pull wrote), else from
// the feed read ahead of the writer, and is checked against its digest. A
// private staged file supplies every intact chunk at its manifest offset.
// Installed links are immutable.
export async function pull(blobs: Blobs, manifest: Manifest, platform: Platform, installation: string | null, target: string,
  signal: AbortSignal, progress: (value: Readonly<{completed: number; total: number}>, phase: Phase) => void = () => {}): Promise<Acquisition> {
  const started = performance.now()
  let bytes = 0
  signal.throwIfAborted()
  if (installation) separateTrees(installation, target)
  const sources = new Map<string, Location | Reading>()
  const expected = new Map<string, Entry>(), present = new Set([''])
  const levels: Set<string>[] = [new Set([''])]
  let previous = '.', total = 0
  for (const entry of manifest.entries) {
    expected.set(entry.path, entry)
    if (!isLink(entry)) total += entry.size
    let directory = posix.dirname(entry.path)
    if (directory === '.' || directory === previous) continue
    previous = directory
    for (let depth = directory.split('/').length; depth; depth--) {
      const level = levels[depth] ??= new Set<string>()
      if (level.has(directory)) break
      level.add(directory)
      directory = posix.dirname(directory)
    }
  }
  let done = 0
  const advance = (size: number, phase: Phase) => progress({completed: done += size, total}, phase)
  advance(0, 'reuse')
  await mkdir(target, {recursive: true})
  if (!(await lstat(target)).isDirectory()) throw new Error('Package preparation requires a real directory')
  // Inspect parents before their children. A missing directory has a verified
  // real parent and no old entries to reconcile. Sibling names are independent.
  for (const [depth, level] of levels.entries()) {
    const children = levels[depth + 1]
    await each(level, 16, signal, async directory => {
      const root = join(target, directory)
      if (!present.delete(directory)) {await mkdir(root); return}
      for (const held of await readdir(root, {withFileTypes: true})) {
        signal.throwIfAborted()
        const path = directory ? directory + '/' + held.name : held.name, entry = expected.get(path)
        if ((held.isDirectory() && children?.has(path)) || (held.isFile() && entry && !isLink(entry))) present.add(path)
        else await rm(join(target, path), {recursive: true, force: true})
      }
    })
  }
  const written: PackageFile[] = [], partial = new Map<string, number>()
  const prepare = async (entry: Entry, held?: PackageFile) => {
    const path = join(target, entry.path)
    if (isLink(entry)) {await symlink(entry.link, path); return}
    const source = installation && held?.digest === entry.digest && held.executable === entry.executable
      ? join(installation, entry.path) : undefined
    if (present.has(entry.path)) {
      const staged = await lstat(path).catch(error => {if (error.code !== 'ENOENT') throw error})
      if (staged?.isFile() && (platform === 'win32' || !!(staged.mode & 0o111) === !!entry.executable)) {
        if (staged.size === entry.size && await matchesFile(path, entry.digest, staged, signal, source)) {
          locateChunks(sources, entry, path)
          advance(entry.size, 'reuse')
          return
        }
        if (!source && staged.nlink === 1 && staged.size > 0) {
          partial.set(entry.path, staged.size)
          written.push(entry)
          return
        }
      }
      await rm(path, {force: true})
    }
    if (source) {
      try {await link(source, path)}
      catch (error) {
        if (!['EXDEV', 'ENOENT', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
        written.push(entry)
        return
      }
      advance(entry.size, 'reuse')
      return
    }
    written.push(entry)
  }
  // Stage a matching path as soon as its installed bytes have been read.
  // Changed and moved files still share the complete chunk index before transfer.
  if (installation && await lstat(installation).catch(error => {if (error.code !== 'ENOENT') throw error})) {
    await scanEntries(installation, platform, undefined, signal, async held => {
      if (!isLink(held)) locateChunks(sources, held, join(installation, held.path))
      const entry = expected.get(held.path)
      if (!entry) return
      expected.delete(held.path)
      await prepare(entry, isLink(held) ? undefined : held)
    })
  }
  await each(expected.values(), 16, signal, entry => prepare(entry))
  const reads = new Semaphore(16)
  const stop = new AbortController()
  signal = AbortSignal.any([signal, stop.signal])
  if (written.length) advance(0, 'transfer')
  const load = async (name: string, length: number, source: Location | undefined): Promise<Buffer> => {
    const release = await reads.acquire(signal)
    try {
      signal.throwIfAborted()
      if (source) return await readChunk(source.path, source.offset, length, signal)
      const chunk = await blobs.chunk(name, signal)
      if (chunk.length !== length || digest(chunk) !== name) throw new Error('A package chunk differs from its manifest')
      bytes += chunk.length
      return chunk
    } catch (error) {stop.abort(error); throw error}
    finally {release()}
  }
  const read = (name: string, length: number) => {
    const source = sources.get(name)
    if (source && source.length !== length) throw new Error('Conflicting lengths for a package chunk')
    if (source && 'pending' in source) return source.pending
    const pending = load(name, length, source)
    // Read-ahead may fail before the writer reaches this slot. The loader
    // cancels its peers and the writer still observes the original rejection.
    pending.catch(() => {})
    sources.set(name, {length, pending, location: source})
    return pending
  }
  try {
    await each(written, 16, signal, async file => {
      const ahead: Promise<Buffer>[] = []
      try {
        const path = join(target, file.path)
        let size = partial.get(file.path)
        const retained = size === undefined ? undefined : await openWritable(path)
        if (size !== undefined && !retained) {
          // A read-only candidate can still be replaced in the private staging directory.
          await rm(path, {force: true})
          size = undefined
        }
        const whole = createHash('sha256'), handle = retained ?? await open(path, 'wx', file.executable ? 0o755 : 0o644)
        try {
          let next = 0, offset = 0
          const accept = (chunk: Buffer, reading?: Promise<Buffer>) => {
            const [name, length] = file.chunks[next++]!, source = sources.get(name)
            // Release a shared buffer once its bytes have a readable location.
            // A later writer of the same bytes may already be sharing another read.
            if (!source || 'pending' in source && source.pending === reading)
              sources.set(name, source?.location ?? {path, offset, length})
            whole.update(chunk)
            offset += length
          }
          const fill = async (end: number) => {
            let requested = next
            const request = () => {const [name, length] = file.chunks[requested++]!; ahead.push(read(name, length))}
            while (requested < end && ahead.length < 16) request()
            while (ahead.length) {
              const reading = ahead.shift()!, bytes = await reading
              if (requested < end) request()
              for (let written = 0; written < bytes.length;) {
                signal.throwIfAborted()
                const {bytesWritten} = await handle.write(bytes, written, bytes.length - written, offset + written)
                if (!bytesWritten) throw new Error('No bytes written to the package staging file')
                written += bytesWritten
              }
              accept(bytes, reading)
              advance(bytes.length, 'transfer')
            }
          }
          if (size !== undefined) {
            let position = 0, reused = 0, buffer: Buffer | undefined
            for (let index = 0; index < file.chunks.length; index++) {
              const [name, length] = file.chunks[index]!
              if (position + length > size) break
              buffer ??= Buffer.allocUnsafe(Math.min(size, chunkLimit))
              const bytes = buffer.subarray(0, length)
              await readChunkInto(handle, bytes, position, signal)
              position += length
              if (digest(bytes) !== name) continue
              // Fill the preceding gap before this intact range joins the whole-file hash.
              if (next < index) await fill(index)
              accept(bytes)
              reused += length
            }
            advance(reused, 'transfer')
          }
          if (next < file.chunks.length) await fill(file.chunks.length)
          if (whole.digest('hex') !== file.digest) throw new Error('An assembled package file differs from its manifest')
          if (size !== undefined && size > file.size) await handle.truncate(file.size)
          await handle.sync()
        } finally {await handle.close()}
      } catch (error) {stop.abort(error); throw error}
      finally {await Promise.allSettled(ahead)}
    })
  } catch (error) {throw signal.aborted ? signal.reason : error}
  // Publish a receipt only after data and newly created names reach the
  // filesystem's persistence boundary. Windows file flushing is supported;
  // directory durability follows the platform's existing directory owner.
  for (const level of levels.reverse())
    await each(level, 16, signal, directory => syncDirectory(join(target, directory)))
  await syncDirectory(dirname(target))
  signal.throwIfAborted()
  return {bytes, cacheBytes: total - bytes, durationMs: performance.now() - started}
}
