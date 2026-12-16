/**
 * Derive missing document vectors in the explicit corpus through ordinary Control and Usage. Supply the exact selected model's space, dimensions and normalization. Unchanged indexed text incurs no inference. Each accepted passage update preserves bounded progress. A conflicting edit, lost inference or lost update acknowledgement stops without retry. To change space, explicitly reset the corpus space before invoking this composition. No automatic work on restart.
 * @param {{space: string, dimensions: number, normalization: "none" | "l2"}} input
 */
export async function index_semantic(input, ctx) {
  if (!Number.isInteger(input.dimensions) || input.dimensions < 1 || input.dimensions > 4096) throw new RangeError("Invalid input")
  let selected = await (await ctx.call('index_inspect', {})).wait()
  if (selected.status !== 'completed') return selected
  const initial = selected.value
  if (!initial.passages) throw new Error('Publish original passages before indexing')
  if (initial.space && (initial.space.space !== input.space || initial.space.dimensions !== input.dimensions || initial.space.normalization !== input.normalization))
    throw new Error('Indexing requires the selected vector space')
  if (initial.passages * input.dimensions > initial.limits.vectorValues) throw new Error('Corpus exceeds its vector capacity')
  if (!initial.space) {
    selected = await (await ctx.call('index_update', {version: initial.version, space: input})).wait()
    if (selected.status !== 'completed') return selected
  }
  let after = 0
  do {
    const page = await (await ctx.call('index_page', {version: selected.value.version, after})).wait()
    if (page.status !== 'completed') return page
    for (const item of page.value.items) {
      if (item.indexed) continue
      const embedded = await (await ctx.call('embedding', {space: input.space, texts: [item.passage.text]})).wait()
      if (embedded.status !== 'completed') return embedded
      const result = embedded.value
      if (result.space !== input.space || result.vectors.length !== 1 || result.vectors[0].length !== input.dimensions)
        throw new Error('Embedding does not match the selected space')
      selected = await (await ctx.call('index_update', {version: selected.value.version, upsert: [{passage: item.passage, vector: result.vectors[0]}]})).wait()
      if (selected.status !== 'completed') return selected
    }
    const next = page.value.next
    if (next !== null && (!Number.isSafeInteger(next) || next <= after || next > initial.passages)) throw new Error('Invalid corpus cursor')
    after = next
  } while (after !== null)
  return selected
}
