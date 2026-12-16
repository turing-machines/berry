import {conversation} from './conversation.mjs'

/**
 * @param {object} argument
 * @returns {null}
 */
export async function exercise(argument, ctx) {
  const {input, parameters} = argument
  const script = conversation(parameters)
  async function call(pending) {
    const result = await (await pending).wait()
    if (result.status !== 'completed') throw new Error(JSON.stringify(result))
    return result.value
  }
  let event = await call(ctx.call('subject', {operation: 'start', value: input, until: 'output', step: 'First response'}))
  let turn = 0
  let observation
  while (event.type === 'output') {
    let reply
    try {reply = script.respond(event.value)}
    catch {observation = script.observation(event.value); break}
    if (parameters.restartAfter === turn + 1) await call(ctx.call('subject', {operation: 'restart'}))
    event = await call(ctx.call('subject', {operation: 'send', value: reply, until: 'output', step: 'Reply ' + ++turn}))
  }
  observation ??= script.observation(event.value?.status === 'completed' ? event.value.value : null)
  await call(ctx.call('record', {name: 'case', value: observation}))
  return null
}
