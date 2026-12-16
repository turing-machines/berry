import type {Clock} from '../time/clock.ts'
import {RunQueue, type Ready} from './run-queue.ts'

export class Scheduler {
  readonly #batch: () => number
  readonly #clock: Clock
  readonly #ring = new Set<RunQueue>()
  #next = this.#ring.values()
  #current: RunQueue | undefined
  #scheduled = false
  #remaining: number
  #yield: AbortController | undefined
  #failure: unknown

  constructor(batch: number | (() => number), clock: Clock) {
    this.#batch = typeof batch === 'number' ? () => batch : batch
    this.#remaining = this.#batch()
    if (!Number.isSafeInteger(this.#remaining) || this.#remaining < 1) throw new Error('Invalid dispatch limit')
    this.#clock = clock
  }

  // Recovery must give host I/O the same opportunity to run as live dispatch.
  yieldAfter(count: number, signal: AbortSignal) {
    if (count && count % this.#batch() === 0) return this.#clock.wait(0, signal)
  }

  wait(queue: RunQueue, thread: string, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      signal.throwIfAborted()
      if (this.#failure !== undefined) throw this.#failure
      const abort = () => {
        queue.remove(thread, work)
        this.#removeEmpty(queue)
        reject(signal.reason)
      }
      const work: Ready = {
        admit: () => {signal.removeEventListener('abort', abort); resolve()},
        refuse: error => {signal.removeEventListener('abort', abort); reject(error)},
      }
      queue.enqueue(thread, work)
      this.#ring.add(queue)
      signal.addEventListener('abort', abort, {once: true})
      this.#schedule()
    })
  }

  #removeEmpty(queue: RunQueue): void {
    if (!queue.empty) return
    this.#ring.delete(queue)
    if (this.#current === queue) this.#current = undefined
    if (!this.#ring.size) {
      this.#next = this.#ring.values()
      this.#yield?.abort()
    }
  }

  #schedule(): void {
    if (this.#scheduled) return
    this.#scheduled = true
    void Promise.resolve().then(async () => {
      if (!this.#ring.size) {this.#scheduled = false; return}
      if (this.#remaining === 0) {
        const yielding = new AbortController()
        this.#yield = yielding
        try {
          // The host wait yields to its event loop even at zero delay. Retain
          // this batch count across microtasks so a hot chain cannot starve I/O.
          await this.#clock.wait(0, yielding.signal)
        } catch (error) {
          if (!yielding.signal.aborted) this.#failure = error ?? new Error('Scheduler clock failed')
        } finally {
          this.#yield = undefined
          this.#remaining = this.#batch()
        }
      }
      this.#scheduled = false
      if (this.#failure !== undefined) {
        for (const queue of this.#ring) while (!queue.empty) {
          if (queue.credit === 0) queue.visit()
          queue.take().refuse(this.#failure)
        }
        this.#ring.clear()
        this.#next = this.#ring.values()
        this.#current = undefined
        return
      }
      while (this.#ring.size && this.#remaining > 0) {
        if (!this.#current) {
          // Rotation appends to this live cursor. Do not rescan deleted slots
          // from the beginning of a large session ring on every selection.
          this.#current = this.#next.next().value!
          this.#current.visit()
        }
        const queue = this.#current
        const work = queue.take()
        this.#remaining--
        this.#removeEmpty(queue)
        if (!queue.empty && queue.credit === 0) {
          this.#ring.delete(queue)
          this.#ring.add(queue)
          this.#current = undefined
        }
        work.admit()
      }
      if (this.#ring.size) this.#schedule()
    })
  }
}
