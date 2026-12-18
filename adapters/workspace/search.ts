// Adaptive Frontier-Split Lock-Free Work-Stealing Search Engine owned by Workspace.
// - Small directories & early-stop queries finish in Wave 0 (<= 24 files / 256 KiB / 16 dirs)
//   without spawning any worker threads.
// - Larger trees lazily open K = min(8, availableParallelism()) persistent worker threads,
//   split shallow directories into balanced DFS subtrees, steal work lock-free via
//   SharedArrayBuffer Atomics, commit strictly in canonical DFS order, and replay at most
//   the single boundary subtree for mathematically exact cursors and skipped counts.

import {addAbortListener} from 'node:events'
import {availableParallelism} from 'node:os'
import {Worker} from 'node:worker_threads'
import {modulePreloads} from '../../utils/node-arguments.ts'
import {
  compileSearchQuery,
  isRefusedFsError,
  matchTextLines,
  readDirectoryEntries,
  scanFileSync,
  ScratchBuffer,
  verifyChildDirectory,
  type DirectoryEntry,
  type ScanBudget,
  type SearchMatch,
  type SearchQuery,
  type StagedPath,
  type StealJob,
  type StealOutcome,
} from './search-scan.ts'
import type {WorkerReply, WorkerRequest} from './search-worker.ts'

const MAX_WORKERS = 8
const PROBE_MAX_FILES = 24
const PROBE_MAX_BYTES = 262144
const PROBE_MAX_DIRS = 16
const FRONTIER_SPLIT_MAX_DEPTH = 2

type StackItem =
  | Readonly<{kind: 'dir'; ancestors: readonly number[]; folder: string; full: string; offsets: readonly number[]; inside: boolean; isRoot?: true}>
  | Readonly<{kind: 'entry'; ancestors: readonly number[]; child: string; full: string; file: boolean; line: number; inside: boolean}>
  | Readonly<{kind: 'enter'; ancestors: readonly number[]; inside: boolean; refused: boolean}>

type WaveUnit =
  | Readonly<{kind: 'enter'; ancestors: readonly number[]; inside: boolean; refused: boolean}>
  | Readonly<{kind: 'dir'; ancestors: readonly number[]; folder: string; full: string; inside: boolean; jobIdx: number}>
  | Readonly<{kind: 'files'; items: readonly Extract<StackItem, {kind: 'entry'}>[]; jobIdx: number}>

interface ManagedWorker {
  readonly worker: Worker
  readonly pending: Map<number, {resolve(reply: WorkerReply): void; reject(error: Error): void}>
  dead: boolean
}

export interface DirectorySearchRequest {
  readonly rootFolder: string
  readonly targetDir: string
  readonly mode: 'path' | 'content'
  readonly query: string
  readonly regex: boolean
  readonly limit: number
  readonly maxBytes: number
  readonly maxEntries: number
  readonly maxTotalBytes: number
  readonly rootDev: number | null
  readonly staged: () => readonly StagedPath[]
  readonly observeDisk?: () => void
  readonly resume: readonly number[]
  readonly signal: AbortSignal
}

export interface DirectorySearchResult {
  readonly matches: readonly SearchMatch[]
  readonly skipped: number
  readonly next: number[] | null
}

function workerEntryUrl(): URL {
  return import.meta.url.endsWith('.ts')
    ? new URL('./search-worker.ts', import.meta.url)
    : new URL('./search-worker.js', import.meta.url)
}

export class WorkspaceSearch {
  readonly #workerCount: number
  readonly #workers: ManagedWorker[] = []
  readonly #activeCancels = new Set<Int32Array>()
  readonly #scratch = new ScratchBuffer()
  #activeSearches = 0
  #nextRequestId = 1
  #nextWorkerCursor = 0
  #closed = false
  #closing: Promise<void> | undefined

  constructor(workerCount = Math.max(1, Math.min(MAX_WORKERS, availableParallelism()))) {
    this.#workerCount = Math.max(1, workerCount)
  }

