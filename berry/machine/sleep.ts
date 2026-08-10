/**
 * The one interruptible sleep: resolves at the deadline or the moment the
 * signal fires, whichever comes first — a stop must never wait out a
 * backoff (§7.7), and a shutdown must never wait out a retry (§10.13).
 */
export const sleepUnlessAborted = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal?.aborted === true) {
      resolve()
      return
    }
    const done = (): void => {
      clearTimeout(timer)
      signal?.removeEventListener("abort", done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal?.addEventListener("abort", done, { once: true })
  })
