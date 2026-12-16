/**
 * Resolve one semantic target against native objects in recorded observations, with their images and context. Reads exact caller data, returns one candidate and uncertainty, and performs no action. Use for ambiguous visual or relational references; a known native target does not need another inference.
 * @param {{request: string, position: string, candidates: string[], children?: string}} input
 * @returns {object}
 */
export async function ground(input, ctx) {
  if (input.position.length < 1) throw new RangeError("Invalid position")
  if (input.candidates.length > 64) throw new RangeError("Invalid candidates")
  if (!input.request.trim()) throw new Error('Describe the target to identify in the current observation.')
  if (input.children === '') throw new Error('children must name the native property containing child objects. Omit it only for a flat candidate collection.')
  async function read(pending) {
    const result = await (await pending).wait()
    if (result.status !== 'completed') throw new Error('Observation unavailable: ' + result.status)
    return result.value
  }
  // Only the public field of this exact accepted record can supply evidence.
  // A large value is reopened under the same session and position.
  const session = ctx.sessionId, position = input.position
  const page = await read(ctx.call('history_read_entries', {sessionId: session, from: position, limit: 1}))
  const entry = page.entries[0]
  if (entry?.position !== position) throw new Error('Observation position is unavailable.')
  let evidence
  if (entry.type === 'message') evidence = entry.content
  else if (entry.type === 'call.input' || entry.type === 'tool.call' || entry.type === 'model.request') evidence = entry.input
  else if (entry.type === 'tool.result' && entry.outcome.status === 'completed') evidence = entry.outcome.value
  else throw new Error('Select an original input, message or completed tool result.')
  if (evidence && typeof evidence === 'object' && Object.keys(evidence).length === 1 && typeof evidence.$ref === 'string')
    evidence = await read(ctx.call('history_read_value', {sessionId: session, position, ref: evidence.$ref}))
  const source = {session, position, call: entry.call}
  let collection = evidence, path = '$'
  for (const key of input.candidates) {
    if (collection === null || typeof collection !== 'object' || !Object.hasOwn(collection, key)
      || Array.isArray(collection) && !/^(0|[1-9][0-9]*)$/.test(key))
      throw new Error('Candidate collection is absent from the supplied observation.')
    path += '[' + JSON.stringify(Array.isArray(collection) ? Number(key) : key) + ']'
    collection = collection[key]
  }
  if (!collection || typeof collection !== 'object') throw new Error('The selected value must be a native candidate collection.')
  const entries = (collection, path) => Object.entries(collection).map(([key, value]) => ({
    path: path + '[' + JSON.stringify(Array.isArray(collection) ? Number(key) : key) + ']', value,
  }))
  const candidates = [], pending = entries(collection, path).reverse()
  // Native membership owns the hierarchy. A flat top-level list once forced
  // a photograph to compete as its group, while the background was selectable.
  // Traverse only the declared child property, preserving exact native paths;
  // arbitrary property objects (styles, bounds, etc.) are not UI targets.
  while (pending.length) {
    const candidate = pending.pop()
    candidates.push(candidate)
    const children = input.children && candidate.value && typeof candidate.value === 'object' && Object.hasOwn(candidate.value, input.children)
      ? candidate.value[input.children] : undefined
    if (children != null) {
      const path = candidate.path + '[' + JSON.stringify(input.children) + ']'
      if (typeof children !== 'object') throw new Error('The declared native child collection at ' + path + ' is not a collection. Select the actual hierarchy property; nothing was changed.')
      pending.push(...entries(children, path).reverse())
    }
  }
  // An empty scope is not a semantic absence verdict. Never
  // truncate candidates or compare arbitrary batches: a relation such as
  // "the rightmost button beside the total" can depend on every candidate.
  if (!candidates.length) return {status: 'empty_scope', source,
    action: 'The selected collection contains no candidates. This does not prove the requested object is absent from the interface. Observe the relevant page or region and select its native object collection; nothing was changed.'}
  // Target identity and abstention are one decision. Independent "unique?"
  // and forced-target questions disagreed on identical native browser evidence:
  // one selected the visually distinct object while the other called it ambiguous.
  // Compete exact candidates and refusal reasons in one distribution instead.
  const questions = {target: {type: 'choice',
    instructions: 'Which single observed candidate is the target of the requested change? Select its exact path only when the combined pixels and native facts distinguish it. Otherwise select absent, ambiguous or insufficient. This identifies the target; it does not assess whether the requested edit has already happened or plan its execution.',
    criteria: {
      ...Object.fromEntries(candidates.map(candidate => [candidate.path, {candidate: candidate.path,
        condition: 'This observed object uniquely matches the requested target using the supplied native facts and visual evidence.'}])),
      absent: 'The relevant objects of the requested kind are sufficiently observed, and none matches. Container metadata without its contents cannot establish absence of an object inside it.',
      ambiguous: 'Several candidates still match the target description after considering both pixels and native facts.',
      insufficient: 'Missing, truncated, stale, temporally incompatible or conflicting evidence prevents a reliable target choice. This includes a collection of pages or other containers when the requested target is an unobserved object inside them.',
    },
  }}
  const choice = await (await ctx.call('ui.ground_choice', {state: {request: input.request, candidates, observations: evidence, source}, questions})).wait()
  if (choice.status !== 'completed') throw new Error('Grounding decision unavailable: ' + JSON.stringify(choice))
  const decision = choice.value
  const answer = decision.answers.target, selected = candidates.find(candidate => candidate.path === answer.choice)
  const tied = Object.values(answer.probabilities).filter(value => value === answer.probabilities[answer.choice]).length > 1
  const status = selected ? tied ? 'ambiguous' : 'unique' : answer.choice
  if (!selected && !['absent', 'ambiguous', 'insufficient'].includes(status)) throw new Error('The decision did not select an observed candidate; nothing was changed.')
  const target = status === 'unique' ? selected : undefined
  // Source receipts and native facts are evidence, not a lease or mutation
  // address. The actual executor owns target freshness and effect verification.
  // Unrelated human work must not invalidate this decision globally.
  const explanation = target
    ? 'The model selected ' + target.path + ' from ' + candidates.length + ' observed candidates. This is an inferred match, not a verified live identity; the decision retains confidence and competing probabilities. Resolve this exact native object, not a containing group or a similarly named neighbor.'
    : status === 'ambiguous'
      ? 'The evidence does not distinguish one target from the alternatives. Inspect the differentiating appearance, position or relationship in a more relevant observation; do not edit every candidate or pick the first one.'
      : status === 'absent'
        ? 'The model found no matching target in the supplied scope. This is a statement about that observation, not proof about unobserved pages or regions. Check the requested scope before creating or replacing anything.'
        : 'The supplied evidence is insufficient to identify the target. Inspect missing or truncated native contents together with the matching screenshot. If the target is inside a group, include its native child collection through children; a container is not its contained object.'
  return {status, candidates: candidates.length, ...(target ? {target} : {}), source, decision,
    action: explanation + ' Nothing was changed. Before an edit, the executor must revalidate this target and its relevant dependencies. Observe the resulting effect; delivered input alone is not success.'}
}
