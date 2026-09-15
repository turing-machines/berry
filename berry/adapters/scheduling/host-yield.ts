import { setImmediate, clearImmediate } from "node:timers"

export type HostSchedulerOptions = Readonly<{ pending?: number; perOwner?: number; waitMs?: number }>
type Turn = { resolve(): void; reject(error: unknown): void; dispose(): void; expires: number }

/** Round-robin admission at cooperative CPU boundaries. Network waits do not
 * retain a turn; synchronous JavaScript between boundaries is not preemptible. */
export class HostScheduler {
  readonly #options: Required<HostSchedulerOptions>
  readonly #queues = new Map<object, Turn[]>()
  #pending = 0
  #next: ReturnType<typeof setImmediate> | undefined
  #closed = false

  constructor(options: HostSchedulerOptions = {}) {
    this.#options = { pending: 4096, perOwner: 128, waitMs: 5000, ...options }
    if (Object.values(this.#options).some(value => !Number.isSafeInteger(value) || value < 1)
      || this.#options.waitMs > 2_147_483_647 || this.#options.perOwner > this.#options.pending) throw new Error("invalid host scheduling bounds")
  }

  yield(owner: object, signal?: AbortSignal): Promise<void> {
    if (this.#closed) return Promise.reject(new Error("host scheduler is closed"))
    if (signal?.aborted) return Promise.reject(signal.reason)
    const queue = this.#queues.get(owner) ?? []
    if (this.#pending >= this.#options.pending || queue.length >= this.#options.perOwner) return Promise.reject(new Error("host scheduling admission is full"))
    return new Promise<void>((resolve, reject) => {
      const remove = (error: unknown): void => {
        const queue = this.#queues.get(owner)
        const at = queue?.indexOf(turn) ?? -1
        if (at < 0) return
        queue!.splice(at, 1)
        if (!queue!.length) this.#queues.delete(owner)
        this.#pending--
        turn.dispose()
        reject(error)
        if (!this.#pending && this.#next) { clearImmediate(this.#next); this.#next = undefined }
      }
      const abort = (): void => remove(signal!.reason)
      const timer = setTimeout(() => remove(new Error("host scheduling admission timed out")), this.#options.waitMs)
      const turn: Turn = { resolve, reject, expires: performance.now() + this.#options.waitMs,
        dispose: () => { clearTimeout(timer); signal?.removeEventListener("abort", abort) },
      }
      signal?.addEventListener("abort", abort, { once: true })
      queue.push(turn)
      this.#queues.set(owner, queue)
      this.#pending++
      this.#schedule()
    })
  }

  #schedule(): void {
    if (this.#next || !this.#pending) return
    this.#next = setImmediate(() => {
      this.#next = undefined
      const [owner, queue] = this.#queues.entries().next().value!
      const turn = queue.shift()!
      this.#queues.delete(owner)
      if (queue.length) this.#queues.set(owner, queue)
      this.#pending--
      turn.dispose()
      if (performance.now() >= turn.expires) turn.reject(new Error("host scheduling admission timed out"))
      else turn.resolve()
      // One continuation per event-loop turn leaves I/O and cancellation a
      // chance to run. Requeue the owner behind all other ready machines.
      queueMicrotask(() => this.#schedule())
    })
  }

  close(): void {
    if (this.#closed) return
    this.#closed = true
    if (this.#next) clearImmediate(this.#next)
    this.#next = undefined
    for (const queue of this.#queues.values()) for (const turn of queue) {
      turn.dispose()
      turn.reject(new Error("host scheduler is closed"))
    }
    this.#queues.clear()
    this.#pending = 0
  }
}

/** All sessions/frames of one machine share an owner. Reset keeps that owner;
 * remount receives a new owner and cannot revive the old lifetime. */
export const createHostYield = (scheduler = new HostScheduler(), lifetime?: AbortSignal): ((signal?: AbortSignal) => Promise<void>) => {
  const owner = {}
  return signal => scheduler.yield(owner, lifetime && signal ? AbortSignal.any([lifetime, signal]) : lifetime ?? signal)
}
