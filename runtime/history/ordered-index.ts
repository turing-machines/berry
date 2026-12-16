// Locate the boundary of a prefix in a sorted history index. The caller's
// predicate selects whether the row at a cursor belongs to that prefix.
export function partitionPoint<T>(items: readonly T[], before: (item: T) => boolean) {
  let low = 0, high = items.length
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    if (before(items[mid]!)) low = mid + 1
    else high = mid
  }
  return low
}

// Sources seek to the same cursor. Reading a prefix only advances the source
// that supplied the last item, regardless of the size of each index.
export function* mergeOrdered<T>(sources: readonly Iterable<T>[], compare: (a: T, b: T) => number): Generator<T, void> {
  if (sources.length === 1) {yield* sources[0]!; return}
  const heads: {rows: Iterator<T>; value: T}[] = []
  for (const source of sources) {
    const rows = source[Symbol.iterator](), first = rows.next()
    if (!first.done) heads.push({rows, value: first.value})
  }
  while (heads.length) {
    let first = 0
    for (let i = 1; i < heads.length; i++) if (compare(heads[i]!.value, heads[first]!.value) < 0) first = i
    const source = heads[first]!
    yield source.value
    const next = source.rows.next()
    if (next.done) heads.splice(first, 1)
    else source.value = next.value
  }
}
