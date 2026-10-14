import { Worker } from 'node:worker_threads'
import { limits, version, validateSource } from './limits.ts'
import { address, immutable } from '../../machine/memory/value.ts'
import { encodeInput } from './input.ts'
import type { Step, StepInput } from '../../machine/control/step.ts'
import type { CodeRuntime, CodeOptions } from '../../machine/code.ts'

const capacity = 32, timeout = 2000
export const queueTimeout = 30000

// The adapter owns bounded compute transport, not call scheduling. Control
// accepts the resulting proposal; the worker cannot dispatch machine effects.
export class JavaScript implements CodeRuntime {
  readonly version = address({ runtime: version, capacity, timeout })
  #worker: Worker | undefined
  #closed = false
  readonly #terminating = new Set<Promise<number>>()
  #sequence = 0
  #space = Promise.withResolvers<void>()
  readonly #pending = new Map<number, { resolve: (step: Step) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>()

  async statistics() {
    const worker = this.#worker
    if (!worker || worker.threadId < 0) return undefined
    try {
      const [heap, cpu] = await Promise.all([worker.getHeapStatistics(), worker.cpuUsage()])
      return {threadId: worker.threadId, heap, cpu, loop: worker.performance.eventLoopUtilization(), pending: this.#pending.size}
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ERR_WORKER_NOT_RUNNING') throw error
      return undefined
    }
  }

  compile(source: string, options: CodeOptions = {}) {
    if (this.#closed) throw new Error('JavaScript runtime is closed')
    options = immutable(options)
    validateSource(source,options)
    return async (input: StepInput, deadline?: number): Promise<Step> => {
      if (this.#closed) throw new Error('JavaScript runtime is closed')
      const encoded = await encodeInput(input)
      if (this.#closed) throw new Error('JavaScript runtime is closed')
      if (Buffer.byteLength(encoded) > limits.bytes) throw new Error('JavaScript input limit exceeded')
      return this.#submit(source, options, encoded, deadline ?? performance.now() + queueTimeout)
    }
  }

  async #submit(source: string, options: CodeOptions, encoded: string, deadline: number): Promise<Step> {
    // Capacity delays the caller's unaccepted pure proposal. It does not turn
    // a valid program into an invalid transition or dispatch another effect.
    // Only 32 envelopes may be posted to the worker; waiting and posted work
    // share the original finite transport deadline, never a renewed timeout.
    while (this.#pending.size >= capacity) {
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([this.#space.promise, new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('JavaScript compute admission deadline exceeded')), Math.max(0, deadline - performance.now()))
        })])
      } finally {clearTimeout(timer)}
      if (this.#closed) throw new Error('JavaScript runtime is closed')
    }
    if (!this.#worker && this.#terminating.size) {
      // A failed transport still owns its physical worker until termination is
      // observed. A replacement must not spend the same pool slot twice.
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([Promise.all(this.#terminating), new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('JavaScript compute admission deadline exceeded')), Math.max(0, deadline - performance.now()))
        })])
      } finally {clearTimeout(timer)}
    }
    if (this.#closed) throw new Error('JavaScript runtime is closed')
    const remaining = deadline - performance.now()
    if (remaining <= 0) throw new Error('JavaScript compute admission deadline exceeded')
    const worker = this.#worker ?? this.#open(), id = this.#sequence++
    worker.ref()
    return new Promise((resolve, reject) => {
        // Module initialization and earlier proposals are transport waiting,
        // not this proposal's compute time. Each executing proposal retains
        // the original compute limit; queued work has its own finite bound.
        const timer = setTimeout(() => this.#fail(worker, new Error('JavaScript worker queue deadline exceeded')), remaining)
        this.#pending.set(id, { resolve, reject, timer })
        try { worker.postMessage({ id, source, options, input: encoded }) }
        catch { this.#fail(worker, new Error('JavaScript worker is unavailable')) }
    })
  }

  async close(): Promise<void> {
    this.#closed = true
    if (this.#worker) this.#fail(this.#worker, new Error('JavaScript runtime is closed'), true)
    await Promise.all(this.#terminating)
  }

  #open(): Worker {
    const worker = new Worker(new URL('./worker.ts', import.meta.url), {
      // Preserve explicit module preloads, but exclude process-only V8 flags.
      // Workers must resolve the same captured dependencies as their owner.
      execArgv: process.execArgv.flatMap((arg, index, args) =>
        arg === '--import' || arg === '--require' ? [arg, args[index + 1]!]
        : arg.startsWith('--import=') || arg.startsWith('--require=') ? [arg] : []),
      resourceLimits: { maxOldGenerationSizeMb: 64 },
    })
    this.#worker = worker
    worker.on('message', ({ id, started, step, error }: { id: number; started?: boolean; step: Step; error?: string }) => {
      if (this.#worker !== worker) return
      const pending = this.#pending.get(id)
      if (!pending) return
      if (started) {
        clearTimeout(pending.timer)
        pending.timer = setTimeout(() => this.#fail(worker, new Error('JavaScript worker deadline exceeded')), timeout)
        return
      }
      this.#pending.delete(id)
      this.#release()
      clearTimeout(pending.timer)
      if (error) pending.reject(new Error(error))
      else pending.resolve(step)
      if (!this.#pending.size) {
        // The runtime owns one reusable evaluator. Waiting for a Tool must not
        // repeatedly unload Node/QuickJS between a proposal and its result.
        // Fresh guest heaps still isolate proposals; close releases the worker.
        worker.unref()
      }
    })
    worker.on('error', () => this.#fail(worker, new Error('JavaScript worker failed')))
    worker.on('exit', () => this.#fail(worker, new Error('JavaScript worker exited')))
    return worker
  }

  #fail(worker: Worker, error: Error, graceful = false): void {
    if (this.#worker !== worker) return
    this.#worker = undefined
    for (const pending of this.#pending.values()) { clearTimeout(pending.timer); pending.reject(error) }
    this.#pending.clear()
    this.#release()
    // Normal cleanup joins initialization and closes the worker's own port.
    // Interrupting asynchronous module initialization can abort V8 itself.
    // A stuck worker still has the same bounded forced-termination fallback.
    const stopped = graceful ? new Promise<number>(resolve => {
      const timer = setTimeout(() => { void worker.terminate() }, timeout)
      worker.once('exit', code => { clearTimeout(timer); resolve(code) })
      worker.ref()
      try { worker.postMessage(null) }
      catch { void worker.terminate() }
    }) : worker.terminate()
    this.#terminating.add(stopped)
    void stopped.then(() => this.#terminating.delete(stopped))
  }

  #release(): void {
    const previous = this.#space
    this.#space = Promise.withResolvers<void>()
    previous.resolve()
  }
}