  #ensureWorkers(): readonly ManagedWorker[] {
    if (this.#closed) throw new Error('Workspace search pool is closed')
    const entry = workerEntryUrl()
    const execArgv = modulePreloads(process.execArgv)
    while (this.#workers.length < this.#workerCount) {
      const worker = new Worker(entry, {execArgv})
      const managed: ManagedWorker = {worker, pending: new Map(), dead: false}
      if (this.#activeSearches === 0) worker.unref()
      const failAll = (error: Error) => {
        if (managed.dead) return
        managed.dead = true
        const idx = this.#workers.indexOf(managed)
        if (idx >= 0) this.#workers.splice(idx, 1)
        for (const waiter of managed.pending.values()) waiter.reject(error)
        managed.pending.clear()
      }
      worker.on('message', (reply: WorkerReply) => {
        const waiter = managed.pending.get(reply.id)
        if (!waiter) return
        managed.pending.delete(reply.id)
        if (reply.type === 'error') waiter.reject(new Error(reply.message))
        else waiter.resolve(reply)
      })
      worker.on('error', error => failAll(error instanceof Error ? error : new Error(String(error))))
      worker.on('exit', code => failAll(new Error(`Workspace search worker exited with code ${code}`)))
      this.#workers.push(managed)
    }
    return this.#workers
  }

  #call(managed: ManagedWorker, request: WorkerRequest): Promise<WorkerReply> {
    if (managed.dead) return Promise.reject(new Error('Workspace search worker is closed'))
    return new Promise((resolve, reject) => {
      managed.pending.set(request.id, {resolve, reject})
      managed.worker.postMessage(request)
    })
  }

