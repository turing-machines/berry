import {JavaScript, queueTimeout} from './javascript.ts'
import type {CodeRuntime, CodeOptions} from '../../machine/code.ts'
import type {Step, StepInput} from '../../machine/control/step.ts'

export interface CodeUse extends CodeRuntime {
  compile(source: string, options?: CodeOptions): (input: StepInput) => Promise<Step>
  close(): Promise<void>
}
type Request = {
  run: (worker: number, deadline: number) => Promise<Step>
  deadline: number
  resolve: (step: Step) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}
type Use = {closed: boolean; queue: Set<Request>; active: Set<Promise<void>>}

// A host owns the physical evaluators. Each machine borrows one independently
// closeable compiler. Only pure proposals cross this queue, never Tool effects.
export class JavaScriptPool {
  readonly #workers: readonly JavaScript[]
  readonly #idle: number[]
  readonly #maximum: number
  readonly #uses = new Set<Use>()
  readonly #ready = new Map<Use, Set<Request>>()
  #queued = 0
  #closed = false
  #closing: Promise<void> | undefined

  constructor(workers: number, maximumQueued: number) {
    if (!Number.isSafeInteger(workers) || workers < 1 || !Number.isSafeInteger(maximumQueued) || maximumQueued < 1)
      throw new Error('JavaScript pool requires positive worker and queue capacities')
    this.#workers = Array.from({length: workers}, () => new JavaScript())
    this.#idle = this.#workers.map((_, index) => index)
    this.#maximum = maximumQueued
  }

  async statistics() {
    return {uses: this.#uses.size, queued: this.#queued, workers: await Promise.all(this.#workers.map(worker => worker.statistics()))}
  }

  open(): CodeUse {
    if (this.#closed) throw new Error('JavaScript pool is closed')
    const use: Use = {closed: false, queue: new Set(), active: new Set()}
    this.#uses.add(use)
    const available = () => {
      if (use.closed || this.#closed) throw new Error('JavaScript runtime is closed')
    }
    return Object.freeze({version: this.#workers[0]!.version,
      compile: (source: string, options: CodeOptions = {}) => {
        available()
        const compiled = this.#workers.map(worker => worker.compile(source, options))
        return async (input: StepInput): Promise<Step> => {
          available()
          if (this.#queued >= this.#maximum) throw new Error('JavaScript compute queue is full')
          const deadline = performance.now() + queueTimeout
          return new Promise<Step>((resolve, reject) => {
            const request: Request = {run: (worker, deadline) => compiled[worker]!(input, deadline), deadline, resolve, reject,
              timer: setTimeout(() => {
                this.#remove(use, request)
                reject(new Error('JavaScript compute admission deadline exceeded'))
              }, queueTimeout)}
            use.queue.add(request); this.#queued++
            if (!this.#ready.has(use)) this.#ready.set(use, use.queue)
            this.#dispatch()
          })
        }
      },
      close: () => this.#release(use)})
  }

  #remove(use: Use, request: Request): void {
    clearTimeout(request.timer)
    if (use.queue.delete(request)) this.#queued--
    if (!use.queue.size) this.#ready.delete(use)
  }

  #dispatch(): void {
    while (!this.#closed && this.#idle.length && this.#ready.size) {
      const [use, queue] = this.#ready.entries().next().value!
      const request = queue.values().next().value!
      this.#remove(use, request)
      // Round-robin by original machine use: a burst cannot place all of its
      // requests ahead of another machine that is already waiting.
      this.#ready.delete(use)
      if (queue.size) this.#ready.set(use, queue)
      const index = this.#idle.shift()!
      const active = Promise.resolve().then(() => {
        if (use.closed || this.#closed) throw new Error('JavaScript runtime is closed')
        return request.run(index, request.deadline)
      }).then(step => {
        if (use.closed || this.#closed) request.reject(new Error('JavaScript runtime is closed'))
        else request.resolve(step)
      }, error => request.reject(error)).finally(() => {
        use.active.delete(active)
        this.#idle.push(index)
        this.#dispatch()
      })
      use.active.add(active)
    }
  }

  async #release(use: Use): Promise<void> {
    use.closed = true
    for (const request of use.queue) {
      this.#remove(use, request)
      request.reject(new Error('JavaScript runtime is closed'))
    }
    // An active pure computation retains its worker until it returns or its
    // original deadline terminates it. Another machine never loses its worker.
    await Promise.all(use.active)
    this.#uses.delete(use)
  }

  close(): Promise<void> {
    this.#closed = true
    return this.#closing ??= (async () => {
      const released = [...this.#uses].map(use => this.#release(use))
      await Promise.all([...this.#workers.map(worker => worker.close()), ...released])
    })()
  }
}
