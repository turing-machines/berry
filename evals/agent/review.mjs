async function invoke(pending) {
  const result = await (await pending).wait()
  if (result.status !== 'completed') throw new Error(result.status + ': ' + JSON.stringify(result.value))
  return result.value
}

/** Judge a sealed trial and record its assessment. */
export async function review(input, ctx) {
  const evidence = await invoke(ctx.call('eval_snapshot', input.outcome ?? null))
  const grades = await Promise.all(input.graders.map(grader =>
    invoke(ctx.call('eval_grade', grader, input.timeout ? {timeout: input.timeout} : undefined))))
  const required = grades.filter(grade => grade.required)
  const status = required.some(grade => grade.status === 'fail') ? 'fail'
    : required.some(grade => grade.status === 'error') ? 'error'
    : !required.length || !evidence.complete || required.some(grade => grade.status === 'inconclusive') ? 'inconclusive' : 'pass'
  return {id: input.id, trialId: input.trialId, sessionId: ctx.sessionId, revision: input.revision,
    at: new Date().toISOString(), evidence: evidence.hash, status, grades, charges: await invoke(ctx.call('eval_charges', null))}
}
