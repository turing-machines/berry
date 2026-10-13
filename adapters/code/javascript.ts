import { Worker } from 'node:worker_threads'
import { limits, version, validateSource } from './limits.ts'
import { address, immutable } from '../../machine/memory/value.ts'
import { encodeInput } from './input.ts'
import type { Step, StepInput } from '../../machine/control/step.ts'
import type { CodeRuntime, CodeOptions } from '../../machine/code.ts'

const capacity = 32, timeout = 2000, idle = 1000
const queueTimeout = 30000

// The adapter owns bounded compute transport, not call scheduling. Control
// accepts the resulting proposal; the worker cannot dispatch machine effects.
export class JavaScript implements CodeRuntime {
  readonly version = address({ runtime: version, capacity, timeout })
  #worker: Worker | undefined
  #closed = false
  readonly #terminating = new Set<Promise<number>>()
  #idle: ReturnType<typeof setTimeout> | undefined
  #sequence = 0
  readonly #pending = new Map<number, { resolve: (step: Step) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>()

  compile(source: string, options: CodeOptions = {}) {
    if (this.#closed) throw new Error('JavaScript runtime is closed')
    options = immutable(options)
    validateSource(source,options)
    return async (input: StepInput): Promise<Step> => {
      if (this.#closed) throw new Error('JavaScript runtime is closed')
      const encoded = await encodeInput(input)
      if (this.#closed) throw new Error('JavaScript runtime is closed')
      if (Buffer.byteLength(encoded) > limits.bytes) throw new Error('JavaScript input limit exceeded')
      if (this.#pending.size >= capacity) throw new Error('JavaScript compute capacity exceeded')
      clearTimeout(this.#idle)
      const worker = this.#worker ?? this.#open()
      const id = this.#sequence++
      worker.ref()
      return new Promise((resolve, reject) => {
        // Module initialization and earlier proposals are transport waiting,
        // not this proposal's compute time. Each executing proposal retains
        // the original compute limit; queued work has its own finite bound.
        const timer = setTimeout(() => this.#fail(worker, new Error('JavaScript worker queue deadline exceeded')), queueTimeout)
        this.#pending.set(id, { resolve, reject, timer })
        try { worker.postMessage({ id, source, options, input: encoded }) }
        catch { this.#fail(worker, new Error('JavaScript worker is unavailable')) }
      })
    }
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
      clearTimeout(pending.timer)
      if (error) pending.reject(new Error(error))
      else pending.resolve(step)
      if (!this.#pending.size) {
        worker.unref()
        this.#idle = setTimeout(() => this.#fail(worker, new Error('JavaScript worker idle'), true), idle)
        this.#idle.unref()
      }
    })
    worker.on('error', () => this.#fail(worker, new Error('JavaScript worker failed')))
    worker.on('exit', () => this.#fail(worker, new Error('JavaScript worker exited')))
    return worker
  }

  #fail(worker: Worker, error: Error, graceful = false): void {
    if (this.#worker !== worker) return
    this.#worker = undefined
    clearTimeout(this.#idle)
    for (const pending of this.#pending.values()) { clearTimeout(pending.timer); pending.reject(error) }
    this.#pending.clear()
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
}
