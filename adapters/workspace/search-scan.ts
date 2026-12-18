// Single authoritative implementation of workspace search scanning, used by both
// the bounded main-thread probe / single-file matcher and parallel worker threads.
// Zero repo dependencies outside `./search-literals.ts` so worker startup stays fast.

import {isUtf8} from 'node:buffer'
import {closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync} from 'node:fs'
import {join, sep} from 'node:path'
import {compileBytePrefilter, matchesBytePrefilter, type BytePrefilter} from './search-literals.ts'

export const ignoredSearchDirectories: ReadonlySet<string> = new Set([
  '.git', '.hg', '.svn', 'node_modules', '__pycache__', '.venv', 'venv',
  '.build-cache', '.node-compile-cache', '.tmp', '.cache', '.next', '.nuxt', '.turbo', '.parcel-cache', '.pytest_cache', '.mypy_cache', '.ruff_cache',
])

export type SearchMatch = Readonly<{path: string; line?: number; text?: string}>
export type StagedPath = Readonly<{path: string; dev: number; ino: number}>

export interface SearchQuery {
  readonly mode: 'path' | 'content'
  readonly query: string
  readonly regex: boolean
  readonly maxBytes: number
  readonly rootDev: number | null
  readonly staged: readonly StagedPath[]
}

export interface CompiledQuery {
  readonly mode: 'path' | 'content'
  readonly query: string
  readonly pattern: RegExp | undefined
  readonly textPattern: RegExp | undefined
  readonly prefilter: BytePrefilter | undefined
  readonly maxBytes: number
  readonly rootDev: number | null
  readonly staged: readonly StagedPath[]
}

export interface DirectoryEntry {
  readonly child: string
  readonly full: string
  readonly descend: boolean
  readonly file: boolean
}

export interface ScanBudget {
  remaining: number
  bytes: number
  skipped: number
  readonly limit: number
  readonly matches: SearchMatch[]
}

export type StealJob =
  | Readonly<{kind: 'dir'; folder: string; full: string}>
  | Readonly<{kind: 'files'; items: readonly Readonly<{child: string; full: string; file: boolean}>[]}>

export interface StealOutcome {
  readonly jobIdx: number
  readonly matches: SearchMatch[]
  readonly skipped: number
  readonly entries: number
  readonly bytes: number
  readonly overflow: boolean
}

const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
const utf8Decoder = new TextDecoder('utf-8', {fatal: true})

function compareNames(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

export function compileSearchQuery(input: SearchQuery): CompiledQuery {
  const pattern = input.regex ? new RegExp(input.query, 'u') : undefined
  const textPattern = input.regex && !input.query.includes('(?<') ? new RegExp(input.query, 'mu') : undefined
  const prefilter = input.mode === 'content' ? compileBytePrefilter(input.query, input.regex) : undefined
  return {
    mode: input.mode,
    query: input.query,
    pattern,
    textPattern,
    prefilter,
    maxBytes: input.maxBytes,
    rootDev: input.rootDev,
    staged: input.staged,
  }
}

export class ScratchBuffer {
  #buffer = Buffer.allocUnsafe(65536)

  acquire(size: number, maxBytes: number): Buffer {
    if (this.#buffer.length < size) {
      let capacity = this.#buffer.length
      while (capacity < size) capacity = Math.min(maxBytes, capacity * 2)
      this.#buffer = Buffer.allocUnsafe(capacity)
    }
    return this.#buffer
  }
}

function isStaged(full: string, staged: readonly StagedPath[]): boolean {
  for (let i = 0; i < staged.length; i++) {
    const owned = staged[i]!
    if (full !== owned.path) continue
    try {
      const current = lstatSync(full)
      if (current.dev === owned.dev && current.ino === owned.ino) return true
    } catch (error) {
      if ((error as NodeJS.ErrnoException | undefined)?.code !== 'ENOENT') throw error
    }
  }
  return false
}

export function isInsideStaged(full: string, staged: readonly StagedPath[]): boolean {
  for (let i = 0; i < staged.length; i++) {
    const prefix = staged[i]!.path
    if (full === prefix || full.startsWith(prefix + sep)) return true
  }
  return false
}

export function isRefusedFsError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code
  return code === 'ENOENT' || code === 'ENOTDIR' || code === 'EACCES' || code === 'EPERM'
    || code === 'ELOOP' || code === 'ENXIO' || code === 'EISDIR'
}

export function verifyChildDirectory(full: string, rootDev: number | null, staged: readonly StagedPath[]): boolean {
  if (staged.length && isInsideStaged(full, staged)) return false
  try {
    const stat = lstatSync(full)
    if (stat.isSymbolicLink() || !stat.isDirectory()) return false
    if (rootDev !== null && stat.dev !== rootDev) return false
    return true
  } catch (error) {
    if (isRefusedFsError(error)) return false
    throw error
  }
}

