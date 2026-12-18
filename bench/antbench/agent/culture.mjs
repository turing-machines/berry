// A seat whose reflexes are rules it writes for itself. A small interpreter applies the rules
// twice a second from the ant's own senses, and learns from every reading what each direction
// is worth: a direction pays by the speed the ant had along it. Every window the seat measures what the rules
// earned, and then does one of three things: takes over a neighbour's rules that earned more,
// has its model revise the rules when the load is not gaining ground, or leaves them alone. A
// revision that earns less than the rules before it is undone. An ant shows its rules and what
// they earned in its signal, which is how rules spread through a team.

// The interpreter, the measurements and the rule check are one program in the ant's sandbox.
const program = `import json, math, os, random, subprocess, sys, time
HOME = os.path.expanduser('~')
BODY = {'f': (1, 0), 'fl': (1, 1), 'l': (0, 1), 'bl': (-1, 1), 'b': (-1, 0), 'br': (-1, -1), 'r': (0, -1), 'fr': (1, -1), '0': (0, 0)}
SENSED = ('+m', '-m', '+w', '-w', '+L', '-L', '+a', '-a', '?', 'k', '~')
WAYS = list(BODY.values())[:8]
QUANTITIES = ('far', 'speed', 'hold', 'wall', 'walls', 'sides', 'ahead', 'behind', 'load', 'loads', 'ants', 'lifters')
KNOWN = QUANTITIES + ('new',)
# What the ant learns, without anyone telling it what is good: what moving each way does to
# every quantity it senses, how wrong its last guesses of that were, and how often it pulled a
# way without going that way. Places are told apart by a coarse signature of the readings, and
# 'new' is how seldom the ant has been where a move took it.
def blank(): return {'out': [[0.0] * len(KNOWN) for _ in WAYS], 'miss': [1.0] * 8, 'drag': [0.0] * 8}
def learn(part, aim, velocity, changes, fresh):
    moved = snap(*velocity) if math.hypot(*velocity) > 0.03 else None
    for index, way in enumerate(WAYS):
        along = (velocity[0] * way[0] + velocity[1] * way[1]) / math.hypot(*way)
        if way == aim: part['drag'][index] += 0.1 * ((1.0 if along < 0.03 else 0.0) - part['drag'][index])
        else: part['drag'][index] *= 0.98
        sign = 1 if moved == way else -1 if moved == (-way[0], -way[1]) else 0
        row = part['out'][index]
        if not sign: continue
        if sign == 1:
            part['miss'][index] += 0.1 * (sum(abs(change - guess) for change, guess in zip(changes, row)) / len(changes) - part['miss'][index])
            row[-1] += 0.1 * (fresh - row[-1])
        for at, change in enumerate(changes): row[at] += (0.1 if sign == 1 else 0.05) * (sign * change - row[at])
# What each way is worth: the outcomes the measure asks for, the pull of the new and of the
# not yet understood, less the ways that did not give, and the ways the ants near it pull,
# turned into this ant's axes: a way a neighbour is going counts four times a way it only
# pulls. A way some ant on the load found a wall in is worth less the nearer that ant is in
# hops, and the way opposite it more.
def worths(part, weights, told=None, barred=None):
    return [sum(weight * guess for weight, guess in zip(weights, row)) + 0.5 * row[-1] + 0.3 * part['miss'][index] - 0.5 * part['drag'][index]
            + (told[index] if told else 0.0) + (0.5 * barred[(index + 4) % 8] - barred[index] if barred else 0.0) for index, row in enumerate(part['out'])]
def gauge(text):
    terms = []
    for part in text.replace(',', ' ').split():
        name, colon, weight = part.partition(':')
        if name not in QUANTITIES: raise ValueError('unknown quantity: ' + part)
        try: terms.append((name, float(weight) if colon else 1.0))
        except ValueError: raise ValueError('a weight is a number: ' + part)
    if len(terms) > 6: raise ValueError('a measure has at most six terms')
    return terms
def path(name): return os.path.join(HOME, name)
def read(name, default=''):
    try:
        with open(path(name)) as f: return f.read()
    except OSError: return default
def write(name, text):
    with open(path(name + '.new'), 'w') as f: f.write(text)
    os.replace(path(name + '.new'), path(name))
def parse(text):
    rules = []
    for part in [p.strip() for p in text.split(';') if p.strip()]:
        cond, arrow, act = part.partition('>')
        if not arrow: raise ValueError('a rule needs ">": ' + part)
        terms = []
        for term in cond.split('&'):
            term = term.strip(); no = term.startswith('!'); name = term[1:] if no else term
            if not (name in ('H', 'M', 'S', 'L', 'W', 'N', 'A', '*') or name[:2] == 'T:' and name[2:].isalnum() or name[:1] == 'R' and name[1:].isdigit()):
                raise ValueError('unknown condition: ' + term)
            terms.append((no, name))
        act, _, tag = act.strip().partition('!')
        bits = act.split()
        if len(bits) != 2 or bits[0] not in ('walk', 'lift', 'push') or not (bits[1] in BODY or bits[1] in SENSED):
            raise ValueError('unknown action: ' + act.strip())
        if tag and not tag.strip().isalnum(): raise ValueError('a tag is one word: ' + tag)
        rules.append((terms, bits[0], bits[1], tag.strip()))
    return rules
def tool(*args):
    return json.loads(subprocess.run(['/opt/bin/antbench', *args], capture_output=True, text=True, timeout=20, check=True).stdout)
def snap(x, y):
    if abs(x) < 1e-9 and abs(y) < 1e-9: return None
    turn = round(math.atan2(y, x) / (math.pi / 4)) % 8
    return [(1, 0), (1, 1), (0, 1), (-1, 1), (-1, 0), (-1, -1), (0, -1), (1, -1)][turn]
def ray(index): return (math.cos(index * math.pi / 12), math.sin(index * math.pi / 12))

if sys.argv[1] == 'write':
    try: parse(sys.argv[2]); gauge(sys.argv[4])
    except ValueError as error:
        print(json.dumps({'ok': False, 'error': str(error)})); sys.exit(0)
    write('rules.txt', sys.argv[2]); write('prefix.txt', sys.argv[3]); write('gauge.txt', sys.argv[4]); print(json.dumps({'ok': True}))
elif sys.argv[1] == 'stats':
    since = float(sys.argv[2]); rows = []
    for line in read('measure.jsonl').splitlines():
        try: row = json.loads(line)
        except ValueError: continue
        if row['t'] >= since: rows.append(row)
    held = [row for row in rows if row['h']]
    fired = {}
    for row in rows:
        count = fired.setdefault(str(row['r']), [0, 0]); count[0] += 1; count[1] += 1 if row['h'] and row['v'] > 0.03 else 0
    try: heard = json.loads(read('heard.json', '{}'))
    except ValueError: heard = {}
    try: state = json.loads(read('state.json', '{}'))
    except ValueError: state = {}
    try: learned = json.loads(read('learned.json', '{}'))
    except ValueError: learned = {}
    print(json.dumps({'state': state, 'samples': len(rows), 'held': len(held), 'moving': sum(1 for row in held if row['v'] > 0.03),
                      'first': held[0]['far'] if held else None, 'last': held[-1]['far'] if held else None,
                      'gauge': [rows[0].get('p'), rows[-1].get('p')] if rows else None, 'fired': fired, 'learned': learned,
                      'true': {name: sum(1 for row in rows if name in row.get('c', '')) for name in 'HMSLWNA'},
                      'heard': [text for text, seen in heard.items() if state.get('t', 0) - seen < 60]}))
else:
    until = time.monotonic() + float(sys.argv[2]); sent = None; shown = None; stalled = 0.0; pick = None; picked = -1e9; heard = {}
    try: heard = json.loads(read('heard.json', '{}'))
    except ValueError: pass
    try: model = json.loads(read('model.json', '{}'))
    except ValueError: model = {}
    if not all(isinstance(model.get(key), dict) and len(model[key].get('out', [])) == 8 for key in ('holding', 'free')):
        model = {'holding': blank(), 'free': blank(), 'seen': {}, 'swing': {}}
    if len(model.get('told', [])) != 8: model['told'] = [0.0] * 8
    bent = {}; was = None; before = None; weights = [0.0] * len(QUANTITIES); walled = {}; barred = [0.0] * 8
    done = False
    while time.monotonic() < until:
        started = time.monotonic()
        try: now = tool('observe')
        except (subprocess.SubprocessError, ValueError, OSError):
            time.sleep(1); continue
        run = now['run_id']; seen = now['observation']; body = seen['self']; near = seen.get('neighbors', []); t = seen['time']
        write('state.json', json.dumps({'done': now['done'], 'phase': now['phase'], 't': t}))
        if now['done']:
            done = True; break
        if not now['ready']: tool('ready', json.dumps({'run_id': run}))
        if now['phase'] != 'running':
            time.sleep(1); continue
        speed = math.hypot(*body['velocity']); holding = body['attached']
        stalled = stalled + 0.5 if holding and speed <= 0.03 else 0.0
        walls = [(r['distance'], i) for i, r in enumerate(seen['rays']) if r['kind'] == 'wall']
        loads = [(r['distance'], i) for i, r in enumerate(seen['rays']) if r['kind'] == 'load']
        state = 'holding' if holding else 'free'
        sides = [sum(1 for _, i in walls if low <= i <= high) for low, high in ((3, 9), (15, 21))]
        sizes = {'far': math.hypot(*body['odometry']), 'speed': speed, 'hold': 1.0 if holding else 0.0,
                 'wall': min(walls)[0] if walls else 1.6, 'walls': len(walls), 'sides': min(sides),
                 'ahead': sum(1 for _, i in walls if i <= 3 or i >= 21), 'behind': sum(1 for _, i in walls if 9 <= i <= 15),
                 'load': min(loads)[0] if loads else 1.6, 'loads': len(loads), 'ants': len(near), 'lifters': sum(1 for ant in near if ant.get('lifting'))}
        try: terms = gauge(read('gauge.txt'))
        except ValueError: terms = []
        total = sum(abs(weight) for _, weight in terms) or 1.0
        weights = [sum(weight for name, weight in terms if name == known) / total for known in QUANTITIES]
        stands = sum(weight * sizes[name] for name, weight in terms) if terms else None
        place = '%d.%d.%d.%d.%d' % (sizes['far'] / 0.5, len(walls) // 4, min(sides) // 2, holding, len(loads) // 4)
        model['seen'][place] = model['seen'].get(place, 0) + 1
        fresh = model['seen'][place] ** -0.5
        if sent and was == state and before is not None and sent[2] != (0, 0):
            # A change counts against its usual size, so quantities in any units teach alike.
            changes = []
            for name in QUANTITIES:
                step = sizes[name] - before[name]
                usual = model['swing'][name] = model['swing'].get(name, 0.0) + 0.02 * (abs(step) - model['swing'].get(name, 0.0))
                changes.append(math.tanh(step / (2 * usual)) if usual > 1e-6 else 0.0)
            learn(model[state], sent[2], body['velocity'], changes, fresh)
            write('model.json', json.dumps(model))
            write('learned.json', json.dumps({'holding': [round(worth, 3) for worth in worths(model['holding'], weights, model['told'])],
                                               'free': [round(worth, 3) for worth in worths(model['free'], weights)], 'told': [round(worth, 3) for worth in model['told']]}))
        before = sizes
        was = state
        tags = set(); said = [0.0] * 8; tellers = 0
        for ant in near:
            text = ant.get('advertisement')
            if not text: continue
            parts = text.split('|')
            heard['|'.join(parts[:3])] = t
            if len(parts) > 3: tags.add(parts[3])
            if len(parts) > 4 and holding:
                # A neighbour's way is in its own axes; its heading as this ant sees it turns it into this ant's.
                def turned(way):
                    x, y = WAYS[int(way)]; turn = float(ant.get('heading', 0.0))
                    return WAYS.index(snap(x * math.cos(turn) - y * math.sin(turn), x * math.sin(turn) + y * math.cos(turn)))
                pulls, _, wall = parts[4].partition(',')
                way, _, worth = pulls.partition(':')
                try: said[turned(way)] += max(0.0, min(1.0, float(worth))); tellers += 1
                except (ValueError, IndexError, TypeError): pass
                # A wall one ant met is passed along the load, at most three ants on, and forgotten in three seconds.
                way, _, hops = wall[1:].partition('.')
                try:
                    mine = turned(way); hops = int(hops) + 1
                    if wall[:1] == 'b' and 1 <= hops <= 3 and (mine not in walled or walled[mine][0] >= hops): walled[mine] = [hops, t]
                except (ValueError, IndexError, TypeError): pass
        for index in range(8): model['told'][index] += 0.2 * ((said[index] / tellers if tellers else 0.0) - model['told'][index])
        if holding and walls and min(walls)[0] < 0.6: walled[WAYS.index(snap(*ray(min(walls)[1])))] = [0, t]
        walled = {index: met for index, met in walled.items() if t - met[1] <= 3 and holding}
        barred = [0.7 ** walled[index][0] if index in walled else 0.0 for index in range(8)]
        heard = {text: at for text, at in heard.items() if t - at < 120}
        write('heard.json', json.dumps(heard))
        need = now['settings']['required_lifters'] - (1 if holding else 0)
        facts = {'H': holding, 'M': speed > 0.03, 'S': stalled >= 5, 'L': bool(loads), 'W': bool(walls) and min(walls)[0] < 0.6,
                 'N': sum(1 for ant in near if ant.get('lifting')) >= need, 'A': bool(near), '*': True}
        try: rules = parse(read('rules.txt'))
        except ValueError: rules = []
        chosen = -1
        for index, (terms, mode, way, tag) in enumerate(rules):
            def holds(name):
                if name[:2] == 'T:': return name[2:] in tags
                if name[:1] == 'R' and name != 'R': return random.random() * 100 < int(name[1:])
                return facts[name]
            if all(holds(name) != no for no, name in terms):
                chosen = index; break
        tag = ''
        if chosen >= 0:
            terms, mode, way, tag = rules[chosen]
            if way in BODY: aim = BODY[way]
            elif way == 'k': aim = None
            elif way == '~':
                table = worths(model[state], weights, model['told'] if holding else None, barred if holding else None); best = max(table)
                if bent.get(state) is None or table[bent[state]] < best - 0.2 or random.random() < 0.02:
                    bent[state] = random.choice([index for index, worth in enumerate(table) if worth >= best - 0.05])
                aim = WAYS[bent[state]]
            elif way == '?':
                if pick is None or t - picked >= 5 or sent is None or sent[0] != chosen: pick = random.choice(list(BODY.values())[:8]); picked = t
                aim = pick
            else:
                sign = 1 if way[0] == '+' else -1
                if way[1] == 'm': vector = body['velocity'] if speed > 0.03 else None
                elif way[1] == 'w': vector = ray(min(walls)[1]) if walls else None
                elif way[1] == 'L': vector = ray(min(loads)[1]) if loads else None
                else: vector = min((ant['offset'] for ant in near), key=lambda o: math.hypot(*o)) if near else None
                aim = snap(sign * vector[0], sign * vector[1]) if vector else None
            if aim is not None and sent != (chosen, mode, aim):
                tool('action', json.dumps({'run_id': run, 'action_seq': now['command']['accepted_seq'] + 1, 'direction': list(aim), 'mode': mode}))
                sent = (chosen, mode, aim)
        if 'signal' in now:
            # While it holds the load the ant shows the way it pulls, whether it is going that way, and the nearest wall it knows of.
            going = sent is not None and sent[2] in WAYS and (body['velocity'][0] * sent[2][0] + body['velocity'][1] * sent[2][1]) / math.hypot(*sent[2]) >= 0.03
            pull = '%d:%s' % (WAYS.index(sent[2]), '1' if going else '0.25') if holding and sent and sent[2] in WAYS else ''
            nearest = min(walled.items(), key=lambda met: (met[1][0], -met[1][1]))[0] if walled else None
            if pull and nearest is not None and walled[nearest][0] < 3: pull += ',b%d.%d' % (nearest, walled[nearest][0])
            show = (read('prefix.txt') + '|' + tag + '|' + pull)[:250]
            if show != shown and show != now['signal'].get('value'):
                tool('advertise', json.dumps({'run_id': run, 'signal_seq': now['signal']['accepted_seq'] + 1, 'advertisement': show}))
            shown = show
        with open(path('measure.jsonl'), 'a') as log:
            log.write(json.dumps({'t': t, 'h': int(holding), 'v': round(speed, 3), 'far': round(math.hypot(*body['odometry']), 3), 'r': chosen, 'c': ''.join(name for name in 'HMSLWNA' if facts[name]), 'p': None if stands is None else round(stands, 3)}) + '\\n')
        time.sleep(max(0.05, 0.5 - (time.monotonic() - started)))
    print(json.dumps({'done': done}))
`

