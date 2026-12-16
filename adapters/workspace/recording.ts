import {createHash} from 'node:crypto'
import {chmod, mkdir, open} from 'node:fs/promises'
import {isAbsolute, join} from 'node:path'
import type {Recording, RecordedFiles} from '../../runtime/history/recording.ts'
import type {FileReader, PreparedFile} from '../../runtime/memory/file.ts'
import {isDigest} from '../../runtime/memory/reference.ts'
import {isObject} from '../../utils/object.ts'
import {decodeUtf8} from '../../utils/utf8.ts'
import {Refusal} from '../refusal.ts'
import {fileVersion} from './file-version.ts'
import type {TreeEntry, Workspace} from './workspace.ts'

// Each change set is one staged History file. Changed bytes come first,
// followed by an index and its length. Loading an old cut reads only the
// indexes and the ranges that are still live. Empty folders are entries too.
type File = Readonly<{offset: number; size: number; digest: string}>
type Entry = Readonly<{mode: number; file?: File}>
type Located = Entry & Readonly<{root: string}>
type Change = readonly [string, Entry | null]
const mediaType = 'application/vnd.berry.workspace'
const invalid = () => new Refusal('Invalid workspace checkpoint')
const unsigned = (v: unknown): v is number => Number.isSafeInteger(v) && Number(v) >= 0

async function range(source: FileReader, offset: number, bytes: number, signal: AbortSignal) {
  return Buffer.concat(await Array.fromAsync(source.read(offset, bytes, signal)))
}

async function material(files: RecordedFiles, signal: AbortSignal) {
  const sources = new Map<string, FileReader>(), entries = new Map<string, Located>(), seen = new Set<string>()
  let root: string | null = files.root
  while (root) {
    signal.throwIfAborted()
    if (sources.has(root)) throw invalid()
    const source = await files.open(root, signal)
    sources.set(root, source)
    if (source.mediaType !== mediaType || source.size < 4) throw invalid()
    const end = source.size - 4
    const length = (await range(source, end, 4, signal)).readUInt32BE()
    if (length > end) throw invalid()
    const index: unknown = JSON.parse(decodeUtf8(await range(source, end - length, length, signal)))
    if (!isObject(index) || index.previous !== null && !isDigest(index.previous) || !Array.isArray(index.changes)) throw invalid()
    let offset = 0
    for (const pair of index.changes) {
      if (!Array.isArray(pair) || pair.length !== 2) throw invalid()
      const [path, entry] = pair
      if (typeof path !== 'string' || isAbsolute(path) || path.includes('\\') || path.includes('\0')
        || path.split('/').some(part => !part || part === '.' || part === '..')) throw invalid()
      if (entry !== null) {
        if (!isObject(entry) || !unsigned(entry.mode) || entry.mode > 0o777) throw invalid()
        const file = entry.file
        if (file !== undefined) {
          if (!isObject(file) || !unsigned(file.size) || file.offset !== offset || !isDigest(file.digest)) throw invalid()
          offset += file.size
        }
        if (!seen.has(path)) entries.set(path, {root, mode: entry.mode, ...(file && {file: file as File})})
      }
      seen.add(path)
    }
    if (offset !== end - length) throw invalid()
    root = index.previous
  }
  return {entries, sources}
}

export class WorkspaceRecording implements Recording {
  readonly pin: {root: string; version: string}
  readonly #workspace: Workspace
  #entries: ReadonlyMap<string, Entry>
  #stamps = new Map<string, TreeEntry>()

  constructor(workspace: Workspace, entries: ReadonlyMap<string, Entry> = new Map()) {
    this.#workspace = workspace
    this.pin = Object.freeze({root: workspace.root, version: workspace.version})
    this.#entries = entries
  }

  static async resume(workspace: Workspace, files: RecordedFiles, signal: AbortSignal) {
    return new WorkspaceRecording(workspace, (await material(files, signal)).entries)
  }

  static async fork(owner: Workspace, name: string, files: RecordedFiles, signal: AbortSignal) {
    const {entries, sources} = await material(files, signal)
    await owner.publishDirectory(name, async (stage, check) => {
      const directories = [...entries].filter(([, entry]) => !entry.file).sort(([a],[b]) => a.length - b.length)
      for (const [path] of directories) {
        check()
        await mkdir(join(stage, path), {mode: 0o700})
      }
      for (const [path, {root, mode, file}] of entries) {
        if (!file) continue
        check()
        const handle = await open(join(stage, path), 'wx', 0o600)
        try {
          const hash = createHash('sha256')
          for await (const chunk of sources.get(root)!.read(file.offset, file.size, signal)) {
            hash.update(chunk)
            await handle.writeFile(chunk, {signal})
          }
          if ('sha256:' + hash.digest('hex') !== file.digest) throw invalid()
          await handle.chmod(mode)
          await handle.sync()
        } finally {await handle.close()}
      }
      for (const [path, {mode}] of directories.reverse()) await chmod(join(stage, path), mode)
    }, signal)
    return entries
  }

  async capture(save: Parameters<Recording['capture']>[0], signal: AbortSignal, previous: string | null) {
    const workspace = this.#workspace
    let pending: PreparedFile | undefined
    try {
      return await workspace.snapshot(async (staged, confirm) => {
        const tree = await workspace.tree('.', staged, signal)
        const entries = new Map(this.#entries)
        const changes: Change[] = []
        const changed = new Set<string>()
        for (const path of entries.keys()) if (!tree.has(path)) {
          changes.push([path, null])
          entries.delete(path)
        }
        for (const [path, item] of tree) {
          const prior = this.#entries.get(path)
          if (prior && prior.mode === item.mode) {
            if (item.size === null && !prior.file) continue
            if (prior.file && prior.file.size === item.size) {
              if (this.#stamps.get(path)?.stamp === item.stamp) continue
              // A new inode or a restored checkout can contain the same bytes.
              const reader = await workspace.file(path, signal)
              try {if (await fileVersion(reader, signal) === prior.file.digest) continue}
              finally {await reader.close()}
            }
          }
          changed.add(path)
        }
        async function* delta() {
          let offset = 0
          for (const path of changed) {
            signal.throwIfAborted()
            const {mode, size} = tree.get(path)!
            let file: File | undefined
            if (size !== null) {
              const hash = createHash('sha256')
              const reader = await workspace.file(path, signal)
              try {
                if (size !== reader.size) throw new Refusal('File changed during capture')
                for await (const chunk of reader.read(0, size, signal)) {hash.update(chunk); yield chunk}
              } finally {await reader.close()}
              file = {size, offset, digest: 'sha256:' + hash.digest('hex')}
              offset += size
            }
            const entry = {mode, ...(file && {file})}
            changes.push([path, entry])
            entries.set(path, entry)
          }
          const index = Buffer.from(JSON.stringify({previous, changes}))
          const length = Buffer.alloc(4)
          length.writeUInt32BE(index.length)
          yield index
          yield length
        }
        if (!previous || changed.size || changes.length)
          pending = await save(delta(), {filename: 'workspace', mediaType}, signal)
        const after = await workspace.tree('.', staged, signal)
        confirm()
        if (tree.size !== after.size || [...tree].some(([key, item]) => after.get(key)?.stamp !== item.stamp))
          throw new Refusal('Workspace changed during capture')
        const file = pending
        if (!file) {this.#stamps = tree; return}
        return {file, accept: () => {
          this.#entries = entries
          this.#stamps = tree
        }}
      }, signal)
    } catch (error) {await pending?.discard(); throw error}
  }
}
