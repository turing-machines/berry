/** Run the scenario once, then review its observations. */
export function evaluate(argument) {
  const {scenario, ...assessment} = argument
  return {resume: collected, state: assessment, wait: {operation: 'call', binding: 'eval_scenario', input: scenario}}
}

export function collected({outcome, state}) {
  return {resume: reviewed, state: null, wait: {operation: 'call', binding: './review.mjs#review', input: {...state, outcome}}}
}

export function reviewed({outcome}) {
  if (outcome.status !== 'completed') throw new Error('Review ' + outcome.status + ': ' + JSON.stringify(outcome.value))
  return outcome.value
}
