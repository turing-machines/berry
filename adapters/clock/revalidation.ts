type Options = Readonly<{
  interval: number
  timeout: number
  read(signal: AbortSignal): Promise<unknown>
  available?(): boolean
  now?(): number
}>

// Runtime revalidation owns when to read, not data, authority or mutations. Every
// consumer of one owner shares its in-flight read and freshness deadline.
export class Revalidation {
  readonly #options: Options
  readonly #stop = new AbortController()
  #pending: Promise<void> | undefined
  #due = 0
  #timer: ReturnType<typeof setTimeout> | undefined
  readonly #uses = new Map<AbortSignal, () => void>()

  constructor(options: Options) {
    if (!Number.isFinite(options.interval) || options.interval <= 0 || !Number.isFinite(options.timeout) || options.timeout <= 0)
      throw new Error('Revalidation requires a positive interval and timeout')
    this.#options = options
  }
  #now() {return this.#options.now?.() ?? Date.now()}
  read(force = false): Promise<void> {
    if (this.#stop.signal.aborted) return Promise.reject(this.#stop.signal.reason)
    if (this.#pending) return this.#pending
    if (this.#options.available?.() === false) {this.#due = 0; return Promise.resolve()}
    if (!force && this.#now() < this.#due) return Promise.resolve()
    // Both success and failure have a bounded retry rate. Invalidation during
    // a read remains due after it settles; it never starts a parallel request.
    this.#due = this.#now() + this.#options.interval
    const signal = AbortSignal.any([this.#stop.signal, AbortSignal.timeout(this.#options.timeout)])
    return this.#pending = Promise.resolve().then(() => {
      signal.throwIfAborted()
      return this.#options.read(signal)
    }).then(() => {signal.throwIfAborted()}).finally(() => {this.#pending = undefined; this.#schedule()})
  }
  invalidate(): void {
    this.#due = 0
    if (this.#uses.size) void this.read().catch(() => {})
  }
  watch(signal: AbortSignal): () => void {
    signal.throwIfAborted(); this.#stop.signal.throwIfAborted()
    const held = this.#uses.get(signal)
    if (held) return held
    const release = () => {
      signal.removeEventListener('abort', release)
      this.#uses.delete(signal)
      if (!this.#uses.size) {clearTimeout(this.#timer); this.#timer = undefined}
    }
    this.#uses.set(signal, release)
    signal.addEventListener('abort', release, {once: true})
    void this.read().catch(() => {})
    this.#schedule()
    return release
  }
  #schedule(): void {
    clearTimeout(this.#timer); this.#timer = undefined
    if (!this.#uses.size || this.#stop.signal.aborted || this.#pending) return
    const wait = this.#options.available?.() === false ? this.#options.interval : Math.max(0, this.#due - this.#now())
    this.#timer = setTimeout(() => {void this.read().catch(() => {}); this.#schedule()}, wait)
    if (typeof this.#timer === 'object' && 'unref' in this.#timer) this.#timer.unref()
  }
  // Closing joins the accepted read before its owner releases collaborators.
  // Its outcome already belongs to read() and the consumer's observation.
  async close(): Promise<void> {
    for (const release of this.#uses.values()) release()
    this.#stop.abort()
    await this.#pending?.catch(() => {})
  }
}
