---
name: developer_work
description: Build, inspect, check and revise agents in at most three attempts against the supplied goal and prior artifact report.
language: javascript
input:
  type: object
  properties:
    goal:
      type: string
      description: The original development requirement, supplied by the calling composition.
    context:
      type: array
      items: {}
      description: Retained prior conversation for resolving follow-ups; the current goal takes precedence.
    previous:
      type: object
      description: The preceding developer_work report for a follow-up, or an empty object for the first request.
      properties:
        summary: {type: string}
        installations: {type: array, items: {type: string}}
        tests: {type: array, items: {type: string}}
        selections:
          type: array
          items:
            type: object
            properties:
              id: {type: string}
              version: {type: integer, minimum: 0}
              root: {type: string}
            required: [id, version, root]
            additionalProperties: false
      additionalProperties: false
  required: [goal, previous]
  additionalProperties: false
output:
  type: object
  properties:
    done: {type: boolean}
    problems: {type: array, items: {type: string}}
    report: {type: object}
    attempts: {type: integer, minimum: 1, maximum: 3}
  required: [done, problems, report, attempts]
  additionalProperties: false
tools: [developer_build, inspect_agent, developer_check, select_agent]
---
export function step({state, input, calls, results}) {
  const consume = results.map(result => result.id)
  const next = (state, target, args) => ({state, consume, calls: [{target, args}]})
  const finish = result => ({state, consume, calls: [], result})
  const review = (report, problems, attempts) => {
    const selections = report.selections ?? []
    if (!problems.length && selections.length) return {state: {phase: 'select', report, attempts, offset: calls.length}, consume,
      calls: selections.map(args => ({target: 'select_agent', args}))}
    if (!problems.length || attempts >= 3) return finish({status: 'completed', content: {
      done: problems.length === 0, problems, report, attempts,
    }})
    return next({phase: 'build', attempts: attempts + 1}, 'developer_build',
      {goal: input.goal, context: input.context ?? [], previous: report, problems})
  }
  const missing = (report, reason = 'Report must identify available installations and real test executions.') =>
    review(report, [reason], state.attempts)
  const baseline = input.previous.installations ?? []
  if (state === null) return next({phase: 'build', attempts: 1}, 'developer_build',
    {goal: input.goal, context: input.context ?? [], previous: input.previous, problems: []})
  if (state.phase === 'select') {
    const batch = calls.slice(state.offset, state.offset + state.report.selections.length)
    if (batch.some(call => call.outcome === null)) return {state, consume, calls: []}
    const problems = batch.filter(call => call.outcome.status !== 'completed')
      .map(call => 'Installation selection failed: ' + JSON.stringify(call.outcome))
    return finish({status: 'completed', content: {done: problems.length === 0, problems, report: state.report, attempts: state.attempts}})
  }
  if (state.phase === 'inspect') {
    const batch = calls.slice(state.offset, state.offset + state.pending.length)
    if (batch.some(call => call.outcome === null)) return {state, consume, calls: []}
    const uncertain = batch.find(call => !['completed', 'failed'].includes(call.outcome.status))
    if (uncertain) return finish(uncertain.outcome)
    const observations = Object.assign(Object.create(null), state.observations)
    const pending = []
    for (const [index, call] of batch.entries()) {
      const request = state.pending[index]
      const value = call.outcome.content
      if (call.outcome.status !== 'completed') return missing(state.report)
      const prior = observations[request.target]
      if (prior && (prior.executionId !== value.executionId || prior.root !== value.root)) return missing(state.report)
      observations[request.target] = {...value, ...(prior ? {calls: [...prior.calls, ...value.calls]} : {})}
      if (value.more) {
        if (!Number.isInteger(value.cursor) || value.cursor <= (request.after ?? 0))
          return missing(state.report, 'Inspection did not advance its call cursor.')
        pending.push({target: request.target, after: value.cursor})
      }
    }
    if (pending.length) return {state: {...state, observations, pending, offset: calls.length}, consume,
      calls: pending.map(args => ({target: 'inspect_agent', args}))}
    const observed = target => observations[target]
    const installation = root => {
      const result = observed(root)
      return result?.root === root && result.composition && Array.isArray(result.sources)
    }
    const verified = state.report.installations.length > 0
      && state.report.installations.every(root => installation(root) && observed(root).available === true)
      && baseline.every(installation)
      && state.report.tests.every(id => {
        const result = observed(id)
        return result?.executionId === id && installation(result.root)
          && (result.outcome != null || result.waitingInput && result.output?.type === 'response.completed')
      })
    if (!verified) return missing(state.report)
    const selections = state.report.selections ?? []
    if (new Set(selections.map(item => item.id)).size !== selections.length
      || selections.some(item => !state.report.installations.includes(item.root))) return missing(state.report, 'Selections must identify distinct local entries and inspected deliverable installations.')
    const callable = state.report.installations.some(root => observed(root).sources.some(source => source.model || source.language))
    if (callable && !state.report.tests.some(id => state.report.installations.includes(observed(id).root)))
      return missing(state.report, 'Callable artifacts need observed tests of the current installation, not a build report alone.')
    // Present each source and test once. Identity checks and call pagination are
    // complete before semantic review; the builder's summary is not evidence.
    const evidence = [{id: 'goal', text: input.goal}]
    const add = (id, value, body = '') => evidence.push({id, text: JSON.stringify(value, null, 2) + (body ? '\n' + body : '')})
    for (const [index, message] of (input.context ?? []).entries()) add('conversation:' + (index + 1), message)
    const roots = [...new Set([...state.report.installations, ...baseline])]
    for (const [index, root] of roots.entries()) {
      const {sources, ...artifact} = observed(root)
      const id = 'artifact:' + (index + 1)
      add(id, {...artifact, current: state.report.installations.includes(root), baseline: baseline.includes(root),
        proposedSelections: selections.filter(item => item.root === root)})
      for (const [index, source] of sources.entries()) {
        const {code, instructions, ...metadata} = source
        add(id + '/source:' + (index + 1), metadata, code ?? instructions ?? '')
      }
    }
    for (const [index, target] of state.report.tests.entries()) {
      const {root, cursor, more, ...test} = observed(target)
      add('test:' + (index + 1), {artifact: 'artifact:' + (roots.indexOf(root) + 1), ...test})
    }
    return next({phase: 'check', attempts: state.attempts, report: state.report}, 'developer_check', {evidence})
  }
  const outcome = results[0].outcome
  if (outcome.status !== 'completed') return finish(outcome)
  if (state.phase === 'build') {
    const report = outcome.content
    const targets = [...new Set([...report.installations, ...baseline, ...report.tests])]
    if (!targets.length) return missing(report)
    return {state: {...state, phase: 'inspect', report, observations: {}, pending: targets.map(target => ({target})), offset: calls.length}, consume,
      calls: targets.map(target => ({target: 'inspect_agent', args: {target}}))}
  }
  const problems = Object.entries(outcome.content)
    .filter(([, answer]) => answer.choice !== 'complete')
    .map(([criterion, answer]) => criterion + ': ' + answer.choice)
  return review(state.report, problems, state.attempts)
}
