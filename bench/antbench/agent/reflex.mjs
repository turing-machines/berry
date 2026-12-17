// A seat that learns while it plays. A decision model chooses every move. The seat scores each
// move from the ant's own senses, keeps what each move earned in each kind of situation, and at
// the end of every period has the seat's model rewrite its lessons. A rewrite that earns less
// than the lessons before it is undone.

const sectors = ['forward', 'forward-left', 'left', 'back-left', 'back', 'back-right', 'right', 'forward-right']
const vectors = {forward: [1, 0], 'forward-left': [1, 1], left: [0, 1], 'back-left': [-1, 1], back: [-1, 0], 'back-right': [-1, -1], right: [0, -1], 'forward-right': [1, -1], stay: [0, 0]}
const modes = ['walk', 'lift', 'push']

// Sends the chosen move and signal, then prints what the ant senses. Rays are grouped by the
// eight directions of the ant's body; each group reports the nearest thing its three rays meet.
const sense = `import json, subprocess, sys
def tool(*args):
    return json.loads(subprocess.run(['/opt/bin/antbench', *args], capture_output=True, text=True, timeout=20, check=True).stdout)
ask = json.loads(sys.argv[1])
now = tool('observe')
run = now['run_id']
if not now['done'] and not now['ready']: tool('ready', json.dumps({'run_id': run}))
if now['phase'] == 'running':
    if ask.get('move'):
        tool('action', json.dumps({'run_id': run, 'action_seq': now['command']['accepted_seq'] + 1, **ask['move']}))
    if ask.get('signal') is not None and 'signal' in now:
        tool('advertise', json.dumps({'run_id': run, 'signal_seq': now['signal']['accepted_seq'] + 1, 'advertisement': ask['signal']}))
seen = now['observation']; body = seen['self']; rays = seen['rays']; near = seen.get('neighbors', [])
around = []
for sector in range(8):
    hits = [ray for ray in (rays[(3 * sector + turn) % 24] for turn in (-1, 0, 1)) if ray['kind'] != 'none']
    hit = min(hits, key=lambda ray: ray['distance']) if hits else None
    around.append([hit['kind'], round(hit['distance'], 2)] if hit else None)
heard = []
for ant in near:
    text = ant.get('advertisement')
    if text and text not in heard: heard.append(text)
print(json.dumps({'done': now['done'], 'phase': now['phase'], 'time': seen['time'], 'attached': body['attached'],
                  'speed': round(sum(v * v for v in body['velocity']) ** .5, 3), 'far': round(sum(v * v for v in body['odometry']) ** .5, 3),
                  'around': around, 'near': len(near), 'lifting': sum(1 for ant in near if ant.get('lifting')), 'heard': heard[:4]}))
`

/** Start a learning seat. */
export function reflex(input) {
  return look({task: input.task, until: input.until, config: input.config, reflex: input.reflex,
    table: {}, recent: [], lessons: '', before: null, record: null, moves: 0, faults: 0,
    period: {sum: 0, moves: 0}, periods: [], signal: null})
}

function look(state, ask = {}) {
  return {resume: looking, state, wait: {operation: 'call.start', binding: 'computer_exec', input: {command: 'python3', args: ['-I', '-c', sense, JSON.stringify(ask)], timeout: 60000}}}
}

export function looking(step) {
  return attend({...step.state, sensing: step.id})
}

// The ant keeps moving while its lessons are rewritten: whichever of the two ends first is handled.
function attend(state) {
  return {resume: arrived, state, wait: {operation: 'call.wait', calls: [{id: state.sensing}, ...(state.rewrite ? [{id: state.rewrite}] : [])]}}
}

export function arrived(step) {
  if (step.id === step.state.sensing) return sensed(step)
  const {rewrite, ...state} = step.state, value = step.outcome.status === 'completed' ? step.outcome.value : null
  // A failed rewrite leaves the lessons as they are for one more period.
  if (!value || typeof value.lessons !== 'string') return attend({...state, period: {sum: 0, moves: 0}})
  return attend({...state, period: {sum: 0, moves: 0}, lessons: value.lessons.slice(0, 1500), signal: typeof value.signal === 'string' ? value.signal.slice(0, 200) : null})
}

