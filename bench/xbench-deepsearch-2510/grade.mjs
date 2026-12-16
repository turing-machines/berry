export async function grade({parameters, evidence: {delivered}}, ctx) {
  const evidence = ['delivered']
  if (delivered.outcome !== 'completed' || delivered.publications.length !== 1)
    return {status: 'fail', explanation: 'The subject did not deliver one final report.', evidence}

  const response = delivered.publications[0]
  // COS accepts an exact final-answer marker before asking its semantic judge.
  const marker = /最终答案:(.*)/u.exec(response)
  if (marker?.[1].trim() === parameters.answer)
    return {status: 'pass', explanation: 'Exact final-answer marker.', evidence}

  const result = await (await ctx.call('judge', {question: parameters.turns[0].question,
    reference: parameters.answer, response})).wait()
  if (result.status !== 'completed') throw new Error(JSON.stringify(result.value))
  return {status: result.value.correct ? 'pass' : 'fail', explanation: result.value.explanation, evidence}
}
