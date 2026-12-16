/** A shrinking collection returns its last existing page. */
export function pageOffset(offset: number, total: number, limit: number): number {
  return offset < total ? offset : Math.max(0, Math.ceil(total / limit) - 1) * limit
}

// Some retained projections have no independent count index. Traverse their
// authoritative metadata with bounded memory; never retain the entire feed.
export async function paginate<T>(source: AsyncIterable<T> | Iterable<T>, offset: number, limit: number, signal?: AbortSignal) {
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 128)
    throw new Error('Invalid collection page')
  let total = 0
  const items: T[] = [], tail: T[] = []
  for await (const item of source) {
    signal?.throwIfAborted()
    if (total >= offset && total < offset + limit) items.push(item)
    if (total % limit === 0) tail.length = 0
    tail.push(item)
    total++
  }
  const selected = pageOffset(offset, total, limit)
  return {items: selected === offset ? items : tail, offset: selected, limit, total}
}
