---
name: task_round
description: Pass the exact goal and retained progress to one connected worker and record its result.
language: javascript
input:
  type: object
output:
  type: object
tools:
  - task_execute
  - developer_step
  - task_check
next:
  select: $.output.decision
  cases:
    continue: task_round
    completed: task_finish
    blocked: task_finish
---
export default async function(input, tools, context) {
  const worker = tools[input.request.worker]
  const work = worker({...input.request, report: input.progress.report, problems: input.progress.problems,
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
