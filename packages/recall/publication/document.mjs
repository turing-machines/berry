// Resolve a complete document replacement against one observed corpus revision.
// An empty replacement removes membership. A failed or uncertain write is never retried.
export async function replaceDocument(ctx, document, passages) {
  const inspected = await (await ctx.call('index_inspect', {})).wait()
  if (inspected.status !== 'completed') return inspected
  const corpus = inspected.value, existing = new Map(), desired = new Map(passages.map(passage => [passage.id, passage]))
  let after = 0
  do {
    const page = await (await ctx.call('index_page', {version: corpus.version, after})).wait()
    if (page.status !== 'completed') return page
    for (const {passage} of page.value.items) {
      if (passage.provenance?.document === document) existing.set(passage.id, passage)
      else if (desired.has(passage.id)) throw new Error('A passage ID already belongs to another source')
    }
    const next = page.value.next
    if (next !== null && (!Number.isSafeInteger(next) || next <= after || next > corpus.passages)) throw new Error('Invalid corpus cursor')
    after = next
  } while (after !== null)
  const remove = [...existing.keys()].filter(id => !desired.has(id))
  const upsert = passages.filter(passage => {
    const old = existing.get(passage.id)
    return !old || old.text !== passage.text || old.origin !== passage.origin || old.provenance.revision !== passage.provenance.revision
      || old.provenance.startByte !== passage.provenance.startByte || old.provenance.endByte !== passage.provenance.endByte
  }).map(passage => ({passage}))
  if (upsert.length + remove.length > corpus.limits.updatePassages) throw new Error('The document exceeds one atomic corpus update')
  if (!upsert.length && !remove.length) return inspected
  return (await ctx.call('index_update', {version: corpus.version, upsert, remove})).wait()
}