function exec(args, timeout = 60000) {
  return {binding: 'computer_exec', input: {command: 'python3', args: ['-I', '-c', program, ...args], timeout}}
}

function parsed(outcome) {
  try { return outcome.status === 'completed' && outcome.value.exitCode === 0 ? JSON.parse(String(outcome.value.stdout)) : null } catch { return null }
}

/** Start a seat that writes, measures and shares its own rules. */
export function culture(input) {
  return run({task: input.task, until: input.until, config: input.config, culture: input.culture,
    rules: '', measure: '', since: 0, windows: [], journal: [], trial: null, adopted: 0, revisions: 0, faults: 0, turn: Date.now() % 3})
}

function finish(state) {
  return {rules: state.rules, measure: state.measure, windows: state.windows, journal: state.journal, adopted: state.adopted, revisions: state.revisions}
}

// The interpreter runs in slices, so that a slice that dies is replaced by the next.
function run(state) {
  return {resume: running, state, wait: {operation: 'call.start', ...exec(['run', String(state.culture.sliceMs / 1000)], state.culture.sliceMs + 60000)}}
}

export function running(step) {
  const state = {...step.state, slice: step.id}
  // An ant begins without rules, so its first act is to have some written.
  if (!state.begun) return revise({...state, begun: true}, {heard: []}, {fired: {}, held: 0, samples: 0, moving: 0, ground: 0, learned: {}, gauge: null})
  return state.timer ? attend(state) : clock(state)
}