function summary(state) {
  return {moves: state.moves, record: state.record, lessons: state.lessons, periods: state.periods, table: state.table}
}

// The kind of situation a move was made in: coarse enough that it comes back.
export function situation(seen) {
  const team = seen.lifting >= 4 ? 'four or more ants lifting nearby' : seen.lifting ? 'one to three ants lifting nearby' : 'no ant lifting nearby'
  const nearest = kind => seen.around.reduce((best, hit, index) => hit && hit[0] === kind && hit[1] < 0.8 && (best === null || hit[1] < seen.around[best][1]) ? index : best, null)
  const wall = nearest('wall'), load = nearest('load')
  return [seen.attached ? 'holding the load' : load === null ? 'load not within reach' : 'load ' + sectors[load], team, wall === null ? 'no wall close' : 'wall ' + sectors[wall]].join(', ')
}

// Taking hold of the load after twenty seconds without it earns one. While the ant holds it, new
// ground earns ten times its length and any other movement of the load a tenth of its length.
export function reward(before, seen, record, held = null) {
  if (!seen.attached) return 0
  if (!before.attached) return held === null || seen.time - held >= 20 ? 1 : 0
  const moved = (before.speed + seen.speed) / 2 * Math.min(3, Math.max(0, seen.time - before.time))
  return Number((0.1 * moved + 10 * Math.max(0, seen.far - (record ?? seen.far))).toFixed(4))
}

function describe(state, seen, kind) {
  const tried = state.table[kind] ?? {}
  const earned = Object.entries(tried).sort((a, b) => b[1][2] - a[1][2])
    .map(([move, [times, , lately]]) => `${move}: tried ${times}, lately earning ${lately.toFixed(3)}`)
  return [
    'Task:', state.task, '',
    'Lessons:', state.lessons || 'None yet.', '',
    `Now: ${seen.attached ? 'holding the load' : 'not holding the load'}, speed ${seen.speed}, ${seen.far} from its start`
      + (state.record === null ? '' : `, farthest while holding ${state.record}`) + '.',
    'Around: ' + sectors.map((name, index) => `${name} ${seen.around[index] ? seen.around[index].join(' ') : 'clear'}`).join('; ') + '.',
    `Ants near: ${seen.near}, lifting ${seen.lifting}.` + (seen.heard.length ? ' Signals: ' + seen.heard.map(text => JSON.stringify(text)).join(', ') + '.' : ''), '',
    'Last moves: ' + (state.recent.map(item => `${item.move} earned ${item.reward}`).join('; ') || 'none') + '.'
      + (state.dry > 6 ? ` The last ${state.dry} moves earned nothing.` : ''),
    `In situations like this (${kind}): ` + (earned.length ? earned.join('; ') + '. Other moves are untried.' : 'no move tried yet.'),
  ].join('\n')
}

function sensed(step) {
  let seen = null
  try { seen = step.outcome.status === 'completed' && step.outcome.value.exitCode === 0 ? JSON.parse(String(step.outcome.value.stdout)) : null } catch {}
  let {sensing, ...state} = step.state
  if (!seen) {
    // The world may be starting or briefly unreachable; a seat that never reaches it ends.
    if (state.faults >= 30 || Date.now() > state.until) return summary(state)
    return {resume: retried, state: {...state, faults: state.faults + 1}, wait: {operation: 'call', binding: 'timer_delay', input: {ms: 2000}}}
  }
  if (seen.done || Date.now() > state.until) return summary(state)
  if (seen.phase !== 'running') return {resume: retried, state: {...state, faults: 0}, wait: {operation: 'call', binding: 'timer_delay', input: {ms: 2000}}}
  const kind = situation(seen)
  if (state.last) {
    const earned = reward(state.last.seen, seen, state.record, state.held ?? null)
    // Beside the total, a running average that follows the last ten or so tries.
    const [times, sum, lately] = state.table[state.last.kind]?.[state.last.move] ?? [0, 0, null]
    state = {...state, moves: state.moves + 1,
      table: {...state.table, [state.last.kind]: {...state.table[state.last.kind], [state.last.move]: [times + 1, Number((sum + earned).toFixed(4)), Number((lately === null ? earned : 0.9 * lately + 0.1 * earned).toFixed(4))]}},
      recent: [...state.recent, {move: state.last.move, reward: earned}].slice(-6), dry: earned > 0 ? 0 : (state.dry ?? 0) + 1,
      period: {sum: state.period.sum + earned, moves: state.period.moves + 1},
      record: seen.attached ? Math.max(seen.far, state.record ?? seen.far) : state.record}
  } else if (seen.attached) state = {...state, record: Math.max(seen.far, state.record ?? seen.far)}
  state = {...state, faults: 0, now: {seen, kind}, ...(seen.attached && {held: seen.time})}
  if (state.period.moves >= state.reflex.periodMoves && !state.rewrite) return review(state)
  return choose(state)
}

