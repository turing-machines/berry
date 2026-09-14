export type FileIoOptions = Readonly<{
  transfers?: number
  observations?: number
  bytes?: number
  pending?: number
  pendingPerOwner?: number
  pendingBytes?: number
  waitMs?: number
}>

type Lane = "transfer" | "observation"
type Job = { bytes: number; expires: number; start(): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }
type Queue = { owners: Map<object, Job[]>; active: Set<object>; limit: number }

/** Explicitly shared by the physical executor. Admission is not a filesystem
 * lock, a tenant quota, or an accounting of buffers retained by consumers. */
export class FileIo {
  readonly #options: Required<FileIoOptions>
  readonly #queues: Record<Lane, Queue>
  #bytes = 0
  #pending = 0
  #pendingBytes = 0

  constructor(options: FileIoOptions = {}) {
    this.#options = Object.freeze({ transfers: 2, observations: 1, bytes: 64 * 1024 * 1024,
      pending: 128, pendingPerOwner: 8, pendingBytes: 256 * 1024 * 1024, waitMs: 5000, ...options })
    if (Object.values(this.#options).some(value => !Number.isSafeInteger(value) || value < 1)
      || this.#options.waitMs > 2_147_483_647) throw new Error("file I/O bounds must be positive safe integers with a valid timer duration")
    if (this.#options.pending <= this.#options.observations) throw new Error("file I/O pending bound must leave room for both observations and transfers")
    this.#queues = {
      transfer: { owners: new Map(), active: new Set(), limit: this.#options.transfers },
      observation: { owners: new Map(), active: new Set(), limit: this.#options.observations },
    }
  }

  observe<T>(owner: object, action: () => Promise<T>): Promise<T> { return this.#enqueue("observation", owner, 0, action) }
  transfer<T>(owner: object, bytes: number, action: () => Promise<T>): Promise<T> { return this.#enqueue("transfer", owner, bytes, action) }

  /** Validate a lazy source before asking it to allocate; this is not a lease. */
  assertTransferSize(bytes: number): void {
    if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > this.#options.bytes) throw new Error("file I/O transfer exceeds its byte bound")
  }

  #enqueue<T>(lane: Lane, owner: object, bytes: number, action: () => Promise<T>): Promise<T> {
    try { this.assertTransferSize(bytes) } catch (error) { return Promise.reject(error) }
    const queue = this.#queues[lane]
    const owned = (this.#queues.transfer.owners.get(owner)?.length ?? 0) + (this.#queues.observation.owners.get(owner)?.length ?? 0)
    const pendingLimit = this.#options.pending - (lane === "transfer" ? this.#options.observations : 0)
    if (this.#pending >= pendingLimit || owned >= this.#options.pendingPerOwner
      || this.#pendingBytes + bytes > this.#options.pendingBytes) return Promise.reject(new Error("file I/O queue exceeds its bound"))
    return new Promise<T>((resolve, reject) => {
      const job: Job = { bytes, expires: performance.now() + this.#options.waitMs, reject,
        timer: setTimeout(() => {
          const jobs = queue.owners.get(owner)
          const at = jobs?.indexOf(job) ?? -1
          if (at < 0) return
          jobs!.splice(at, 1)
          if (!jobs!.length) queue.owners.delete(owner)
          this.#dequeue(job)
          reject(new Error("file I/O admission timed out before execution"))
          this.#drain()
        }, this.#options.waitMs),
        start: () => {
          queue.active.add(owner)
          this.#bytes += bytes
          // An active operation keeps its slot until physical settlement. A
          // deadline must never release an uncertain write to a second writer.
          void Promise.resolve().then(action).then(resolve, reject).finally(() => {
            queue.active.delete(owner)
            this.#bytes -= bytes
            this.#drain()
          })
        },
      }
      const jobs = queue.owners.get(owner) ?? []
      jobs.push(job)
      queue.owners.set(owner, jobs)
      this.#pending++
      this.#pendingBytes += bytes
      this.#drain()
    })
  }

  #dequeue(job: Job): void {
    clearTimeout(job.timer)
    this.#pending--
    this.#pendingBytes -= job.bytes
  }

  #drain(): void {
    for (const queue of [this.#queues.observation, this.#queues.transfer]) {
      while (queue.active.size < queue.limit) {
        const next = [...queue.owners].find(([owner]) => !queue.active.has(owner))
        if (!next) break
        const [owner, jobs] = next
        const job = jobs[0]!
        const expired = performance.now() >= job.expires
        // Reserve the next owner's turn instead of admitting an endless stream
        // of smaller transfers around a waiting large allocation.
        if (!expired && this.#bytes + job.bytes > this.#options.bytes) break
        jobs.shift()
        queue.owners.delete(owner)
        if (jobs.length) queue.owners.set(owner, jobs)
        this.#dequeue(job)
        if (expired) job.reject(new Error("file I/O admission timed out before execution"))
        else job.start()
      }
    }
  }
}
