// An indexed binary min-heap. Rescheduling replaces the original entry;
// cancellation releases it immediately instead of accumulating stale tickets.
export class Deadlines<T> {
  readonly #entries: {value: T; at: number}[] = []
  readonly #positions = new Map<T, number>()

  get size(): number {return this.#entries.length}
  get next(): number {return this.#entries[0]?.at ?? Infinity}

  set(value: T, at: number): void {
    if (!Number.isFinite(at)) throw new Error('A deadline must be finite')
    const existing = this.#positions.get(value)
    if (existing === undefined) {
      const index = this.#entries.length
      this.#entries.push({value, at}); this.#positions.set(value, index)
      this.#up(index)
    } else {
      const previous = this.#entries[existing]!.at
      this.#entries[existing]!.at = at
      if (at < previous) this.#up(existing)
      else this.#down(existing)
    }
  }

  delete(value: T): void {
    const index = this.#positions.get(value)
    if (index === undefined) return
    this.#positions.delete(value)
    const last = this.#entries.pop()!
    if (index === this.#entries.length) return
    this.#entries[index] = last; this.#positions.set(last.value, index)
    this.#down(this.#up(index))
  }

  take(now: number): T | undefined {
    if (!this.size || this.next > now) return
    const value = this.#entries[0]!.value
    this.delete(value)
    return value
  }

  clear(): void {this.#entries.length = 0; this.#positions.clear()}

  #swap(left: number, right: number): void {
    const a = this.#entries[left]!, b = this.#entries[right]!
    this.#entries[left] = b; this.#entries[right] = a
    this.#positions.set(a.value, right); this.#positions.set(b.value, left)
  }
  #up(index: number): number {
    while (index) {
      const parent = (index - 1) >>> 1
      if (this.#entries[parent]!.at <= this.#entries[index]!.at) break
      this.#swap(parent, index); index = parent
    }
    return index
  }
  #down(index: number): void {
    for (;;) {
      const left = index * 2 + 1, right = left + 1
      let smallest = index
      if (left < this.size && this.#entries[left]!.at < this.#entries[smallest]!.at) smallest = left
      if (right < this.size && this.#entries[right]!.at < this.#entries[smallest]!.at) smallest = right
      if (smallest === index) return
      this.#swap(index, smallest); index = smallest
    }
  }
}
