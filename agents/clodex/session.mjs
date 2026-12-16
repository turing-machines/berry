import {outcomeError} from './ui/outcome.mjs'

/** Run one coding request or a continuing interactive terminal coding session. */
export function main(input, ctx) {
  if (typeof input === 'string' && input.trim()) {
    return {resume: singleDone, state: null,
      wait: {operation: 'call', binding: 'clodex', input: {session: ctx.sessionId, messages: [input.trim()]}, io: {output: 'parent'}}}
  }
  return listen({lastCallId: null, messages: []})
}

export function singleDone(step) {
  if (step.outcome.status !== 'completed') throw step.outcome
  return step.outcome.value
}

async function startTurn(state, ctx) {
  await ctx.io.write({event: 'turn', phase: 'start'})
  const input = {session: ctx.sessionId, messages: state.messages}
  return {resume: started, state: {...state, submitted: state.messages.length, review: false},
    wait: {operation: 'call.start', binding: 'clodex', input,
      ...(state.lastCallId && {access: {fork: {call: state.lastCallId}}})}}
}

async function startReview(state, paths, ctx) {
  await ctx.io.write({event: 'turn', phase: 'start'})
  return {resume: started, state: {...state, submitted: state.messages.length, review: true},
    wait: {operation: 'call.start', binding: 'review',
      ...(state.lastCallId && {access: {fork: {call: state.lastCallId}}}),
      input: {goal: 'Review recent workspace changes for defects and drift.', paths}}}
}

export function started(step) {
  return listen({...step.state, task: step.id})
}

function listen(state) {
  if (!state.read && !state.closed) return {resume: listening, state,
    wait: {operation: 'call.start', binding: 'io_read', input: {}}}
  return select(state)
}

export function listening(step) {
  return select({...step.state, read: step.id})
}

function select(state) {
  const calls = []
  if (state.read) calls.push({id: state.read})
  if (state.task) calls.push({id: state.task, output: true})
  return {resume: selected, state, wait: {operation: 'call.wait', calls}}
}

export async function selected(step, ctx) {
  const {state} = step
  if (step.id === state.read) {
    if (step.outcome.status !== 'completed') throw step.outcome
    const {read, ...rest} = state
    const input = step.outcome.value
    if (input.done) return state.task ? select({...rest, closed: true}) : null
    const value = input.value
    if (value && typeof value === 'object' && !Array.isArray(value) && typeof value.command === 'string') {
      if (value.command === 'review' && !rest.task) {
        const paths = Array.isArray(value.paths) ? value.paths.filter(p => typeof p === 'string' && p.trim()) : ['.']
        return startReview(rest, paths.length ? paths : ['.'], ctx)
      }
      return listen(rest)
    }
    const text = typeof value === 'string' ? value.trim() : JSON.stringify(value)
    if (!text) return listen(rest)
    const next = {...rest, messages: [...rest.messages, text]}
    return state.task ? listen(next) : startTurn(next, ctx)
  }

  const {task, submitted, review, ...next} = state
  const {outcome} = step
  if (!review && step.forkable) next.lastCallId = task
  if (outcome.status === 'cancelled') {
    await ctx.io.write({event: 'turn', phase: 'interrupted'})
  } else if (outcome.status !== 'completed') {
    await ctx.io.write({event: 'turn', phase: 'failed', status: outcome.status, error: outcomeError(outcome)})
  } else if (!review && next.messages.length > submitted) {
    return startTurn({...next, messages: next.messages.slice(submitted)}, ctx)
  } else {
    await ctx.io.write({event: 'turn', phase: 'end', reply: String(outcome.value ?? '')})
  }
  return next.closed ? null : select({...next, messages: []})
}
