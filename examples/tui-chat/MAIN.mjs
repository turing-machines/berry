/** Receive terminal messages and publish one reply per turn. */
export function main(input, ctx) {
  return answer([], input, ctx)
}

function receive(conversation) {
  return {resume: received, state: conversation, wait: {operation: 'call', binding: 'io_read', input: {}}}
}

export function received(step, ctx) {
  if (step.outcome.status !== 'completed') throw step.outcome
  if (step.outcome.value.done) return null
  return answer(step.state, step.outcome.value.value, ctx)
}

function answer(conversation, message, ctx) {
  if (typeof message !== 'string' || !message.trim()) return receive(conversation)
  const input = {conversation, message, session: ctx.sessionId}
  return {resume: answered, state: input, wait: {operation: 'call', binding: 'chat', input}}
}

export function answered(step) {
  if (step.outcome.status !== 'completed') throw step.outcome
  const reply = step.outcome.value
  const conversation = [...step.state.conversation, {message: step.state.message, reply}].slice(-8)
  return {resume: published, state: conversation, wait: {operation: 'call', binding: 'io_write', input: {value: reply}}}
}

export function published(step) {
  if (step.outcome.status !== 'completed') throw step.outcome
  return receive(step.state)
}
