/**
 * @param {object} argument
 * @returns {null}
 */
export async function greet(argument, ctx) {
  const {input} = argument
  const reply = await (await ctx.call('subject', {operation: 'start', value: input, until: 'outcome', step: 'Receive greeting'})).wait()
  if (reply.status !== 'completed') throw new Error(JSON.stringify(reply.value))
  const receipt = await (await ctx.call('record', {name: 'greeting', value: reply.value.value})).wait()
  if (receipt.status !== 'completed') throw new Error(JSON.stringify(receipt.value))
  return null
}