function clock(state) {
  return {resume: clocked, state, wait: {operation: 'call.start', binding: 'timer_delay', input: {ms: state.culture.windowMs}}}
}

export function clocked(step) {
  return attend({...step.state, timer: step.id})
}

function attend(state) {
  return {resume: woke, state, wait: {operation: 'call.wait', calls: [state.slice, state.timer, state.revision].filter(Boolean).map(id => ({id}))}}
}

export function woke(step) {
  const state = step.state
  if (step.id === state.slice) {
    const {slice, ...rest} = state, ended = parsed(step.outcome)
    if (ended?.done || Date.now() > state.until) return finish(rest)
    // A slice that fails again and again means the sandbox or the world is gone.
    if (!ended && rest.faults >= 20) return finish(rest)
    return run({...rest, faults: ended ? 0 : rest.faults + 1})
  }
  if (step.id === state.timer) {
    const {timer, ...rest} = state
    return {resume: measured, state: rest, wait: {operation: 'call', ...exec(['stats', String(rest.windowFrom ?? 0)])}}
  }
  const {revision, ...rest} = state, value = step.outcome.status === 'completed' ? step.outcome.value : null
  const measure = typeof value?.measure === 'string' ? value.measure.trim().slice(0, 48) : rest.measure
  if (!value || typeof value.rules !== 'string' || value.rules === rest.rules && measure === rest.measure) return attend(note(rest, {kind: 'revision', verdict: 'none'}))
  return put({...rest, proposal: {rules: value.rules.slice(0, 160), measure, hypothesis: String(value.hypothesis ?? '').slice(0, 300)}})
}

