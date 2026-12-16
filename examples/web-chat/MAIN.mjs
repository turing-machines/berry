/** Receive web chat messages and publish each finished answer. */
export function main(input, ctx) {
  if (typeof input === 'string' && input.trim() || Array.isArray(input?.parts)) return answer([], input, ctx)
  return listen([])
}

function listen(conversation) {
  return {resume: received, state: conversation, wait: {operation: 'io.read'}}
}

export function received({message, state}, ctx) {
  if (message.done) return null
  return answer(state, message.value, ctx)
}

async function message(value, ctx) {
  if (!Array.isArray(value?.parts)) return value
  const call = await ctx.call('content_retain', {value})
  const outcome = await call.wait()
  if (outcome.status !== 'completed') throw new Error('Could not retain the attached message')
  return {parts: value.parts, content: outcome.value}
}

async function answer(conversation, value, ctx) {
  const messages = [await message(value, ctx)]
  const input = {session: ctx.sessionId, conversation, messages}
  return {resume: answered, state: {conversation, messages},
    wait: {operation: 'call', binding: 'chat', input, io: {input: 'parent', output: 'parent'}}}
}

export async function answered({outcome, state}, ctx) {
  if (outcome.status !== 'completed') throw outcome
  const reply = outcome.value
  if (!reply) return null
  await ctx.io.write(reply)
  return listen([...state.conversation, {messages: state.messages, reply}].slice(-8))
}
