// Parallel work stops at its first failure and settles only after the work in
// flight does: nothing writes after this returns.
export async function each<T>(items: Iterable<T> | AsyncIterable<T>, width: number, signal: AbortSignal | undefined, work: (item: T) => Promise<void>): Promise<void> {
  const queue = Symbol.asyncIterator in items ? items[Symbol.asyncIterator]() : items[Symbol.iterator]()
  let failure: {error: unknown} | undefined
  await Promise.all(Array.from({length: width}, async () => {
    while (!failure) {
      try {
        signal?.throwIfAborted()
        const item = await queue.next()
        if (item.done || failure) return
        signal?.throwIfAborted()
        await work(item.value)
      }
      catch (error) {failure ??= {error}}
    }
  }))
  if (failure) try {await queue.return?.()} catch {/* Preserve the original failure after releasing the producer. */}
  if (failure) throw failure.error
}
