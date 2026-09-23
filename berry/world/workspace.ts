import { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { decodeJson, encodeJson, isJsonObject } from "../utils/json.ts"
import type { Files, FileStat } from "./files.ts"

/** The bounds of what the world keeps of its files: bytes retained at birth in all, bytes per file, entries surveyed. */
export type WorkspaceBounds = Readonly<{ bytes: number; fileBytes: number; entries: number }>

/** Where the machine keeps, across power-ons, the address of what it last saw of its files. The record holds the
 * rest: one Block whose edges are every file's bytes, so an address it names stood when it was appended. */
export type SeenPointer = Readonly<{ read(): Address | undefined; write(address: Address): void }>

/** What one line's changes are retained within: files and bytes per line, the smallest and the seen first. */
const LINE_FILES = 20
const LINE_BYTES = 8 * 1024 * 1024

/** A file the machine has seen: the address of its bytes as last seen, and the size and time they were seen at. */
type Seen = Readonly<{ address: Address; size: number; mtimeMs: number }>

/** A file a line created, changed or removed; `stood` is the address of its bytes as the machine last saw them when
 * the file on disk before the line was what the machine saw, `earlier` when the machine saw an older version. */
export type FileChange = Readonly<{ path: string; size: number; stood?: Address; earlier?: Address }>

export type Changes = Readonly<{ created: readonly FileChange[]; changed: readonly FileChange[]; removed: readonly FileChange[]; partial: boolean }>

/** The world's files as the machine has seen them. No act of the model on the computer's files is irreversible
 * from the record: the workspace's files at birth are appended within the bounds, a file read or written is seen at
 * the address of its bytes, and a line's receipt names what it created, changed or removed with the address of what
 * stood (db-wal-recovery 2026-09-09: an open unlinked the file the machine had listed; eleven runs searched the
 * record for a copy it never held). What the world did to its files is the world's fact, observed at the boundary
 * by a survey before and after the line, never inferred from the command. */
export class Workspace {
  readonly #files: Files
  readonly #bounds: WorkspaceBounds
  readonly #pointer: SeenPointer | undefined
  readonly #seen = new Map<string, Seen>()

  constructor(files: Files, bounds: WorkspaceBounds, pointer?: SeenPointer) {
    this.#files = files
    this.#bounds = bounds
    this.#pointer = pointer
  }

  /** The world at birth: every regular file within the bounds is appended to the record, seen as it stands. A file
   * whose size and time stand as the last birth saw them is known by that stat alone, its bytes never read again: the
   * bytes cross the computer's boundary only when they changed (Stan staging trace 2026-09-23: every boot read 57 MB
   * through the sandbox bridge to append Blocks that already stood, 14–22 s). `read` counts the files whose bytes
   * crossed. The same files are retained either way; the pointer only spares the reading. */
  async retain(memory: Memory): Promise<Readonly<{ files: number; bytes: number; read: number; skipped: number; partial: boolean }>> {
    const surveyed = await this.survey()
    if (surveyed === undefined) return { files: 0, bytes: 0, read: 0, skipped: 0, partial: false }
    const known = this.#known(memory)
    let bytes = 0, files = 0, read = 0, skipped = 0
    for (const stat of surveyed.files) {
      const held = known.get(stat.path)
      if (held !== undefined && held.size === stat.size && held.mtimeMs === stat.mtimeMs && stat.size <= Math.min(this.#bounds.fileBytes, this.#bounds.bytes - bytes)) {
        this.#seen.set(stat.path, held)
        bytes += stat.size
        files += 1
        continue
      }
      const data = await this.#read(stat, this.#bounds.bytes - bytes)
      if (data === undefined) { skipped += 1; continue }
      this.#seen.set(stat.path, { address: memory.append(data, []), size: stat.size, mtimeMs: stat.mtimeMs })
      bytes += data.length
      files += 1
      read += 1
    }
    this.#remember(memory)
    return { files, bytes, read, skipped, partial: surveyed.partial }
  }

  /** What the last birth saw, from the Block the pointer names; nothing when it names no standing, well-formed Block,
   * which costs one full reading and never a wrong address. A failing Memory is not hidden. */
  #known(memory: Memory): ReadonlyMap<string, Seen> {
    const at = this.#pointer?.read()
    const block = at === undefined ? undefined : memory.get(at)
    if (block === undefined) return new Map()
    const edges = new Set(block.edges.map(String))
    try {
      const value = decodeJson(block.data())
      if (!isJsonObject(value) || !Array.isArray(value["files"])) return new Map()
      return new Map(value["files"].flatMap(entry => {
        if (!isJsonObject(entry) || typeof entry["path"] !== "string" || typeof entry["size"] !== "number" || typeof entry["mtimeMs"] !== "number" || typeof entry["address"] !== "string" || !edges.has(entry["address"])) return []
        return [[entry["path"], { address: Address.parse(entry["address"]), size: entry["size"], mtimeMs: entry["mtimeMs"] }] as const]
      }))
    } catch { return new Map() }
  }

  /** The files this birth saw, as one Block whose edges are their bytes, named by the pointer for the next birth. */
  #remember(memory: Memory): void {
    if (this.#pointer === undefined) return
    const files = [...this.#seen].sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
      .map(([path, seen]) => ({ path, size: seen.size, mtimeMs: seen.mtimeMs, address: seen.address.toString() }))
    this.#pointer.write(memory.append(encodeJson({ files }), [...this.#seen.values()].map(seen => seen.address)))
  }

  /** The address a file's bytes were last seen at, when the machine has seen them; the road the file's own tools
   * take to know a write is not blind. */
  async seen(path: string): Promise<Address | undefined> {
    const stat = await this.#files.stat?.(path)
    return stat === undefined ? undefined : this.#seen.get(stat.path)?.address
  }

  /** A file the machine read or wrote stands at this address, as of now. */
  async saw(path: string, address: Address): Promise<void> {
    const stat = await this.#files.stat?.(path)
    if (stat !== undefined) this.#seen.set(stat.path, { address, size: stat.size, mtimeMs: stat.mtimeMs })
  }

  /** The files of the workspace now, by path, size and time; absent where the computer cannot survey. */
  async survey(): Promise<Readonly<{ files: readonly FileStat[]; partial: boolean }> | undefined> {
    return this.#files.survey?.(this.#bounds.entries)
  }

  /** What a line did to the files: created, changed (size or time moved) and removed, each change and removal with
   * the address of what stood when the machine had seen it. */
  async absorb(memory: Memory, before: Readonly<{ files: readonly FileStat[]; partial: boolean }>, after: Readonly<{ files: readonly FileStat[]; partial: boolean }>): Promise<Changes> {
    const was = new Map(before.files.map((stat) => [stat.path, stat] as const))
    const is = new Map(after.files.map((stat) => [stat.path, stat] as const))
    const version = (stat: FileStat): Readonly<{ stood?: Address; earlier?: Address }> => {
      const seen = this.#seen.get(stat.path)
      if (seen === undefined) return {}
      return seen.size === stat.size && seen.mtimeMs === stat.mtimeMs ? { stood: seen.address } : { earlier: seen.address }
    }
    const created = [...is.values()].filter((stat) => !before.partial && !was.has(stat.path)).sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0).map((stat) => ({ path: stat.path, size: stat.size }))
    const removed = [...was.values()].filter((stat) => !after.partial && !is.has(stat.path)).map((stat) => ({ path: stat.path, size: stat.size, ...version(stat) }))
    const changed = [...was.values()].filter((stat) => { const now = is.get(stat.path); return now !== undefined && (now.size !== stat.size || now.mtimeMs !== stat.mtimeMs) }).map((stat) => ({ path: stat.path, size: is.get(stat.path)!.size, ...version(stat) }))
    const changes = { created, changed, removed, partial: before.partial || after.partial }
    const candidates = [...changes.changed.map((change) => ({ path: change.path, seen: change.stood !== undefined || change.earlier !== undefined })), ...changes.created.map((change) => ({ path: change.path, seen: false }))]
      .map((candidate) => ({ ...candidate, stat: is.get(candidate.path) }))
      .filter((candidate): candidate is { path: string; seen: boolean; stat: FileStat } => candidate.stat !== undefined && candidate.stat.size <= this.#bounds.fileBytes)
      .sort((left, right) => Number(right.seen) - Number(left.seen) || left.stat.size - right.stat.size)
    let bytes = 0
    let files = 0
    const stood = new Set<string>()
    for (const candidate of candidates) {
      if (files >= LINE_FILES) break
      const data = await this.#read(candidate.stat, LINE_BYTES - bytes)
      if (data === undefined) continue
      const address = memory.append(data, [])
      const seen = this.#seen.get(candidate.path)
      if (seen !== undefined && seen.address.equals(address)) stood.add(candidate.path)
      this.#seen.set(candidate.path, { address, size: candidate.stat.size, mtimeMs: candidate.stat.mtimeMs })
      bytes += data.length
      files += 1
    }
    if (stood.size === 0) return changes
    return { ...changes, changed: changes.changed.map((change) => stood.has(change.path) && change.earlier !== undefined ? { path: change.path, size: change.size, stood: change.earlier } : change) }
  }

  /** A survey is not a file lock. External races skip retention; Memory append remains outside this boundary. */
  async #read(stat: FileStat, remaining: number): Promise<Uint8Array | undefined> {
    const limit = Math.min(this.#bounds.fileBytes, remaining)
    if (stat.size > limit) return undefined
    try {
      const value = await this.#files.read(stat.path)
      if (value === undefined || value.kind !== "file" || value.size !== stat.size) return undefined
      const data = await value.read()
      return data.length === stat.size && data.length <= limit ? data : undefined
    } catch { return undefined }
  }
}