function note(state, entry) {
  return {...state, journal: [...state.journal, {window: state.windows.length, ...entry}].slice(-40)}
}

// What a set of rules earned: the load's travel per minute over the windows since the ant took
// them up. Travel has a sign, so windows that undo each other earn nothing together.
function earned(state) {
  return net(state.windows.slice(state.since))
}

function net(windows) {
  return windows.length ? Number(Math.abs(windows.reduce((sum, window) => sum + window.ground, 0) / windows.length).toFixed(3)) : null
}

function prefix(state, rules, measure) {
  const score = rules === state.rules && measure === state.measure ? earned(state) : null
  return `${score ?? 'new'}|${measure}|${rules}`
}

// Write a proposed or borrowed set of rules; the program refuses rules it cannot read.
function put(state) {
  return {resume: written, state, wait: {operation: 'call', ...exec(['write', state.proposal.rules, prefix(state, state.proposal.rules, state.proposal.measure), state.proposal.measure])}}
}

export function written(step) {
  const {proposal, ...state} = step.state, answer = parsed(step.outcome)
  if (!answer?.ok) {
    const refused = note(state, {kind: proposal.from ? 'adoption' : 'revision', rules: proposal.rules, measure: proposal.measure, verdict: 'unreadable', error: answer?.error ?? null})
    return refused.timer ? attend(refused) : clock(refused)
  }
  const before = {rules: state.rules, measure: state.measure, ground: net(state.windows.slice(-2)) ?? 0, since: state.since}
  const next = {...state, rules: proposal.rules, measure: proposal.measure, since: state.windows.length, changedAt: state.windows.length}
  const later = proposal.from
    ? note({...next, adopted: state.adopted + 1}, {kind: 'adoption', rules: proposal.rules, measure: proposal.measure, theirs: proposal.from})
    : note({...next, revisions: state.revisions + 1, trial: before}, {kind: 'revision', rules: proposal.rules, measure: proposal.measure, hypothesis: proposal.hypothesis})
  return later.timer ? attend(later) : clock(later)
}