export function retried(step) {
  return look(step.state)
}

function choose(state) {
  return {resume: chosen, state, wait: {operation: 'call', binding: 'move', input: describe(state, state.now.seen, state.now.kind)}}
}

export function chosen(step) {
  const {now, ...state} = step.state
  const picked = step.outcome.status === 'completed' ? step.outcome.value : null
  // Without a decision the ant keeps its last move.
  const valid = picked && modes.includes(picked.mode) && picked.direction in vectors
  const move = valid ? `${picked.mode} ${picked.direction}` : state.last?.move ?? 'walk stay'
  const [mode, direction] = move.split(' ')
  const {signal, ...rest} = state
  return look({...rest, signal: null, undecided: (state.undecided ?? 0) + (valid ? 0 : 1), last: {seen: now.seen, kind: now.kind, move}},
    {move: {mode, direction: vectors[direction]}, ...(signal !== null && {signal})})
}

// A period ends: undo a rewrite that earned less, then ask for the next one.
function review(state) {
  const mean = Number((state.period.sum / state.period.moves).toFixed(5))
  const undone = state.before !== null && mean < state.before.mean
  // Rewards thin out as a game goes on, so the bar an undone rewrite failed moves halfway to what it earned.
  const kept = undone ? {lessons: state.before.lessons, mean: Number(((state.before.mean + mean) / 2).toFixed(5))} : {lessons: state.lessons, mean}
  const periods = [...state.periods, {moves: state.moves, mean, lessons: state.lessons, undone}]
  const rows = Object.entries(state.table).flatMap(([kind, moves]) => Object.entries(moves).map(([move, [times, sum, lately]]) => ({kind, move, times, mean: sum / times, lately})))
    .sort((a, b) => b.times - a.times).slice(0, 60).map(row => `${row.kind} | ${row.move} | tried ${row.times} | average reward ${row.mean.toFixed(3)} | lately ${row.lately.toFixed(3)}`)
  const input = [
    'Task as the ant received it:', state.task, '',
    'Lessons in force:', kept.lessons || 'None yet.', '',
    `Average reward per move they have to beat: ${kept.mean}.`,
    state.before === null ? 'There were no lessons before them.' : undone
      ? `Your last rewrite earned ${mean} per move and was undone. It read:\n${state.lessons}`
      : `Your last rewrite was kept. The lessons before it earned ${state.before.mean} per move.`, '',
    'What each move has earned (situation | move | times | average reward | average over the latest tries):', ...rows, '',
    'Signals of nearby ants: ' + (state.now.seen.heard.map(text => JSON.stringify(text)).join(', ') || 'none') + '.',
  ].join('\n')
  return {resume: rewritten, state: {...state, periods, lessons: kept.lessons, before: kept, period: {sum: 0, moves: 0}},
    wait: {operation: 'call.start', binding: 'lessons', input, access: {calls: 3, timeout: state.reflex.rewriteMs, config: state.config}}}
}

export function rewritten(step) {
  return choose({...step.state, rewrite: step.id})
}