// Canonical per-directory entry order: UTF-16 code-unit sorted direct children
// (`descend: false`) followed by non-ignored subdirectories (`descend: true`).
export function readDirectoryEntries(folder: string, directory: string, staged: readonly StagedPath[]): DirectoryEntry[] {
  const raw = readdirSync(directory, {withFileTypes: true})
  raw.sort((a, b) => compareNames(a.name, b.name))
  const entries: DirectoryEntry[] = []
  const subdirs: {child: string; full: string}[] = []
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i]!
    const file = item.isFile()
    const directoryEntry = !file && item.isDirectory()
    if (!file && !directoryEntry) continue
    const full = join(directory, item.name)
    if (staged.length && isStaged(full, staged)) continue
    const child = folder ? folder + '/' + item.name : item.name
    if (directoryEntry && !ignoredSearchDirectories.has(item.name)) subdirs.push({child, full})
    entries.push({child, full, descend: false, file})
  }
  for (let i = 0; i < subdirs.length; i++) {
    const sub = subdirs[i]!
    entries.push({child: sub.child, full: sub.full, descend: true, file: false})
  }
  return entries
}

// Scans decoded UTF-8 lines starting at 0-based `startLine`. Returns the 0-based
// line index where `limit` stopped further matches, or `-1` when finished.
export function matchTextLines(
  text: string,
  child: string,
  query: string,
  pattern: RegExp | undefined,
  startLine: number,
  limit: number,
  matches: SearchMatch[],
): number {
  let start = 0
  let index = 0
  while (start < text.length) {
    const end = text.indexOf('\n', start)
    const value = text.slice(start, end < 0 ? text.length : end)
    let found = -1
    let length = query.length
    if (index++ >= startLine) {
      if (pattern) {
        const hit = pattern.exec(value)
        if (hit) {found = hit.index; length = hit[0].length}
      } else found = value.indexOf(query)
    }
    if (found >= 0) {
      if (matches.length === limit) return index - 1
      matches.push({path: child, line: index, text: value.slice(Math.max(0, found - 80), found + Math.min(length, 240) + 80)})
    }
    if (end < 0) break
    start = end + 1
  }
  return -1
}

export type FileScanResult =
  | Readonly<{kind: 'overflow'; size: number}>
  | Readonly<{kind: 'done'; size: number; skipped: boolean; text?: string}>

export function scanFileSync(full: string, compiled: CompiledQuery, maxTotalBytes: number, scratch: ScratchBuffer): FileScanResult {
  if (compiled.staged.length && isInsideStaged(full, compiled.staged)) return {kind: 'done', size: 0, skipped: true}
  let fd = -1
  try {
    fd = openSync(full, OPEN_FLAGS)
    const stat = fstatSync(fd)
    if (!stat.isFile()) return {kind: 'done', size: 0, skipped: true}
    if (compiled.rootDev !== null && stat.dev !== compiled.rootDev) return {kind: 'done', size: 0, skipped: true}
    const size = stat.size
    if (size > compiled.maxBytes) return {kind: 'done', size: 0, skipped: true}
    if (size > maxTotalBytes) return {kind: 'overflow', size}
    if (size === 0) return {kind: 'done', size: 0, skipped: false}
    const target = scratch.acquire(size, compiled.maxBytes)
    let at = 0
    while (at < size) {
      const n = readSync(fd, target, at, size - at, at)
      if (!n) break
      at += n
    }
    if (at > maxTotalBytes) return {kind: 'overflow', size: at}
    const data = target.subarray(0, at)
    if (data.includes(0) || !isUtf8(data)) return {kind: 'done', size: at, skipped: true}
    if (compiled.prefilter && !matchesBytePrefilter(data, compiled.prefilter)) return {kind: 'done', size: at, skipped: false}
    const text = utf8Decoder.decode(data)
    if (compiled.textPattern && !compiled.textPattern.test(text)) return {kind: 'done', size: at, skipped: false}
    return {kind: 'done', size: at, skipped: false, text}
  } catch (error) {
    if (isRefusedFsError(error)) return {kind: 'done', size: 0, skipped: true}
    throw error
  } finally {
    if (fd !== -1) closeSync(fd)
  }
}

