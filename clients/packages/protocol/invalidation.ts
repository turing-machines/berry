/**
 * A notice is an invalidated LEVEL, not a one-shot edge. Reads are
 * deliberately serial: an invalidation arriving while one is in flight
 * folds into the next demand, so a shared in-flight GET can never stand
 * in for the later machine revision (§10.6).
 */
export type InvalidationReader<D> = Readonly<{
  invalidate: (demand: D) => void
  close: () => void
}>

export const createInvalidationReader = <D, T>(parts: Readonly<{
  merge: (older: D, newer: D) => D
  read: (demand: D) => Promise<T>
  accept: (value: T, demand: D) => boolean
  failed: () => void
}>): InvalidationReader<D> => {
  let pending: D | undefined
  let running = false
  let open = true

  const invalidate = (demand: D): void => {
    if (!open) return
    pending = pending === undefined ? demand : parts.merge(pending, demand)
    if (running) return
    running = true
    void (async () => {
      try {
        while (open && pending !== undefined) {
          const reading: D = pending
          pending = undefined
          let value: T
          try {
            value = await parts.read(reading)
          } catch {
            if (open) parts.failed()
            return
          }
          if (!open) return
          if (pending !== undefined) {
            // Preserve both needs: the crossed read is discarded, but
            // e.g. its requested activity resync still belongs to the
            // subsequent record revision.
            pending = parts.merge(reading, pending)
            continue
          }
          if (!parts.accept(value, reading)) pending = reading
        }
      } finally {
        running = false
        if (open && pending !== undefined) {
          const next: D = pending
          pending = undefined
          invalidate(next)
        }
      }
    })()
  }

  return {
    invalidate,
    close: () => {
      open = false
      pending = undefined
    },
  }
}
