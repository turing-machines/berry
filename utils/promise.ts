// Cancellation ends this wait, never the operation being observed. Observe
// both promises even when already aborted so a later rejection stays handled.
export async function interrupted<T>(operation: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return operation
  const cancelled = Promise.withResolvers<never>()
  const abort = () => cancelled.reject(signal.reason)
  if (signal.aborted) abort()
  else signal.addEventListener('abort', abort, {once: true})
  try {return await Promise.race([cancelled.promise, operation])}
  finally {signal.removeEventListener('abort', abort)}
}

// Stop assigning work after a failure and join every admitted operation before
// returning. The caller owns error reporting and the lifetime of shared IO.
export function settleConcurrent(count: number, concurrency: number, visit: (index: number) => Promise<void>): Promise<PromiseSettledResult<void>[]> {
  if (!Number.isSafeInteger(count) || count < 0 || !Number.isSafeInteger(concurrency) || concurrency < 1)
    throw new Error('Invalid concurrent work bound')
  let next = 0, failed = false
  return Promise.allSettled(Array.from({length: Math.min(concurrency, count)}, async () => {
    try {while (!failed && next < count) await visit(next++)}
    catch (error) {failed = true; throw error}
  }))
}

export async function mapUnchanged<T>(items: readonly T[], visit: (item: T) => Promise<T>): Promise<readonly T[]> {
  const next = await Promise.all(items.map(visit))
  return next.every((item, index) => item === items[index]) ? items : next
}
