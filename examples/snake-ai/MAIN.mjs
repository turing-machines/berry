export async function classify({head, apple, choices}, ctx) {
  const questions = {direction: {type: 'choice', instructions: 'Which step safely collects the apple soonest?', criteria: choices}}
  const result = await (await ctx.call('move', {state: {head, apple}, questions})).wait()
  if (result.status !== 'completed') throw new Error('Classifier ' + result.status)
  return result.value.answers.direction.choice
}

export async function main(_input, ctx) {
  for (;;) {
    const message = await ctx.io.read()
    if (message.done) return null
    const {id, state} = message.value
    let reply
    try {
      reply = {id, move: await classify(state, ctx)}
    } catch (error) {
      reply = {id, error: error.message}
    }
    await ctx.io.write(reply)
  }
}
