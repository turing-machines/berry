---
name: task_finish
description: Return the retained task result without rewriting it or promoting unresolved review problems to success.
language: javascript
port:
  input: false
  output: true
  limits:
    messages: 1024
    bytes: 4194304
    pending: 16
input:
  type: object
output:
  type: object
---
export default function(input) {
  const problems = [...input.progress.problems]
  const completed = input.decision === 'completed' && !input.progress.blocked && problems.length === 0
  const reason = input.decision === 'completed' && !completed ? 'unresolved_review' : input.review?.reason ?? 'dependency_failed'
  if (!completed && !problems.length) problems.push('Task blocked: ' + reason)
  return {status: completed ? 'completed' : 'blocked', goal: input.request.goal,
    report: input.progress.report, problems, rounds: input.rounds, reason,
    work: input.history.map(({callId, executionId}) => ({callId, executionId}))}
}
