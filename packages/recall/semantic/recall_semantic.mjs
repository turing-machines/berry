/**
 * Embed this exact query through embedding and search the explicitly populated index corpus in its original space. Model and index operations pass through ordinary Control grants and Usage. A corpus change, model refusal, loss or incompatible result stops this invocation; there is no retry, mode fallback or space substitution. A completed result verifies passage retention and ranking only, not relevance or factual truth. Configure index and vectors separately and grant their named operations.
 * @param {{query: string, limit?: number}} input
 */
export function recall_semantic(input) {
  if (input.limit !== undefined && (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 16)) throw new RangeError("Invalid limit")
  if (!input.query.trim() || !input.query.isWellFormed()) throw new Error('Supply a nonempty Unicode query')
  return {resume: embed, state: null, wait: {operation: 'call', binding: 'index_inspect', input: {}}}
}

export function embed(step) {
  if (step.outcome.status !== 'completed') throw step.outcome
  const corpus = step.outcome.value, {query} = step.input
  if (new TextEncoder().encode(query).byteLength > corpus.limits.passageBytes) throw new Error('Query exceeds the corpus passage limit')
  if (!corpus.space || !corpus.passages || corpus.missing) throw new Error('A fully indexed corpus is required before embedding a query')
  return {resume: search, state: {version: corpus.version, space: corpus.space}, wait: {operation: 'call', binding: 'embedding',
    input: {space: corpus.space.space, texts: [query]}}}
}

export function search(step) {
  if (step.outcome.status !== 'completed') throw step.outcome
  const {version, space} = step.state, {limit} = step.input, result = step.outcome.value
  if (result.space !== space.space || result.vectors.length !== 1 || result.vectors[0].length !== space.dimensions)
    throw new Error('Embedding does not match the selected space')
  const query = {version, mode: 'semantic', space: result.space, vector: result.vectors[0], ...(limit !== undefined && {limit})}
  return {resume: searched, state: null, wait: {operation: 'call', binding: 'index_search', input: query,
    io: {input: 'parent', output: 'parent'}}}
}

export function searched(step) {
  if (step.outcome.status !== 'completed') throw step.outcome
  return step.outcome.value
}
