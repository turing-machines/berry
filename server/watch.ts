// Each source has one outstanding read. A quiet source never accumulates
// Promise.race listeners while another source publishes, and writes apply
// backpressure before that source is read again.
export async function* watch(sources: ReadonlyMap<string, (signal: AbortSignal) => AsyncIterable<unknown>>, signal: AbortSignal) {
  const stop = new AbortController(), lifetime = AbortSignal.any([signal, stop.signal])
  const readers = new Map<string, AsyncIterator<unknown>>()
  const ready = new Map<string, {result: IteratorResult<unknown>} | {failure: unknown}>(), tasks = new Set<Promise<void>>()
  let changed = Promise.withResolvers<void>(), remaining = 0
  const notify = () => {const previous = changed; changed = Promise.withResolvers<void>(); previous.resolve()}
  const pull = (name: string, reader: AsyncIterator<unknown>) => {
    const task = Promise.resolve().then(() => reader.next()).then(result => {ready.set(name, {result}); notify()}, failure => {
      ready.set(name, {failure}); notify()
    }).finally(() => {tasks.delete(task)})
    tasks.add(task)
  }
  lifetime.addEventListener('abort', notify)
  try {
    for (const [name, open] of sources) readers.set(name, open(lifetime)[Symbol.asyncIterator]())
    remaining = readers.size
    for (const [name, reader] of readers) pull(name, reader)
    while (remaining) {
      lifetime.throwIfAborted()
      const item = ready.entries().next().value
      if (!item) {await changed.promise; continue}
      const [name, value] = item
      ready.delete(name)
      if ('failure' in value || value.result.done) {
        remaining--
        yield {name, failure: 'failure' in value ? value.failure : new Error('Observation ended')}
        continue
      }
      yield {name, value: value.result.value}
      pull(name, readers.get(name)!)
    }
  } finally {
    stop.abort(); lifetime.removeEventListener('abort', notify)
    await Promise.allSettled([...readers.values()].map(reader => reader.return?.()))
    await Promise.allSettled(tasks)
  }
}
