---
name: developer_work
description: Build, inspect, check and revise agents in at most three attempts. Copy the user's request into goal and the preceding work report into previous.
language: javascript
input:
  type: object
  properties:
    goal:
      type: string
      description: Copy the current user message exactly. Do not change, omit or add words. Put the prior work report in previous.
    previous:
      type: object
      description: The preceding developer_work report for a follow-up, or an empty object for the first request.
      properties:
        summary: {type: string}
        installations: {type: array, items: {type: string}}
        tests: {type: array, items: {type: string}}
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
tools: [developer_build, inspect_agent, developer_check]
---
export function step({state, input, calls, results}) {
  const consume = results.map(result => result.id)
  const next = (state, target, args) => ({state, consume, calls: [{target, args}]})
  const finish = result => ({state, consume, calls: [], result})
  const baseline = input.previous.installations ?? []
  if (state === null) return next({phase: 'build', attempts: 1}, 'developer_build',
    {goal: input.goal, previous: input.previous, problems: []})
  if (state.phase === 'inspect') {
    const batch = calls.slice(state.offset, state.offset + state.targets.length)
    if (batch.some(call => call.outcome === null)) return {state, consume, calls: []}
    const uncertain = batch.find(call => !['completed', 'failed'].includes(call.outcome.status))
    if (uncertain) return finish(uncertain.outcome)
    const evidence = batch.map((call, index) => ({target: state.targets[index], outcome: call.outcome}))
    const observed = target => evidence.find(item => item.target === target)?.outcome
    const installation = root => {
      const result = observed(root)
      return result?.status === 'completed' && result.content.root === root && result.content.composition
    }
    const verified = state.report.installations.length > 0
      && state.report.installations.every(root => installation(root) && observed(root).content.available === true)
      && baseline.every(installation)
      && state.report.tests.every(id => {
        const result = observed(id)
        return result?.status === 'completed' && result.content.executionId === id
      })
    return next({...state, phase: 'check', verified},
      'developer_check', {goal: input.goal, report: state.report, evidence})
  }
  const outcome = results[0].outcome
  if (outcome.status !== 'completed') return finish(outcome)
  if (state.phase === 'build') {
    const report = outcome.content
    const targets = [...new Set([...report.installations, ...baseline, ...report.tests])]
    if (!targets.length) return next({...state, phase: 'check', report, verified: false},
      'developer_check', {goal: input.goal, report, evidence: []})
    return {state: {...state, phase: 'inspect', report, targets, offset: calls.length}, consume,
      calls: targets.map(target => ({target: 'inspect_agent', args: {target}}))}
  }
  const {problems} = outcome.content
  const accepted = problems.length === 0 && state.verified
  const remaining = state.verified ? problems : [...problems, 'Report must identify available installations and real test executions.']
  if (accepted || state.attempts >= 3) return finish({status: 'completed', content: {
    done: accepted, problems: remaining, report: state.report, attempts: state.attempts,
  }})
  return next({phase: 'build', attempts: state.attempts + 1}, 'developer_build',
    {goal: input.goal, previous: state.report, problems: remaining})
}
