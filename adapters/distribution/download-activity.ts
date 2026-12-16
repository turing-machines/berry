// A connection may take arbitrarily long while bytes keep arriving. Each
// attempt owns its inactivity timer and releases the response on exit.
export class DownloadActivity {
  readonly #idle = new AbortController()
  readonly signal: AbortSignal
  #timer: ReturnType<typeof setTimeout> | undefined

  constructor(signal: AbortSignal) {
    this.signal = AbortSignal.any([signal, this.#idle.signal])
    this.progress()
  }

  progress() {
    clearTimeout(this.#timer)
    this.#timer = setTimeout(() => this.#idle.abort(new DOMException('Download stopped making progress', 'TimeoutError')), 120000)
  }

  close() {
    clearTimeout(this.#timer)
    this.#idle.abort()
  }
}
