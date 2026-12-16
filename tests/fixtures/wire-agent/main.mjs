export function main(input) {return {resume: onInput, state: null, wait: {operation: 'io.read'}}}
export async function onInput(step, ctx) {
  if (step.message.done) return 'closed'
  const value = step.message.value
  await ctx.io.write(value)
  return value
}
