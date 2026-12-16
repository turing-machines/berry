export const text = {type: 'string'}
export const integer = {type: 'integer', minimum: 1}
export const array = items => ({type: 'array', items})
export const object = (properties, required = Object.keys(properties)) => ({type: 'object', properties, required, additionalProperties: false})
export const operand = object({$ref: text})

// Rethrow the exact child outcome so the native executor preserves its status.
export function completed({outcome}) {
  if (outcome.status !== 'completed') throw outcome
  return outcome.value
}

export async function valueOf(call) {
  const outcome = await (await call).wait()
  if (outcome.status === 'completed') return outcome.value
  const detail = outcome.value?.message ?? outcome.value?.error ?? (typeof outcome.value === 'string' && outcome.value)
  const status = outcome.value?.status
  throw new Error([outcome.status, detail?.message ?? (typeof detail === 'string' && detail),
    outcome.value?.error?.code, typeof status === 'number' && 'HTTP ' + status,
    outcome.status === 'unknown' && 'Check the original operation before submitting it again.'].filter(Boolean).join(' · '))
}

// Publish external work through the same output port as the agent's own updates.
export async function track(ctx, label, operation) {
  await ctx.io.write({progress: label})
  try {return await operation()}
  catch (error) {
    await ctx.io.write({progress: label + ' — failed: ' + error.message})
    throw error
  }
}

progress.description = 'Show a research update.'
progress.input = object({message: text})
export async function progress({message}, ctx) {
  await ctx.io.write({progress: message})
  return null
}
