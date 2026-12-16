import {availableParallelism} from 'node:os'
import {Semaphore} from '../../utils/semaphore.ts'
import {Worker} from 'node:worker_threads'
import {modulePreloads} from '../../utils/node-arguments.ts'
import {replyDeadline} from './reply-deadline.ts'

export class WorkerExited extends Error {}

const permits = new Semaphore(availableParallelism())
const idle = new Map<string, Set<Worker>>()
const timers = new WeakMap<Worker, NodeJS.Timeout>()

// Finite vendor operations share one deadline/cancellation owner. Format
// adapters interpret data; this boundary always joins the worker, including
// failure during vendor initialization and synchronous codec work.
export async function workerOperation<T extends object>(module: URL, workerData: unknown,
  limits: Readonly<{milliseconds: number; memoryMiB: number; reuse?: true; permits?: Semaphore | undefined}>, signal: AbortSignal, resuming?: () => void): Promise<T & {diagnostics: string}> {
  signal.throwIfAborted()
  const key = module.href + '#' + limits.memoryMiB
  const release = limits.reuse ? await (limits.permits ?? permits).acquire(signal) : undefined
  let spare = limits.reuse ? idle.get(key) : undefined
  if (limits.reuse && !spare) {spare = new Set(); idle.set(key, spare)}
  let worker = spare?.values().next().value
  try {
    if (worker) {spare!.delete(worker); clearTimeout(timers.get(worker)); worker.ref()}
    else {
      worker = new Worker(module, {workerData: limits.reuse ? undefined : workerData, execArgv: modulePreloads(process.execArgv),
        resourceLimits: {maxOldGenerationSizeMb: limits.memoryMiB}, stdout: true, stderr: true})
      const created = worker
      created.on('error', () => spare?.delete(created))
      created.once('exit', () => spare?.delete(created))
    }
  } catch (error) {release?.(); throw error}
  const active = worker
  let reusable = false
  let diagnostics = ''
  const capture = (bytes: Buffer) => {if (diagnostics.length < 8192) diagnostics += bytes.toString('utf8').slice(0, 8192 - diagnostics.length)}
  worker.stdout.on('data', capture); worker.stderr.on('data', capture)
  const result = Promise.withResolvers<T>()
  const abort = () => result.reject(signal.reason)
  const cancelDeadline = replyDeadline(limits.milliseconds, () =>
    result.reject(new DOMException('The operation was aborted due to timeout', 'TimeoutError')))
  const receive = (value: {result?: T; error?: string; resuming?: true}) => {
    if (value.resuming) {resuming?.(); return}
    if ('result' in value) result.resolve(value.result as T)
    else result.reject(new Error(value.error ?? 'The operation worker returned no result'))
  }
  const exited = (code: number) => result.reject(new WorkerExited('The operation worker exited without a result: ' + code))
  try {
    signal.addEventListener('abort', abort, {once: true})
    active.on('message', receive)
    active.once('error', result.reject)
    active.once('exit', exited)
    if (signal.aborted) abort()
    else if (spare) active.postMessage(workerData)
    const value = await result.promise
    signal.throwIfAborted()
    reusable = true
    return {...value, diagnostics}
  } finally {
    signal.removeEventListener('abort', abort)
    cancelDeadline()
    active.off('message', receive).off('error', result.reject).off('exit', exited)
    active.stdout.off('data', capture)
    active.stderr.off('data', capture)
    try {
      if (spare && reusable) {
        spare.add(active)
        active.unref()
        const timer = setTimeout(() => {if (spare.delete(active)) void active.terminate()}, 1000).unref()
        timers.set(active, timer)
      } else await active.terminate()
    } finally {release?.()}
  }
}
