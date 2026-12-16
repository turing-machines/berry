export async function main(_input, ctx) {
  const update = await ctx.io.read()
  if (update.done) return null
  const outcome = await (await ctx.call('./summarize.md', update.value)).wait()
  if (outcome.status !== 'completed') throw new Error(JSON.stringify(outcome))
  await ctx.io.write(outcome.value.summary)
  return outcome.value
}
