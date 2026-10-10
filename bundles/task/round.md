---
name: task_round
description: Pass the exact goal and retained progress to one connected worker and record its result.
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
tools:
  - task_execute:
      output: true
  - task_check
next:
  select: $.output.decision
  cases:
    continue: task_round
    completed: task_finish
    blocked: task_finish
---
export default async function(input, tools, context) {
  const work = tools.task_execute({...input.request, report: input.progress.report, problems: input.progress.problems,
    carry: input.progress.carry, evidence: input.progress.evidence, review: input.review})
  const progress = await work
  const receipt = await context.receipt(work)
  const state = {...input, progress, rounds: input.rounds + 1,
    history: [...input.history, {callId: receipt.callId, executionId: receipt.executionId,
      summary: progress.report.summary ?? null, problems: progress.problems, review: input.review}]}
  if (progress.blocked) return {...state, decision: 'blocked', review: null}
  const {carry, ...observed} = progress
  let review
  try {
    review = await tools.task_check({request: input.request, progress: observed,
      rounds: state.rounds, history: state.history, review: input.review})
  } catch (error) {
    if (error.outcome?.status !== 'failed') throw error
    return {...state, decision: 'blocked', review: null, progress: {...progress, blocked: true,
      problems: [...progress.problems, 'Independent review could not complete: ' + JSON.stringify(error.outcome.content)
        + '. Completed work is retained in report and work receipts; do not repeat its effects.']}}
  }
  return {...state, decision: review.decision, review}
}