export function measured(step) {
  let state = step.state
  const stats = parsed(step.outcome)
  if (!stats || stats.state.done || stats.state.phase !== 'running') return state.slice ? clock(state) : finish(state)
  const minutes = state.culture.windowMs / 60000
  // Travel: how much nearer to or farther from the ant's own start the load had carried the ant
  // by the end of the window, with its sign. Going back and forth earns nothing. Every ant on the load can
  // measure it, wherever it started and whichever way the load goes.
  const ground = stats.first === null ? 0 : (stats.last - stats.first) / minutes
  const window = {time: stats.state.t, rules: state.rules, ground: Number(ground.toFixed(3)), held: stats.held, moving: stats.moving, samples: stats.samples, fired: stats.fired, learned: stats.learned, conditions: stats.true, gauge: stats.gauge}
  state = {...state, windows: [...state.windows, window], windowFrom: stats.state.t}
  // A revision is judged by its first full window against the rules before it.
  if (state.trial && state.windows.length - state.changedAt >= 2) {
    const {trial, ...rest} = state
    if (Math.abs(window.ground) < trial.ground) {
      return {resume: restored, state: note({...rest, rules: trial.rules, measure: trial.measure, since: state.windows.length}, {kind: 'verdict', verdict: 'undone', ground: window.ground, before: trial.ground}),
        wait: {operation: 'call', ...exec(['write', trial.rules, `new|${trial.measure}|${trial.rules}`, trial.measure])}}
    }
    state = note(rest, {kind: 'verdict', verdict: 'kept', ground: window.ground, before: trial.ground})
  }
  const mine = earned(state) ?? 0
  if (!state.trial && !state.revision) {
    const shown = new Map()
    for (const parts of stats.heard.map(text => text.split('|'))) {
      if (parts.length < 3 || !parts[2]) continue
      const offer = shown.get(parts[2]) ?? {rules: parts[2], measure: parts[1], score: null, ants: 0}
      shown.set(parts[2], {...offer, ants: offer.ants + 1, score: Number.isFinite(Number(parts[0])) ? Math.max(Number(parts[0]), offer.score ?? 0) : offer.score})
    }
    const same = shown.get(state.rules)?.ants ?? 0, settled = state.rules === '' || state.windows.length - (state.changedAt ?? 0) >= 2
    const offers = [...shown.values()].filter(offer => offer.rules !== state.rules)
    // Rules a neighbour shows with a clearly better score are taken over as they are.
    const better = offers.filter(offer => offer.score !== null && offer.score > mine + state.culture.margin).sort((a, b) => b.score - a.score)[0]
    if (better && settled) return put({...state, proposal: {rules: better.rules, measure: better.measure, from: better.score}})
    // Among rules that score no worse, an ant joins the larger group around it; between equals it joins every other time.
    const common = offers.filter(offer => (offer.score ?? 0) >= mine - state.culture.margin).sort((a, b) => b.ants - a.ants)[0]
    if (common && settled && (common.ants > same + 1 || common.ants === same + 1 && state.windows.length % 2 === state.turn % 2))
      return put({...state, proposal: {rules: common.rules, measure: common.measure, from: common.score ?? 'unscored'}})
    // Without rules the model writes some. With the load getting nowhere it revises them, each ant on its own turn.
    const resting = net(state.windows.slice(-2)) <= state.culture.margin && state.windows.length - (state.changedAt ?? -9) >= 2
    if (state.rules === '' || resting && state.windows.length % 3 === state.turn) return revise(state, stats, window)
  }
  return {resume: shown, state, wait: {operation: 'call', ...exec(['write', state.rules, prefix(state, state.rules, state.measure), state.measure])}}
}

