// Queue entries index ready continuations. They do not own Call state or grant
// permission to dispatch; the execution owner rechecks that after selection.
export type Ready = Readonly<{admit(): void; refuse(error: unknown): void}>

export function schedulingWeight(weight: number): number {
  if (!Number.isSafeInteger(weight) || weight < 1) throw new Error('Invalid scheduling weight')
  return weight
}

export class RunQueue {
  readonly #weight: number
  // The outer scheduler grants one share to the Session. This ring indexes
  // ready work by Thread so a large fan-out cannot monopolize that share.
  readonly #ready = new Map<string, {items: Set<Ready>; next: SetIterator<Ready>}>()
  #next = this.#ready.entries()
  #deficit = 0

  constructor(weight: number) {
    this.#weight = schedulingWeight(weight)
  }

  get empty(): boolean {return this.#ready.size === 0}
  get credit(): number {return this.#deficit}

  enqueue(thread: string, work: Ready): void {
    let ready = this.#ready.get(thread)
    if (!ready) {
      const items = new Set<Ready>()
      ready = {items, next: items.values()}
      this.#ready.set(thread, ready)
    }
    ready.items.add(work)
  }

  remove(thread: string, work: Ready): void {
    const ready = this.#ready.get(thread)
    if (!ready?.items.delete(work)) return
    if (ready.items.size) return
    this.#ready.delete(thread)
    if (this.empty) {
      this.#deficit = 0
      this.#next = this.#ready.entries()
    }
  }

  visit(): void {this.#deficit += this.#weight}

  take(): Ready {
    if (this.empty || this.#deficit < 1) throw new Error('Run queue has no eligible work')
    // Keep the cursors: restarting a Map/Set iterator for every dispatch scans
    // deleted prefixes repeatedly and turns a large ready backlog quadratic.
    const entry = this.#next.next().value!
    const [thread, ready] = entry
    const work = ready.next.next().value!
    // Service is one core dispatch, known exactly before admission. This is
    // dispatch fairness, not an estimate of CPU time or provider occupancy.
    this.#deficit--
    this.remove(thread, work)
    if (ready.items.size) {
      this.#ready.delete(thread)
      this.#ready.set(thread, ready)
    }
    return work
  }
}