  #acquireSearch(): () => void {
    if (this.#activeSearches++ === 0) {
      for (const managed of this.#workers) if (!managed.dead) managed.worker.ref()
    }
    return () => {
      if (--this.#activeSearches === 0) {
        for (const managed of this.#workers) if (!managed.dead) managed.worker.unref()
      }
    }
  }

  #trackCancel(ctrl: Int32Array, signal: AbortSignal): Disposable {
    this.#activeCancels.add(ctrl)
    if (this.#closed || signal.aborted) Atomics.store(ctrl, 1, 1)
    const abortListener = addAbortListener(signal, () => {Atomics.store(ctrl, 1, 1)})
    return {
      [Symbol.dispose]: () => {
        abortListener[Symbol.dispose]()
        this.#activeCancels.delete(ctrl)
      },
    }
  }

  async searchDirectory(request: DirectorySearchRequest): Promise<DirectorySearchResult> {
    const {signal} = request
    signal.throwIfAborted()
    request.observeDisk?.()

    const stagedSnapshot = request.staged()
    const searchSpec: SearchQuery = {
      mode: request.mode,
      query: request.query,
      regex: request.regex,
      maxBytes: request.maxBytes,
      rootDev: request.rootDev,
      staged: stagedSnapshot,
    }
    const compiled = compileSearchQuery(searchSpec)
    const budget: ScanBudget = {
      remaining: request.maxEntries,
      bytes: request.maxTotalBytes,
      skipped: 0,
      limit: request.limit,
      matches: [],
    }

    const stack: StackItem[] = [{
      kind: 'dir',
      ancestors: [],
      folder: request.rootFolder,
      full: request.targetDir,
      offsets: request.resume,
      inside: false,
      isRoot: true,
    }]

    const pushDirectoryChildren = (
      ancestors: readonly number[],
      entries: readonly DirectoryEntry[],
      offsets: readonly number[],
    ) => {
      const offset = offsets[0] ?? 0
      for (let at = entries.length - 1; at >= offset; at--) {
        const entry = entries[at]!
        const inside = at === offset && offsets.length > 1
        const childAncestors = [...ancestors, at]
        if (entry.descend) {
          stack.push({
            kind: 'dir',
            ancestors: childAncestors,
            folder: entry.child,
            full: entry.full,
            offsets: inside ? offsets.slice(1) : [],
            inside,
          })
        } else {
          stack.push({
            kind: 'entry',
            ancestors: childAncestors,
            child: entry.child,
            full: entry.full,
            file: entry.file,
            line: inside ? offsets[1]! : 0,
            inside,
          })
        }
      }
    }

    // Phase 1: Bounded Wave-0 probe (<= 24 files / 256 KiB / 16 dirs, < 0.5 ms).
    // Completes tiny directories and early-stop queries without spawning workers.
    let probeFiles = 0
    let probeBytes = 0
    let probeDirs = 0
    while (stack.length && probeFiles < PROBE_MAX_FILES && probeBytes < PROBE_MAX_BYTES && probeDirs < PROBE_MAX_DIRS) {
      signal.throwIfAborted()
      const item = stack.pop()!
      if (item.kind === 'enter') {
        if (!item.inside) {
          if (!budget.remaining || budget.matches.length === budget.limit) {
            return {matches: budget.matches, skipped: budget.skipped, next: [...item.ancestors]}
          }
          budget.remaining--
        }
        if (item.refused) budget.skipped++
        continue
      }
      if (item.kind === 'dir') {
        if (!item.isRoot) {
          if (!item.inside) {
            if (!budget.remaining || budget.matches.length === budget.limit) {
              return {matches: budget.matches, skipped: budget.skipped, next: [...item.ancestors]}
            }
            budget.remaining--
          }
          if (!verifyChildDirectory(item.full, compiled.rootDev, compiled.staged)) {
            budget.skipped++
            continue
          }
        }
        let entries: DirectoryEntry[]
        try {
          entries = readDirectoryEntries(item.folder, item.full, compiled.staged)
        } catch (error) {
          if (isRefusedFsError(error)) {budget.skipped++; continue}
          throw error
        }
        probeDirs++
        pushDirectoryChildren(item.ancestors, entries, item.offsets)
        continue
      }
      // item.kind === 'entry'
      if (!item.inside) {
        if (!budget.remaining || budget.matches.length === budget.limit) {
          return {matches: budget.matches, skipped: budget.skipped, next: [...item.ancestors]}
        }
        budget.remaining--
      }
      if (compiled.mode === 'path') {
        if (compiled.pattern ? compiled.pattern.test(item.child) : item.child.includes(compiled.query)) {
          budget.matches.push({path: item.child})
        }
      } else if (item.file) {
        const outcome = scanFileSync(item.full, compiled, budget.bytes, this.#scratch)
        if (outcome.kind === 'overflow') {
          return {matches: budget.matches, skipped: budget.skipped, next: [...item.ancestors, item.line]}
        }
        budget.bytes -= outcome.size
        probeFiles++
        probeBytes += outcome.size
        if (outcome.skipped) budget.skipped++
        if (outcome.text) {
          const stopped = matchTextLines(outcome.text, item.child, compiled.query, compiled.pattern, item.line, budget.limit, budget.matches)
          if (stopped >= 0) {
            return {matches: budget.matches, skipped: budget.skipped, next: [...item.ancestors, stopped]}
          }
        }
      }
    }

    if (!stack.length) {
      return {matches: budget.matches, skipped: budget.skipped, next: null}
    }

    // Phase 2: Parallel wave-chunked lock-free SharedArrayBuffer work-stealing.
    const release = this.#acquireSearch()

    try {
      const workers = this.#ensureWorkers()
      for (const managed of workers) if (!managed.dead) managed.worker.ref()
      const splitTarget = Math.max(32, workers.length * 4)
      const waveTarget = Math.max(64, workers.length * 8)

      // Pure non-mutating expansion of a shallow/resumed directory frame into
      // canonical DFS order so remaining/skipped are mutated only at commit time.
      const expandDirectoryPure = (item: Extract<StackItem, {kind: 'dir'}>): StackItem[] => {
        if (!item.isRoot && !verifyChildDirectory(item.full, compiled.rootDev, compiled.staged)) {
          return [{kind: 'enter', ancestors: item.ancestors, inside: item.inside, refused: true}]
        }
        let entries: DirectoryEntry[]
        try {
          entries = readDirectoryEntries(item.folder, item.full, compiled.staged)
        } catch (error) {
          if (isRefusedFsError(error)) {
            return [{kind: 'enter', ancestors: item.ancestors, inside: item.inside, refused: true}]
          }
          throw error
        }
        const offset = item.offsets[0] ?? 0
        const expanded: StackItem[] = []
        if (!item.isRoot) expanded.push({kind: 'enter', ancestors: item.ancestors, inside: item.inside, refused: false})
        for (let at = offset; at < entries.length; at++) {
          const entry = entries[at]!
          const inside = at === offset && item.offsets.length > 1
          const childAncestors = [...item.ancestors, at]
          if (entry.descend) {
            expanded.push({
              kind: 'dir',
              ancestors: childAncestors,
              folder: entry.child,
              full: entry.full,
              offsets: inside ? item.offsets.slice(1) : [],
              inside,
            })
          } else {
            expanded.push({
              kind: 'entry',
              ancestors: childAncestors,
              child: entry.child,
              full: entry.full,
              file: entry.file,
              line: inside ? item.offsets[1]! : 0,
              inside,
            })
          }
        }
        return expanded
      }

      // Split shallow directories near the top of the DFS stack when there are
      // fewer directory jobs than `waveTarget` (e.g. root '.' with only 4 top-level dirs).
      const splitShallowFrontier = () => {
        for (let round = 0; round < FRONTIER_SPLIT_MAX_DEPTH; round++) {
          let dirJobs = 0
          let hasSplittable = false
          for (let i = stack.length - 1; i >= 0; i--) {
            const cur = stack[i]!
            if (cur.kind === 'dir') {
              dirJobs++
              if (cur.ancestors.length <= FRONTIER_SPLIT_MAX_DEPTH) hasSplittable = true
            }
          }
          if (dirJobs >= splitTarget || !hasSplittable) break
          // Expand shallow dirs on the stack while preserving exact DFS stack order!
          const nextStack: StackItem[] = []
          for (let i = 0; i < stack.length; i++) {
            const cur = stack[i]!
            if (cur.kind === 'dir' && cur.ancestors.length <= FRONTIER_SPLIT_MAX_DEPTH) {
              const expanded = expandDirectoryPure(cur)
              // Stack top is at the end, so push expanded items in reverse order.
              for (let j = expanded.length - 1; j >= 0; j--) nextStack.push(expanded[j]!)
            } else {
              nextStack.push(cur)
            }
          }
          stack.length = 0
          for (let i = 0; i < nextStack.length; i++) stack.push(nextStack[i]!)
        }
      }

      const replayFilesExact = (items: readonly Extract<StackItem, {kind: 'entry'}>[]): number[] | null => {
        for (let i = 0; i < items.length; i++) {
          signal.throwIfAborted()
          const item = items[i]!
          if (!item.inside) {
            if (!budget.remaining || budget.matches.length === budget.limit) return [...item.ancestors]
            budget.remaining--
          }
          if (compiled.mode === 'path') {
            if (compiled.pattern ? compiled.pattern.test(item.child) : item.child.includes(compiled.query)) {
              budget.matches.push({path: item.child})
            }
          } else if (item.file) {
            const outcome = scanFileSync(item.full, compiled, budget.bytes, this.#scratch)
            if (outcome.kind === 'overflow') return [...item.ancestors, item.line]
            budget.bytes -= outcome.size
            if (outcome.skipped) budget.skipped++
            if (outcome.text) {
              const stopped = matchTextLines(outcome.text, item.child, compiled.query, compiled.pattern, item.line, budget.limit, budget.matches)
              if (stopped >= 0) return [...item.ancestors, stopped]
            }
          }
        }
        return null
      }

      while (stack.length) {
        signal.throwIfAborted()
        request.observeDisk?.()

        // First expand any cursor-resumed directory spine at the top of the stack
        // so its remaining sibling subtrees enter parallel work-stealing immediately.
        while (stack.length) {
          const top = stack[stack.length - 1]!
          if (top.kind === 'dir' && (top.offsets.length > 0 || top.isRoot)) {
            stack.pop()
            const expanded = expandDirectoryPure(top)
            for (let j = expanded.length - 1; j >= 0; j--) stack.push(expanded[j]!)
          } else break
        }

        splitShallowFrontier()
        if (!stack.length) break

        // Build one ordered wave of up to `waveTarget` parallel jobs.
        const units: WaveUnit[] = []
        const jobs: StealJob[] = []
        while (stack.length && jobs.length < waveTarget) {
          const item = stack[stack.length - 1]!
          if (item.kind === 'dir' && (item.offsets.length > 0 || item.isRoot)) break
          stack.pop()
          if (item.kind === 'enter') {
            units.push(item)
            continue
          }
          if (item.kind === 'dir') {
            const jobIdx = jobs.length
            jobs.push({kind: 'dir', folder: item.folder, full: item.full})
            units.push({kind: 'dir', ancestors: item.ancestors, folder: item.folder, full: item.full, inside: item.inside, jobIdx})
            continue
          }
          // Bundle consecutive direct entries (ignoring mid-file resume entries for exact replay).
          const group: Extract<StackItem, {kind: 'entry'}>[] = [item]
          while (stack.length && group.length < 32) {
            const peek = stack[stack.length - 1]!
            if (peek.kind !== 'entry') break
            stack.pop()
            group.push(peek)
          }
          const hasSpecial = group.some(entry => entry.inside || entry.line > 0)
          if (hasSpecial || compiled.mode === 'path') {
            // Fast local commit when path-only or resuming mid-file line offset.
            const jobIdx = -1
            units.push({kind: 'files', items: group, jobIdx})
          } else {
            const jobIdx = jobs.length
            jobs.push({kind: 'files', items: group.map(entry => ({child: entry.child, full: entry.full, file: entry.file}))})
            units.push({kind: 'files', items: group, jobIdx})
          }
        }

        const ordered: (StealOutcome | undefined)[] = new Array(jobs.length)
        if (jobs.length) {
          const activeWorkers = this.#ensureWorkers()
          const waveSearch: SearchQuery = {...searchSpec, staged: request.staged()}
          const waveCtrlBuffer = new SharedArrayBuffer(8)
          const waveCtrl = new Int32Array(waveCtrlBuffer)
          using _waveCancel = this.#trackCancel(waveCtrl, signal)
          const maxMatches = budget.limit - budget.matches.length
          const replies = await Promise.all(activeWorkers.map(managed => this.#call(managed, {
            id: this.#nextRequestId++,
            type: 'steal',
            ctrl: waveCtrlBuffer,
            jobs,
            search: waveSearch,
            maxEntries: budget.remaining,
            maxTotalBytes: budget.bytes,
            maxMatches,
          })))
          signal.throwIfAborted()
          request.observeDisk?.()
          for (const reply of replies) {
            if (reply.type !== 'steal') continue
            for (const outcome of reply.outcomes) ordered[outcome.jobIdx] = outcome
          }
        }

        // Strict canonical DFS commit phase.
        for (let i = 0; i < units.length; i++) {
          signal.throwIfAborted()
          const unit = units[i]!
          if (unit.kind === 'enter') {
            if (!unit.inside) {
              if (!budget.remaining || budget.matches.length === budget.limit) {
                return {matches: budget.matches, skipped: budget.skipped, next: [...unit.ancestors]}
              }
              budget.remaining--
            }
            if (unit.refused) budget.skipped++
            continue
          }
          if (unit.kind === 'files') {
            const outcome = unit.jobIdx >= 0 ? ordered[unit.jobIdx] : undefined
            if (
              outcome && !outcome.overflow
              && outcome.entries <= budget.remaining
              && outcome.bytes <= budget.bytes
              && budget.matches.length + outcome.matches.length < budget.limit
            ) {
              budget.remaining -= outcome.entries
              budget.bytes -= outcome.bytes
              budget.skipped += outcome.skipped
              for (let m = 0; m < outcome.matches.length; m++) budget.matches.push(outcome.matches[m]!)
            } else {
              const next = replayFilesExact(unit.items)
              if (next) return {matches: budget.matches, skipped: budget.skipped, next}
            }
            continue
          }
          // unit.kind === 'dir'
          if (!unit.inside) {
            if (!budget.remaining || budget.matches.length === budget.limit) {
              return {matches: budget.matches, skipped: budget.skipped, next: [...unit.ancestors]}
            }
            budget.remaining--
          }
          const outcome = ordered[unit.jobIdx]
          if (
            outcome && !outcome.overflow
            && outcome.entries <= budget.remaining
            && outcome.bytes <= budget.bytes
            && budget.matches.length + outcome.matches.length < budget.limit
          ) {
            budget.remaining -= outcome.entries
            budget.bytes -= outcome.bytes
            budget.skipped += outcome.skipped
            for (let m = 0; m < outcome.matches.length; m++) budget.matches.push(outcome.matches[m]!)
          } else {
            // Exact bounded replay of the single boundary subtree on one worker thread.
            const activeWorkers = this.#ensureWorkers()
            const chosen = activeWorkers[this.#nextWorkerCursor++ % activeWorkers.length]!
            const exactCtrlBuffer = new SharedArrayBuffer(8)
            const exactCtrl = new Int32Array(exactCtrlBuffer)
            using _exactCancel = this.#trackCancel(exactCtrl, signal)
            const reply = await this.#call(chosen, {
              id: this.#nextRequestId++,
              type: 'exact',
              ctrl: exactCtrlBuffer,
              folder: unit.folder,
              directory: unit.full,
              search: {...searchSpec, staged: request.staged()},
              remaining: budget.remaining,
              bytes: budget.bytes,
              limit: budget.limit - budget.matches.length,
              offsets: [],
              verifySelf: true,
            })
            signal.throwIfAborted()
            if (reply.type !== 'exact') throw new Error('Unexpected worker reply')
            budget.remaining = reply.remaining
            budget.bytes = reply.bytes
            budget.skipped += reply.skipped
            for (let m = 0; m < reply.matches.length; m++) budget.matches.push(reply.matches[m]!)
            if (reply.next) {
              return {matches: budget.matches, skipped: budget.skipped, next: [...unit.ancestors, ...reply.next]}
            }
          }
        }
      }

      return {matches: budget.matches, skipped: budget.skipped, next: null}
    } finally {
      release()
    }
  }

  close(): Promise<void> {
    if (this.#closing) return this.#closing
    this.#closed = true
    for (const ctrl of this.#activeCancels) Atomics.store(ctrl, 1, 1)
    const live = this.#workers.splice(0)
    this.#closing = Promise.allSettled(live.map(managed => {
      managed.dead = true
      for (const waiter of managed.pending.values()) waiter.reject(new Error('Workspace search pool closed'))
      managed.pending.clear()
      return managed.worker.terminate()
    })).then(() => {})
    return this.#closing
  }
}
