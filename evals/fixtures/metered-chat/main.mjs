// Billing checks need one model call per accepted line, including after a restart.
function listen(previous) {
  return {resume: receive, state: previous, wait: {operation: 'io.read'}}
}

/** Receive text and reply until the input port closes. */
export function main() {
  return listen([])
}

export async function receive(step, ctx) {
  const message = step.message
  if (message.done) return null
  const turn = {previous: step.state, message: message.value}
  return {resume: answered, state: turn, wait: {operation: 'call', binding: 'reply', input: turn}}
}

export async function answered({outcome, state}, ctx) {
  if (outcome.status !== 'completed') throw new Error('Unconfirmed model reply: ' + outcome.status)
  await ctx.io.write(outcome.value)
  return listen([...state.previous, {user: state.message, assistant: outcome.value}].slice(-8))
}
