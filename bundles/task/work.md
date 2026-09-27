---
name: task_work
description: Draft, check, and revise a deliverable with at most three attempts.
language: javascript
input: {type: string}
output:
  type: object
  properties:
    done: {type: boolean}
    problems: {type: array, items: {type: string}}
    candidate: {type: string}
    attempts: {type: integer, minimum: 1, maximum: 3}
  required: [done, problems, candidate, attempts]
  additionalProperties: false
tools: [task_draft, task_check]
---
export function step({state, input, results}) {
  const consume = results.map(result => result.id)
  const next = (state, target, args) => ({state, consume, calls: [{target, args}]})
  const finish = result => ({state, consume, calls: [], result})
  if (state === null) return next({phase: 'draft', attempts: 1}, 'task_draft',
    {goal: input, candidate: '', problems: []})
  const outcome = results[0].outcome
  if (outcome.status !== 'completed') return finish(outcome)
  if (state.phase === 'draft') return next({...state, phase: 'check', candidate: outcome.content},
    'task_check', {goal: input, candidate: outcome.content})
  const {done, problems} = outcome.content
  const accepted = done && problems.length === 0
  if (accepted || state.attempts >= 3) return finish({status: 'completed', content: {
    done: accepted, problems, candidate: state.candidate, attempts: state.attempts,
  }})
  return next({phase: 'draft', attempts: state.attempts + 1}, 'task_draft',
    {goal: input, candidate: state.candidate, problems})
}
