import type { Clock } from "../../machine/runner/ports.ts"

/** The host's own time. A wake with no delay still waits for the next turn of the event loop, so a pass of
 * the runner never starves input and output. */
export class SystemClock implements Clock {
  now(): number {
    return Date.now()
  }

  after(ms: number, wake: () => void): () => void {
    const handle = setTimeout(wake, Math.max(0, ms))
    return () => clearTimeout(handle)
  }
}