// Exact bounded DFS scan of one subtree, honoring cursor offsets, entry/byte/match
// limits, staging exclusion, symlink fencing, and atomic cancellation.
export function scanSubtreeExact(
  folder: string,
  directory: string,
  compiled: CompiledQuery,
  budget: ScanBudget,
  resumeOffsets: readonly number[],
  scratch: ScratchBuffer,
  cancel?: Int32Array,
  verifySelf = false,
): number[] | null {
  const visit = (currentFolder: string, currentDir: string, offsets: readonly number[], checkDir: boolean): number[] | null => {
    if (cancel && Atomics.load(cancel, 1) !== 0) return null
    if (checkDir && !verifyChildDirectory(currentDir, compiled.rootDev, compiled.staged)) {
      budget.skipped++
      return null
    }
    let entries: DirectoryEntry[]
    try {
      entries = readDirectoryEntries(currentFolder, currentDir, compiled.staged)
    } catch (error) {
      if (isRefusedFsError(error)) {budget.skipped++; return null}
      throw error
    }
    const offset = offsets[0] ?? 0
    for (let at = offset; at < entries.length; at++) {
      if (cancel && Atomics.load(cancel, 1) !== 0) return null
      const {child, full, descend, file} = entries[at]!
      const inside = at === offset && offsets.length > 1
      if (!inside) {
        if (!budget.remaining || budget.matches.length === budget.limit) return [at]
        budget.remaining--
      }
      if (descend) {
        const sub = visit(child, full, inside ? offsets.slice(1) : [], true)
        if (sub) return [at, ...sub]
      } else if (compiled.mode === 'path') {
        if (compiled.pattern ? compiled.pattern.test(child) : child.includes(compiled.query)) {
          budget.matches.push({path: child})
        }
      } else if (file) {
        const line = inside ? offsets[1]! : 0
        const outcome = scanFileSync(full, compiled, budget.bytes, scratch)
        if (outcome.kind === 'overflow') return [at, line]
        budget.bytes -= outcome.size
        if (outcome.skipped) budget.skipped++
        if (outcome.text) {
          const stopped = matchTextLines(outcome.text, child, compiled.query, compiled.pattern, line, budget.limit, budget.matches)
          if (stopped >= 0) return [at, stopped]
        }
      }
    }
    return null
  }
  return visit(folder, directory, resumeOffsets, verifySelf)
}

// Lock-free SharedArrayBuffer work-stealing loop over a wave of independent
// DFS subtrees or file batches. Each job reports exact counts or `overflow: true`
// if any budget/limit/cancel condition is reached so the coordinator replays at
// most the single boundary job with exact remaining budgets.
export function stealWave(
  ctrl: Int32Array,
  jobs: readonly StealJob[],
  compiled: CompiledQuery,
  maxEntries: number,
  maxTotalBytes: number,
  maxMatches: number,
  scratch: ScratchBuffer,
): StealOutcome[] {
  const outcomes: StealOutcome[] = []
  for (;;) {
    if (Atomics.load(ctrl, 1) !== 0) break
    const jobIdx = Atomics.add(ctrl, 0, 1)
    if (jobIdx >= jobs.length) break
    const job = jobs[jobIdx]!
    const matches: SearchMatch[] = []
    let skipped = 0
    let entries = 0
    let bytes = 0
    let overflow = false

    const visit = (folder: string, directory: string): void => {
      if (Atomics.load(ctrl, 1) !== 0) {overflow = true; return}
      if (!verifyChildDirectory(directory, compiled.rootDev, compiled.staged)) {skipped++; return}
      let list: DirectoryEntry[]
      try {
        list = readDirectoryEntries(folder, directory, compiled.staged)
      } catch (error) {
        if (isRefusedFsError(error)) {skipped++; return}
        throw error
      }
      for (let i = 0; i < list.length; i++) {
        if (Atomics.load(ctrl, 1) !== 0) {overflow = true; return}
        const item = list[i]!
        if (entries >= maxEntries || matches.length >= maxMatches) {overflow = true; return}
        entries++
        if (item.descend) {
          visit(item.child, item.full)
          if (overflow) return
        } else if (compiled.mode === 'path') {
          if (compiled.pattern ? compiled.pattern.test(item.child) : item.child.includes(compiled.query)) {
            matches.push({path: item.child})
          }
        } else if (item.file) {
          const outcome = scanFileSync(item.full, compiled, maxTotalBytes - bytes, scratch)
          if (outcome.kind === 'overflow') {overflow = true; return}
          bytes += outcome.size
          if (outcome.skipped) skipped++
          if (outcome.text) {
            const stopped = matchTextLines(outcome.text, item.child, compiled.query, compiled.pattern, 0, maxMatches, matches)
            if (stopped >= 0) {overflow = true; return}
          }
        }
      }
    }

    if (job.kind === 'dir') {
      visit(job.folder, job.full)
    } else {
      for (let i = 0; i < job.items.length; i++) {
        if (Atomics.load(ctrl, 1) !== 0) {overflow = true; break}
        const item = job.items[i]!
        if (entries >= maxEntries || matches.length >= maxMatches) {overflow = true; break}
        entries++
        if (compiled.mode === 'path') {
          if (compiled.pattern ? compiled.pattern.test(item.child) : item.child.includes(compiled.query)) {
            matches.push({path: item.child})
          }
        } else if (item.file) {
          const outcome = scanFileSync(item.full, compiled, maxTotalBytes - bytes, scratch)
          if (outcome.kind === 'overflow') {overflow = true; break}
          bytes += outcome.size
          if (outcome.skipped) skipped++
          if (outcome.text) {
            const stopped = matchTextLines(outcome.text, item.child, compiled.query, compiled.pattern, 0, maxMatches, matches)
            if (stopped >= 0) {overflow = true; break}
          }
        }
      }
    }

    // If the leading job already saturated the wave's remaining budget, signal
    // sibling workers immediately so they abort unnecessary speculative scans.
    if (jobIdx === 0 && overflow) Atomics.store(ctrl, 1, 1)
    outcomes.push({jobIdx, matches, skipped, entries, bytes, overflow})
  }
  return outcomes
}
