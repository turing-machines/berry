// Dedicated search worker thread executing synchronous OS directory/file scans
// and SIMD/Irregexp prefiltering off the main event loop.

import {parentPort} from 'node:worker_threads'
import {
  compileSearchQuery,
  scanSubtreeExact,
  ScratchBuffer,
  stealWave,
  type SearchMatch,
  type SearchQuery,
  type StealJob,
  type StealOutcome,
} from './search-scan.ts'

export type WorkerRequest =
  | Readonly<{
      id: number
      type: 'steal'
      ctrl: SharedArrayBuffer
      jobs: readonly StealJob[]
      search: SearchQuery
      maxEntries: number
      maxTotalBytes: number
      maxMatches: number
    }>
  | Readonly<{
      id: number
      type: 'exact'
      ctrl: SharedArrayBuffer
      folder: string
      directory: string
      search: SearchQuery
      remaining: number
      bytes: number
      limit: number
      offsets: readonly number[]
      verifySelf: boolean
    }>

export type WorkerReply =
  | Readonly<{id: number; type: 'steal'; outcomes: readonly StealOutcome[]}>
  | Readonly<{id: number; type: 'exact'; matches: readonly SearchMatch[]; skipped: number; remaining: number; bytes: number; next: number[] | null}>
  | Readonly<{id: number; type: 'error'; message: string}>

const scratch = new ScratchBuffer()

parentPort!.on('message', (request: WorkerRequest) => {
  try {
    const compiled = compileSearchQuery(request.search)
    const ctrl = new Int32Array(request.ctrl)
    if (request.type === 'steal') {
      const outcomes = stealWave(ctrl, request.jobs, compiled, request.maxEntries, request.maxTotalBytes, request.maxMatches, scratch)
      parentPort!.postMessage({id: request.id, type: 'steal', outcomes} satisfies WorkerReply)
      return
    }
    const budget = {
      remaining: request.remaining,
      bytes: request.bytes,
      skipped: 0,
      limit: request.limit,
      matches: [] as SearchMatch[],
    }
    const next = scanSubtreeExact(request.folder, request.directory, compiled, budget, request.offsets, scratch, ctrl, request.verifySelf)
    parentPort!.postMessage({
      id: request.id,
      type: 'exact',
      matches: budget.matches,
      skipped: budget.skipped,
      remaining: budget.remaining,
      bytes: budget.bytes,
      next,
    } satisfies WorkerReply)
  } catch (error) {
    parentPort!.postMessage({
      id: request.id,
      type: 'error',
      message: error instanceof Error ? error.message : String(error),
    } satisfies WorkerReply)
  }
})
