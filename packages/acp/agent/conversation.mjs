const ports = {input: 'parent', output: 'parent'}

function opening(input, once) {
  if (!input || (!!input.account === !!input.session) || (once && !Array.isArray(input.prompt)))
    throw new Error('Choose one ACP account or original native session, and a prompt for delegation')
  const target = input.session ? {session: input.session} : {account: input.account}
  return {resume: opened, state: {once, prompt: input.prompt ?? null},
    wait: {operation: 'call', binding: 'acp_session_open', input: target, io: ports}}
}
export function open(input) {return opening(input, false)}
export function delegate(input) {return opening(input, true)}

function readInput(state) {return {resume: incoming, state, wait: {operation: 'io.read'}}}
function prompt(state, input) {
  if (!Array.isArray(input?.prompt)) throw new Error('ACP conversation messages require a prompt array')
  return {resume: finished, state, wait: {operation: 'call', binding: 'acp_session_prompt',
    input: {session: state.session, prompt: input.prompt}, io: ports}}
}
export async function opened(step, ctx) {
  const outcome = step.outcome
  if (outcome.status !== 'completed') return {outcome}
  const {session} = outcome.value, {once, prompt: first} = step.state
  await ctx.io.write({type: 'acp.session.opened', session})
  return first === null ? readInput({session, once}) : prompt({session, once}, {prompt: first})
}
export function incoming(step) {
  const {session, once} = step.state, message = step.message
  return message.done ? {session} : prompt({session, once}, message.value)
}
export async function finished(step, ctx) {
  const {session, once} = step.state, outcome = step.outcome
  // Recovery receives this admitted child's outcome. An uncertain turn can
  // accept a new user instruction but must never submit the old prompt again.
  if (once) return {session, outcome}
  await ctx.io.write({type: 'acp.turn', outcome})
  return readInput({session, once})
}
