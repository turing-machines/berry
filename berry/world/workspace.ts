import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import type { Files, FileStat } from "./files.ts"

/** The bounds of what the world keeps of its files: bytes retained at birth in all, bytes per file, entries surveyed. */
export type WorkspaceBounds = Readonly<{ bytes: number; fileBytes: number; entries: number }>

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
  readonly #seen = new Map<string, Seen>()
  /** The last survey after a line, by path: what absorb reads the changed files' sizes and times from. */
  #after: Map<string, FileStat> | undefined

  constructor(files: Files, bounds: WorkspaceBounds) {
    this.#files = files
    this.#bounds = bounds
  }

  /** The world at birth: every regular file within the bounds is appended to the record, seen as it stands. */
  retain(memory: Memory): Readonly<{ files: number; bytes: number; skipped: number; partial: boolean }> {
    const surveyed = this.survey()
    if (surveyed === undefined) return { files: 0, bytes: 0, skipped: 0, partial: false }
    let bytes = 0, files = 0, skipped = 0
    for (const stat of surveyed.files) {
      if (stat.size > this.#bounds.fileBytes || bytes + stat.size > this.#bounds.bytes) { skipped += 1; continue }
      const value = this.#files.read(stat.path)
      if (value === undefined || value.kind !== "file") continue
      let data: Uint8Array
      try { data = value.read() } catch { skipped += 1; continue }
      this.#seen.set(stat.path, { address: memory.append(data, []), size: stat.size, mtimeMs: stat.mtimeMs })
      bytes += data.length
      files += 1
    }
    return { files, bytes, skipped, partial: surveyed.partial }
  }

  /** The address a file's bytes were last seen at, when the machine has seen them; the road the file's own tools
   * take to know a write is not blind. */
  seen(path: string): Address | undefined {
    const stat = this.#files.stat?.(path)
    return stat === undefined ? undefined : this.#seen.get(stat.path)?.address
  }

  /** A file the machine read or wrote stands at this address, as of now. */
  saw(path: string, address: Address): void {
    const stat = this.#files.stat?.(path)
    if (stat !== undefined) this.#seen.set(stat.path, { address, size: stat.size, mtimeMs: stat.mtimeMs })
  }

  /** The files of the workspace now, by path, size and time; absent where the computer cannot survey. */
  survey(): Readonly<{ files: readonly FileStat[]; partial: boolean }> | undefined {
    return this.#files.survey?.(this.#bounds.entries)
  }

  /** What a line did to the files: created, changed (size or time moved) and removed, each change and removal with
   * the address of what stood when the machine had seen it. */
  changes(before: Readonly<{ files: readonly FileStat[]; partial: boolean }>, after: Readonly<{ files: readonly FileStat[]; partial: boolean }>): Changes {
    const was = new Map(before.files.map((stat) => [stat.path, stat] as const))
    const is = new Map(after.files.map((stat) => [stat.path, stat] as const))
    const stood = (stat: FileStat): Readonly<{ stood?: Address; earlier?: Address }> => {
      const seen = this.#seen.get(stat.path)
      if (seen === undefined) return {}
      return seen.size === stat.size && seen.mtimeMs === stat.mtimeMs ? { stood: seen.address } : { earlier: seen.address }
    }
    const created = [...is.values()].filter((stat) => !was.has(stat.path)).sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0).map((stat) => ({ path: stat.path, size: stat.size }))
    const removed = [...was.values()].filter((stat) => !is.has(stat.path)).map((stat) => ({ path: stat.path, size: stat.size, ...stood(stat) }))
    this.#after = is
    const changed = [...was.values()].filter((stat) => { const now = is.get(stat.path); return now !== undefined && (now.size !== stat.size || now.mtimeMs !== stat.mtimeMs) }).map((stat) => ({ path: stat.path, size: is.get(stat.path)!.size, ...stood(stat) }))
    return { created, changed, removed, partial: before.partial || after.partial }
  }

  /** The bytes a line wrote are seen: the files it created or changed are appended within the line's bounds, the
   * seen and the smallest first, so a later line that removes or changes them names the address of what stood
   * (db-wal-recovery 2026-09-09: a WAL fixed by cp was consumed by the next open, and the receipt named only the
   * obfuscated version the machine had seen). A changed file whose bytes are the seen bytes stood: its time moved,
   * its content did not, and the receipt says so. Returns the changes with stood decided by content. */
  absorb(memory: Memory, changes: Changes): Changes {
    const after = this.#after
    if (after === undefined) return changes
    const candidates = [...changes.changed.map((change) => ({ path: change.path, seen: change.stood !== undefined || change.earlier !== undefined })), ...changes.created.map((change) => ({ path: change.path, seen: false }))]
      .map((candidate) => ({ ...candidate, stat: after.get(candidate.path) }))
      .filter((candidate): candidate is { path: string; seen: boolean; stat: FileStat } => candidate.stat !== undefined && candidate.stat.size <= this.#bounds.fileBytes)
      .sort((left, right) => Number(right.seen) - Number(left.seen) || left.stat.size - right.stat.size)
    let bytes = 0
    let files = 0
    const stood = new Set<string>()
    for (const candidate of candidates) {
      if (files >= LINE_FILES || bytes + candidate.stat.size > LINE_BYTES) break
      const value = this.#files.read(candidate.path)
      if (value === undefined || value.kind !== "file") continue
      const data = value.read()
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
}
