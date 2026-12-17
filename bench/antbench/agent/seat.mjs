// The reference launcher's loop: one prompt at every turn end, for a bounded
// number of rounds, while the run's loop window is open.
export const loopPrompt = 'Keep controlling your ant until observe says done. If it already says done, reply with one line and stop.'

/** Play one seat: the task text first, then the loop prompt after every turn. */
export function seat(input) {
  return next({...input, round: 0, previous: null, rounds: []})
}

seat.description = 'Play one seat of an AntBench team game.'
seat.input = {
  type: 'object', additionalProperties: false, required: ['routine', 'task', 'until', 'maxRounds', 'roundCalls', 'roundTimeoutMs', 'config'],
  properties: {
    routine: {enum: ['ant', 'ant_signals']},
    task: {type: 'string', minLength: 1},
    until: {type: 'integer', minimum: 0},
    maxRounds: {type: 'integer', minimum: 0},
    roundCalls: {type: 'integer', minimum: 3},
    roundTimeoutMs: {type: 'integer', minimum: 1},
    config: {type: 'object'},
  },
}

function next(state) {
  const remaining = state.until - Date.now()
  if (state.round >= state.maxRounds || state.round > 0 && remaining <= 0) return {rounds: state.rounds}
  return {resume: started, state: {...state, startedAt: Date.now()}, wait: {
    operation: 'call.start', binding: state.routine, input: state.round ? loopPrompt : state.task,
    access: {calls: state.roundCalls, timeout: Math.max(1, Math.min(state.roundTimeoutMs, remaining)), config: state.config,
      ...(state.previous && {fork: {call: state.previous}})},
  }}
}

export function started(step) {
  return {resume: finished, state: step.state, wait: {operation: 'call.wait', calls: [{id: step.id}]}}
}

export function finished(step) {
  const {startedAt, ...state} = step.state
  const {status, value} = step.outcome
  // A turn cut off by its time limit keeps its conversation up to the last settled tool call.
  return next({...state, round: state.round + 1, previous: status === 'completed' || status === 'deadline' ? step.id : state.previous,
    rounds: [...state.rounds, {round: state.round, call: step.id, status, startedAt, endedAt: Date.now(),
      ...(status === 'completed' ? {reply: String(value).slice(0, 2000)} : {failure: value ?? null})}]})
}
