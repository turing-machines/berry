/**
 * Collect the output of an accepted Gemini video operation in this session using its operationId. A collection never submits another generation.
 * @param {{operationId: string}} input
 */
export function collect(input) {
  return {resume: collected, state: null, wait: {operation: 'call', binding: 'media_result', input,
    io: {input: 'parent', output: 'parent'}, access: {permissions: ['media_result', 'content_retain']}}}
}

export function collected(step) {
  if (step.outcome.status !== 'completed') throw step.outcome
  return step.outcome.value
}
