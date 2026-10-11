// Delivery reads the authoritative journal on demand. Notifications carry no data.
export class Subscription<T extends Readonly<{
  records: readonly unknown[]
  cursor: number
  more: boolean
  outcome: unknown | null
}>> {
  readonly stream: ReadableStream<T>
  readonly #lifetime = new AbortController()
  #wake: (() => void) | undefined
  #unwatch: (() => void) | undefined
  #closed = false

  constructor(
    read: (after: number) => Promise<T>,
    watch: (notify: (error?: Error) => void) => () => void,
    deadline: (signal: AbortSignal) => Promise<void>,
    signal: AbortSignal,
    after: number,
  ) {
    let cursor = after
    let first = true
    let controller: ReadableStreamDefaultController<T>
    const stop = () => {
      this.#closed = true
      this.#unwatch?.()
      signal.removeEventListener('abort', aborted)
      this.#lifetime.abort()
      this.#wake?.()
      this.#wake = undefined
    }
    const fail = (error: unknown) => {
      if (this.#closed) return
      controller.error(error)
      stop()
    }
    const aborted = () => fail(Object.assign(new Error('Port subscription aborted', { cause: signal.reason }), {name: 'AbortError'}))
    this.stream = new ReadableStream<T>({
      start: target => { controller = target },
      pull: async target => {
        try {
          while (!this.#closed) {
            // Register the wake before reading so a publication cannot fall in a gap.
            const changed = new Promise<void>(resolve => { this.#wake = resolve })
            const page = await read(cursor)
            if (this.#closed) return
            if (first || page.records.length || page.outcome !== null) {
              first = false
              cursor = page.cursor
              this.#wake = undefined
              target.enqueue(page)
              if (page.outcome !== null && !page.more) { target.close(); stop() }
              return
            }
            await changed
          }
        } catch (error) { fail(error) }
      },
      cancel: () => { stop() },
    }, { highWaterMark: 0 })
    if (signal.aborted) { aborted(); return }
    signal.addEventListener('abort', aborted, { once: true })
    try {
      const unwatch = watch(error => { if (error) fail(error); else this.#wake?.() })
      // Registration may synchronously report closure or cancel this use.
      // Join that original registration instead of retaining it after stop.
      if (this.#closed) {unwatch(); return}
      this.#unwatch = unwatch
    } catch (error) {stop(); throw error}
    void deadline(this.#lifetime.signal).then(() => { this.#wake?.() }).catch(error => {
      if (!this.#closed) fail(error)
    })
  }
}
