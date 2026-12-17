// The reference launcher's loop: one prompt at every turn end, for a bounded
// number of rounds, while the run's loop window is open.
import {culture} from './culture.mjs'
import {reflex} from './reflex.mjs'
export * from './culture.mjs'
export * from './reflex.mjs'

export const loopPrompt = 'Keep controlling your ant until observe says done. If it already says done, reply with one line and stop.'

/** Play one seat: the task text first, then the loop prompt after every turn. */
export function seat(input) {
  if (input.culture) return culture(input)
  if (input.reflex) return reflex(input)
  return next({...input, round: 0, completed: 0, previous: null, rounds: [], checks: []})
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
    // With culture, the ant's model writes rules for its reflexes, and rules spread between neighbours.
    culture: {type: 'object', additionalProperties: false, required: ['windowMs', 'sliceMs', 'reviseMs', 'margin'], properties: {
      windowMs: {type: 'integer', minimum: 1000}, sliceMs: {type: 'integer', minimum: 1000}, reviseMs: {type: 'integer', minimum: 1000}, margin: {type: 'number', minimum: 0}}},
    // With reflex, a decision model chooses every move and the seat learns from what each earned.
    reflex: {type: 'object', additionalProperties: false, required: ['periodMoves', 'rewriteMs'], properties: {
      periodMoves: {type: 'integer', minimum: 1}, rewriteMs: {type: 'integer', minimum: 1000}}},
    // With a watch, a decision model reads the ant's own records while a turn runs.
    watch: {type: 'object', additionalProperties: false, required: ['everyMs', 'stalledChecks', 'quietMs'], properties: {
      everyMs: {type: 'integer', minimum: 1000}, stalledChecks: {type: 'integer', minimum: 1}, quietMs: {type: 'integer', minimum: 0}}},
  },
}

// Prints the table the decision model reads: the ant's own records, every tenth one.
const records = `import json, subprocess
def tool(*args):
    return json.loads(subprocess.run(['/opt/bin/antbench', *args], capture_output=True, text=True, timeout=20, check=True).stdout)
now = tool('observe')
page = tool('observe', json.dumps({'run_id': now['run_id'], 'after_seq': max(-1, now['latest_seq'] - 128), 'limit': 128}))
print(json.dumps({'done': now['done'], 'phase': now['phase']}))
print('time attached speed distance_from_start rays_on_load rays_on_wall ants_near ants_near_lifting')
for sample in page['samples'][::10] + page['samples'][-1:]:
    seen = sample['observation']; body = seen['self']; kinds = [ray['kind'] for ray in seen['rays']]; near = seen.get('neighbors', [])
    print(sample['time'], body['attached'], round(sum(v * v for v in body['velocity']) ** .5, 2), round(sum(v * v for v in body['odometry']) ** .5, 2),
          kinds.count('load'), kinds.count('wall'), len(near), sum(1 for ant in near if ant.get('lifting')))
`

export const stalledNote = minutes => `Your ant's own records show the load has not advanced for about ${minutes} minutes.`

function next(state) {
  const remaining = state.until - Date.now()
  if (state.completed >= state.maxRounds || state.round > 0 && remaining <= 0) return {rounds: state.rounds, checks: state.checks}
  const {note, ...rest} = state
  return {resume: started, state: {...rest, startedAt: Date.now()}, wait: {
    operation: 'call.start', binding: state.routine, input: state.round ? loopPrompt + (note ? '\n\n' + note : '') : state.task,
    access: {calls: state.roundCalls, timeout: Math.max(1, Math.min(state.roundTimeoutMs, remaining)), config: state.config,
      ...(state.previous && {fork: {call: state.previous}})},
  }}
}

export function started(step) {
  return wait({...step.state, turn: step.id})
}

// A turn ends by itself or by its time limit; with a watch, a timer may fire first.
function wait(state) {
  if (!state.watch) return {resume: finished, state, wait: {operation: 'call.wait', calls: [{id: state.turn}]}}
  if (!state.timer) return {resume: timed, state, wait: {operation: 'call.start', binding: 'timer_delay', input: {ms: state.watch.everyMs}}}
  return {resume: finished, state, wait: {operation: 'call.wait', calls: [{id: state.turn}, {id: state.timer}]}}
}

export function timed(step) {
  return wait({...step.state, timer: step.id})
}

export function finished(step) {
  if (step.id !== step.state.turn) {
    const {timer, ...state} = step.state
    return {resume: looked, state, wait: {operation: 'call', binding: 'computer_exec', input: {command: 'python3', args: ['-I', '-c', records], timeout: 60000}}}
  }
  const {startedAt, turn, ...state} = step.state
  const {status, value} = step.outcome
  // A turn cut off by its time limit or by the watch keeps its conversation up to the last settled tool call.
  const kept = status === 'completed' || status === 'deadline' || status === 'cancelled'
  return next({...state, round: state.round + 1, completed: state.completed + (state.note ? 0 : 1), previous: kept ? step.id : state.previous,
    rounds: [...state.rounds, {round: state.round, call: step.id, status, startedAt, endedAt: Date.now(), ...(state.note && {watch: state.note}),
      ...(status === 'completed' ? {reply: String(value).slice(0, 2000)} : status === 'failed' && {failure: value ?? null})}]})
}

export function looked(step) {
  const text = step.outcome.status === 'completed' && step.outcome.value.exitCode === 0 ? String(step.outcome.value.stdout) : ''
  const [first, ...table] = text.split('\n')
  // Without records, or once the game is over, there is nothing to judge.
  if (table.length < 3 || first.includes('"done": true') || !first.includes('"phase": "running"')) return wait(check(step.state, 'unread'))
  return {resume: judged, state: step.state, wait: {operation: 'call', binding: 'progress', input: table.join('\n')}}
}

export function judged(step) {
  const load = step.outcome.status === 'completed' ? step.outcome.value.load : 'unjudged'
  const state = check(step.state, load), {watch} = state
  const stalled = state.checks.length - 1 - state.checks.findLastIndex(item => item.load !== 'stalled')
  const now = Date.now()
  if (stalled < watch.stalledChecks || now - (state.interruptedAt ?? 0) < watch.quietMs) return wait(state)
  return {resume: interrupted, state: {...state, interruptedAt: now, note: stalledNote(Math.round(stalled * watch.everyMs / 60000))},
    wait: {operation: 'call', binding: 'call_cancel', input: {call: state.turn}}}
}

export function interrupted(step) {
  return {resume: finished, state: step.state, wait: {operation: 'call.wait', calls: [{id: step.state.turn}]}}
}

function check(state, load) {
  return {...state, checks: [...state.checks, {at: Date.now(), load}]}
}
