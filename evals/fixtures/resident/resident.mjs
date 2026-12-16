/**
 * Retain an independent sum while awaiting port input.
 * @param {number} total
 */
export function counter(total) {
  return {resume: received, state: total, wait: {operation: 'io.read'}}
}
export async function received(step, ctx) {
  const total = step.state
  const message = step.message
  if (message.done) return total
  const next = total + message.value
  await ctx.io.write(next)
  return counter(next)
}