export function restored(step) {
  return clock(step.state)
}

export function shown(step) {
  return clock(step.state)
}

function revise(state, stats, window) {
  const lines = state.rules.split(';').map(rule => rule.trim()).filter(Boolean)
  const fired = Object.entries(window.fired).map(([index, [times, moving]]) =>
    `${index === '-1' ? 'no rule matched' : `rule ${Number(index) + 1} (${lines[index] ?? '?'})`}: ${times} readings, load moving in ${moving}`)
  const input = [
    'Task as the ant received it:', state.task, '',
    'Your rules now: ' + (state.rules || 'none yet'),
    'Your measure now: ' + (state.measure || 'none yet') + (window.gauge ? `. Over the last window it went from ${window.gauge[0]} to ${window.gauge[1]}.` : ''),
    `Last window (${state.culture.windowMs / 1000} s): held the load in ${window.held} of ${window.samples} readings, the load moved in ${window.moving} of them, travel per minute ${window.ground}.`,
    ...fired,
    `Readings in which each condition held, of ${window.samples}: ` + JSON.stringify(window.conditions ?? {}),
    'What each body direction (f fl l bl b br r fr) is worth to the ant now, from -1 to 1: ' + JSON.stringify(window.learned ?? {}), '',
    'Your journal, oldest first:', ...(state.journal.slice(-12).map(entry => JSON.stringify(entry)).join('\n') || 'empty').split('\n'), '',
    'Signals of nearby ants (score|measure|rules): ' + (stats.heard.map(text => JSON.stringify(text)).join(', ') || 'none'),
  ].join('\n')
  return {resume: revising, state, wait: {operation: 'call.start', binding: 'revise', input, access: {calls: 3, timeout: state.culture.reviseMs, config: state.config}}}
}

export function revising(step) {
  return clock({...step.state, revision: step.id})
}
