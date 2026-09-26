// The edge owner supplies explicit, sorted content references. Traversal never
// interprets strings as addresses or follows causal/authority relationships.
export function* closure(root: string, edges: (ref: string) => readonly string[], limit = Number.MAX_SAFE_INTEGER): IterableIterator<string> {
  if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('Invalid closure value limit')
  const visited = new Set<string>(), active = new Set<string>()
  const pending: { ref: string; exit: boolean }[] = [{ ref: root, exit: false }]
  while (pending.length) {
    const { ref, exit } = pending.pop()!
    if (exit) { active.delete(ref); visited.add(ref); yield ref; continue }
    if (visited.has(ref)) continue
    if (active.has(ref)) throw new Error('Cyclic content references')
    if (active.size + visited.size >= limit) throw new Error('Closure value limit exceeded')
    const children = edges(ref)
    active.add(ref)
    pending.push({ ref, exit: true })
    for (let index = children.length - 1; index >= 0; index--) pending.push({ ref: children[index]!, exit: false })
  }
}
