/** Generate one image, video or piece of music with an explicit Gemini media model and prompt. For video, supply seconds. Image and video accept a retained PNG or JPEG reference. Returns the generated file and provider receipt, or the original operation ID when submission remains unconfirmed. */
export function generate(input) {
  const operationId = crypto.randomUUID()
  return {resume: submitted, state: {operationId}, wait: {operation: 'call', binding: 'media_generate',
    input: {...input, operationId}, access: {permissions: ['media_generate', 'content_retain']}}}
}

export function submitted(step) {
  const outcome = step.outcome
  if (outcome.status === 'completed' && outcome.value.files || outcome.status !== 'completed' && outcome.status !== 'unknown') return outcome
  // The checkpoint predates the paid submission. Reading its key after a
  // crash can recover a known video without ever repeating the POST.
  return {resume: collected, state: null, wait: {operation: 'call', binding: './collect.mjs#collect', input: step.state}}
}

export function collected(step) {
  return step.outcome
}
