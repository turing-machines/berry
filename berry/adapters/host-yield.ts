import { setImmediate } from "node:timers/promises"

/** Give I/O and cancellation timers a turn between machine scheduling passes. */
export const createHostYield = (): ((signal?: AbortSignal) => Promise<void>) => {
  let pending = Promise.resolve()
  return (signal) => {
    const turn = pending.then(async () => {
      signal?.throwIfAborted()
      await setImmediate(undefined, signal === undefined ? {} : { signal })
    })
    pending = turn.catch(() => undefined)
    return turn
  }
}
