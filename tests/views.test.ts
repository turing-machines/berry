import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Views, retireGenerations, seenRevisions, serviceHasView, serviceJoins, sessionJoins, unseenAttention, viewScope} from '../clients/app/src/views.ts'
import type {Service} from '../machine/services.ts'
import {executionStatus, resolveOffer, threadAttention, threadStatus} from '../clients/app/src/presentation.ts'
import type {ThreadStatus} from '../clients/app/src/ui/thread-status.ts'
import type {ExecutionStatus, Session} from '../server/protocol.ts'

const session = (fields: Partial<Session> = {}): Session => ({id: 'b', sessionId: 'b', target: 'agent', name: 'agent', description: '', executionId: 'b',
  conversation: true, available: true, startedAt: 0, updatedAt: 0, revision: 1, preview: '', acceptsInput: true, opening: 'conversation',
  status: 'idle', outcome: null, waitingInput: true, threads: [], ...fields})

test('every place names a thread by one status read from its projection', () => {
  const cases: readonly (readonly [Partial<Session>, ThreadStatus])[] = [
    [{preparing: true, available: false}, {label: 'Starting'}],
    [{status: 'unknown', available: false}, {label: 'Status unavailable', problem: true}],
    [{closed: true, status: 'terminated', outcome: {status: 'cancelled', content: null}}, {label: 'Closed'}],
    [{available: false}, {label: 'Needs attention', problem: true}],
    [{status: 'running', waitingInput: false}, {label: 'Working', working: true}],
    [{status: 'running', waitingInput: true}, {label: 'Working', working: true}],
    [{status: 'terminated', outcome: {status: 'cancelled', content: null}}, {label: 'Stopped'}],
    [{status: 'terminated', outcome: {status: 'failed', content: null}}, {label: 'Failed', problem: true}],
    [{status: 'terminated', outcome: {status: 'deadline', content: null}}, {label: 'Time limit reached', problem: true}],
    [{status: 'terminated', outcome: {status: 'unknown', content: null}}, {label: 'Result unconfirmed', problem: true}],
    [{status: 'terminated', outcome: {status: 'completed', content: null}}, {label: 'Finished'}],
    [{}, {label: 'Ready'}],
    [{conversation: false}, {label: 'Needs your input'}],
  ]
  for (const [fields, status] of cases) assert.deepEqual(threadStatus(session(fields)), status, JSON.stringify(fields))
  // A technical execution has no binding to lose: it works, waits or has its outcome.
  const execution: ExecutionStatus = {id: 'run', threadId: 'run', sessionId: 'run', status: 'idle', outcome: null, waitingInput: true, portCursor: 0, calls: []}
  assert.deepEqual(executionStatus(execution, false), {label: 'Needs your input'})
  assert.deepEqual(executionStatus({...execution, status: 'running', waitingInput: false}, true), {label: 'Working', working: true})
  assert.deepEqual(executionStatus({...execution, status: 'failed', outcome: {status: 'failed', content: null}}, true), {label: 'Failed', problem: true})
  assert.deepEqual(executionStatus({...execution, status: 'cancelled', closed: true, outcome: {status: 'cancelled', content: null}}, true), {label: 'Closed'})
})

test('a thread asks for the person by what it waits on or how it stopped; working, starting or unreadable threads ask nothing', () => {
  assert.deepEqual(threadAttention(session()), {label: 'Finished'}, 'A conversation that answered asks for a look at its answer')
  assert.deepEqual(threadAttention(session({conversation: false})), {label: 'Needs your input'})
  assert.deepEqual(threadAttention(session({status: 'running', waitingInput: true})), {label: 'Needs your input'}, 'A question waits on the person beside work still under way')
  assert.equal(threadAttention(session({status: 'running', waitingInput: false})), undefined)
  assert.equal(threadAttention(session({status: 'unknown'})), undefined)
  assert.equal(threadAttention(session({preparing: true})), undefined)
  assert.deepEqual(threadAttention(session({status: 'terminated', outcome: {status: 'failed', content: null}})), {label: 'Failed', problem: true})
  assert.deepEqual(threadAttention(session({outcome: {status: 'cancelled', content: null}})), {label: 'Stopped'})
  assert.deepEqual(threadAttention(session({closed: true, status: 'terminated', outcome: {status: 'cancelled', content: null}})), {label: 'Closed'})
  assert.deepEqual(threadAttention(session({available: false})), {label: 'Needs attention', problem: true})
})

test('an open agent asks for the person once it stops unseen, until they look at it, and its seen revision survives reload', async () => {
  const saved = new Map<string, string>(), storage = {read: async (key: string) => saved.get(key) ?? null,
    write: async (key: string, value: string) => {saved.set(key, value)}}
  const views = new Views(storage, 'machine/1/main/views')
  await views.open('b')
  const elsewhere = new Set<string>(), looking = new Set(['b'])
  const step = async (item: Session, watched: ReadonlySet<string>) => {
    const seen = seenRevisions([item], views.snapshot().seen, watched)
    if (Object.keys(seen).length) await views.see(seen)
    return unseenAttention(item, views.snapshot().seen, watched)
  }
  assert.equal(await step(session({revision: 4}), elsewhere), undefined, 'The first observation is the baseline, not news')
  assert.deepEqual(views.snapshot().seen, {b: 4})
  assert.equal(await step(session({revision: 6, status: 'running', waitingInput: false}), elsewhere), undefined, 'Work in progress asks nothing')
  assert.deepEqual(await step(session({revision: 9}), elsewhere), {label: 'Finished'})
  assert.deepEqual(await step(session({revision: 9}), elsewhere), {label: 'Finished'}, 'Nothing but looking clears it')
  assert.equal(await step(session({revision: 9}), looking), undefined, 'The agent in view never asks')
  assert.deepEqual(views.snapshot().seen, {b: 9})
  assert.equal(await step(session({revision: 9}), elsewhere), undefined, 'Looking at it cleared it')
  assert.equal(await step(session({revision: 11, status: 'running', waitingInput: false}), looking), undefined)
  assert.deepEqual(views.snapshot().seen, {b: 9}, 'Running work in view records nothing')
  assert.deepEqual(await step(session({revision: 12, conversation: false}), elsewhere), {label: 'Needs your input'})
  const restored = new Views(storage, 'machine/1/main/views'); await restored.load()
  assert.deepEqual(restored.snapshot().seen, {b: 9})
  assert.deepEqual(unseenAttention(session({revision: 12, conversation: false}), restored.snapshot().seen, elsewhere), {label: 'Needs your input'})
  await restored.close('b')
  assert.deepEqual(restored.snapshot().seen, {}, 'A closed view forgets what was seen in it')
  const invalid = new Views({read: async () => JSON.stringify({opened: [], closed: [], seen: {b: -1}}), write: async () => {}}, 'views')
  await invalid.load()
  assert.match(invalid.snapshot().error!, /seen/)
})

test('session interface choices and a closed dock survive navigation and reload without rebinding', async () => {
  const saved = new Map<string, string>()
  const storage = {read: async (key: string) => saved.get(key) ?? null, write: async (key: string, value: string) => {saved.set(key, value)}}
  const views = new Views(storage, 'machine/1/window/views')
  const reference = {root: 'original', name: 'second', format: 'html', sessionId: 'a', scope: 'session' as const}
  await Promise.all([views.open('a'), views.interface('a', {open: true, choice: {kind: 'offer', reference}}),
    views.interface('b', {open: true, choice: {kind: 'service', id: 'service-b'}})])
  await views.interface('a', {open: false, choice: {kind: 'offer', reference}})
  await views.close('a'); await views.open('a')
  const restored = new Views(storage, 'machine/1/window/views'); await restored.load()
  assert.deepEqual(restored.snapshot().interfaces, {a: {open: false, choice: {kind: 'offer', reference}}, b: {open: true, choice: {kind: 'service', id: 'service-b'}}})
  assert.equal(resolveOffer([{...reference, root: 'replacement', available: true, title: 'Same name', fallback: ''}], reference), undefined)
  const reset = new Views(storage, 'machine/2/window/views'); await reset.load()
  assert.equal(reset.snapshot().interfaces, undefined, 'Reset generation never adopts old session preferences')
})

test('service views follow owner observations despite retained open preferences', async () => {
  const views = new Views({read: async () => JSON.stringify({opened: ['site'], closed: []}), write: async () => {}}, 'views')
  await views.load()
  const visible = (status: Service['status']) => views.snapshot().opened.filter(id => serviceHasView({status}) && id === 'site')
  for (const status of ['starting', 'running', 'unknown'] as const) assert.deepEqual(visible(status), ['site'])
  for (const status of ['stopped', 'completed', 'failed'] as const) assert.deepEqual(visible(status), [])
  assert.deepEqual(views.snapshot().opened, ['site'], 'Projection does not invent another service lifecycle or mutate user preferences')
})

test('agent dock placement is retained in the existing view owner and scoped to machine generation', async () => {
  const saved = new Map<string, string>(), storage = {read: async (key: string) => saved.get(key) ?? null,
    write: async (key: string, value: string) => {saved.set(key, value)}}
  const views = new Views(storage, 'machine/1/main/views')
  await views.interface('source', {open: false, companion: 'original-recipient'})
  const restored = new Views(storage, 'machine/1/main/views'); await restored.load()
  assert.deepEqual(restored.snapshot().interfaces?.source, {open: false, companion: 'original-recipient'})
  const other = new Views(storage, 'machine/2/main/views'); await other.load()
  assert.equal(other.snapshot().interfaces, undefined)
  await restored.interface('source', {open: false})
  const closed = new Views(storage, 'machine/1/main/views'); await closed.load()
  assert.deepEqual(closed.snapshot().interfaces?.source, {open: false})
})

test('view preferences serialize closes/reopens and survive reload independently of machine work', async () => {
  const saved = new Map<string, string>(), pending = Promise.withResolvers<void>()
  let writes = 0
  const storage = {read: async (key: string) => saved.get(key) ?? null, write: async (key: string, value: string) => {
    if (++writes === 1) await pending.promise
    saved.set(key, value)
  }}
  const views = new Views(storage, 'machine/generation/views')
  await views.load()
  const close = views.close('thread'), reopen = views.open('thread'), second = views.close('service')
  pending.resolve()
  await Promise.all([close, reopen, second])
  assert.deepEqual(views.snapshot().closed, ['service'])
  const restored = new Views(storage, 'machine/generation/views')
  await restored.load()
  assert.deepEqual(restored.snapshot().closed, ['service'])
  assert.deepEqual(restored.snapshot().opened, ['thread'])
  const other = new Views(storage, 'other-machine/generation/views')
  await other.load()
  assert.deepEqual(other.snapshot().closed, [])
  assert.equal(writes, 3, 'loading view preferences writes no machine or client state')
})

test('a failed view write retains the acknowledged preference and reports failure', async () => {
  let fails = true
  const views = new Views({read: async () => JSON.stringify({closed: ['service'], opened: []}), write: async () => {
    if (fails) throw new Error('Storage unavailable')
  }}, 'views')
  await views.load()
  await views.open('service')
  assert.deepEqual(views.snapshot().closed, ['service'])
  assert.equal(views.snapshot().error, 'Storage unavailable')
  fails = false
  await views.open('service')
  assert.deepEqual(views.snapshot().closed, [])
  assert.equal(views.snapshot().error, undefined)
})

test('live discovery keeps closed preferences and retains opened views after activity finishes', async () => {
  let saved = JSON.stringify({closed: ['closed-thread'], opened: []}), writes = 0
  const storage = {read: async () => saved, write: async (_key: string, value: string) => {saved = value; writes++}}
  const views = new Views(storage, 'views')
  await views.load()
  assert.deepEqual(views.snapshot().opened, [])
  await views.observe(['closed-thread', 'running-thread'])
  assert.deepEqual(views.snapshot().closed, ['closed-thread'])
  assert.deepEqual(views.snapshot().opened, ['running-thread'])
  await views.observe([])
  assert.equal(writes, 1, 'Completion is not a presentation mutation')
  const reopened = new Views(storage, 'views')
  await reopened.load()
  assert.deepEqual(reopened.snapshot().opened, ['running-thread'])
  await reopened.close('running-thread')
  await reopened.observe(['running-thread'])
  assert.deepEqual(reopened.snapshot().opened, [])
  await reopened.open('earlier-result')
  assert.deepEqual(reopened.snapshot().opened, ['earlier-result'])
  assert.equal(writes, 3)
})

test('a workspace pane and an activity panel come back as the person left them, in their machine generation only', async () => {
  const saved = new Map<string, string>()
  const storage = {read: async (key: string) => saved.get(key) ?? null, write: async (key: string, value: string) => {saved.set(key, value)}}
  const views = new Views(storage, viewScope('machine', 1, 'main'))
  await views.workspace('workspace-1', {files: false, expanded: ['src'], tabs: ['src/index.html', 'README.md'], selected: 'file:README.md'})
  await views.interface('thread', {open: false, activity: true})
  const restored = new Views(storage, viewScope('machine', 1, 'main')); await restored.load()
  assert.deepEqual(restored.snapshot().workspaces?.['workspace-1'], {files: false, expanded: ['src'], tabs: ['src/index.html', 'README.md'], selected: 'file:README.md'})
  assert.deepEqual(restored.snapshot().interfaces?.thread, {open: false, activity: true})
  const reset = new Views(storage, viewScope('machine', 2, 'main')); await reset.load()
  assert.equal(reset.snapshot().workspaces, undefined, 'A reset machine starts from the default layout')
  assert.throws(() => views.workspace('workspace-1', {files: true, expanded: [], tabs: Array.from({length: 65}, (_, n) => `file-${n}`)}), /Invalid saved workspace layout/)
})

test('a connected generation leaves only its own scope under its machine, beside device choices and other machines', async () => {
  const saved = new Map([['machine/1/main/views', '{}'], ['machine/1/bundle-proposal', 'null'], ['machine/threads/old', '{}'], ['machine/selected-agent', 'a'],
    ['machine/2/main/views', '{}'], ['machine/2/window/threads/t', '{}'], ['other/1/main/views', '{}'], ['appearance', 'dark'], ['dock-width', '320']])
  await retireGenerations({read: async key => saved.get(key) ?? null, write: async (key, value) => {saved.set(key, value)},
    keys: async () => [...saved.keys()], remove: async key => {saved.delete(key)}}, 'machine', 2)
  assert.deepEqual([...saved.keys()].sort(), ['appearance', 'dock-width', 'machine/2/main/views', 'machine/2/window/threads/t', 'other/1/main/views'])
})

test('view observations are immutable and stable until an acknowledged change', async () => {
  const views = new Views({read: async () => null, write: async () => {}}, 'views')
  await views.load()
  const initial = views.snapshot()
  assert.equal(views.snapshot(), initial)
  assert.throws(() => (initial.opened as string[]).push('unrequested'), TypeError)
  let notifications = 0
  const unsubscribe = views.subscribe(() => {notifications++})
  await views.open('requested')
  assert.deepEqual(initial.opened, [])
  assert.deepEqual(views.snapshot().opened, ['requested'])
  assert.equal(notifications, 1)
  unsubscribe()
  await views.close('requested')
  assert.equal(notifications, 1)
})

test('queued interface selection captures the original nested reference before persistence', async () => {
  let saved = ''
  const views = new Views({read: async () => null, write: async (_key: string, value: string) => {saved = value}}, 'views')
  await views.load()
  const reference = {root: 'original', name: 'original-name', format: 'html'}
  const pending = views.interface('thread', {open: true, choice: {kind: 'offer', reference}})
  reference.root = 'replacement'
  await pending
  const held = views.snapshot().interfaces!.thread!.choice!
  assert.equal(held.kind, 'offer')
  if (held.kind !== 'offer') throw new Error('Expected retained offer')
  assert.equal(held.reference.root, 'original')
  assert.equal(JSON.parse(saved).interfaces.thread.choice.reference.root, 'original')
  assert.throws(() => {(held.reference as {root: string}).root = 'mutated-observation'}, TypeError)
})

test('queued view discovery captures the requested thread IDs', async () => {
  const views = new Views({read: async () => null, write: async () => {}}, 'views')
  await views.load()
  const ids = ['original']
  const pending = views.observe(ids)
  ids.push('unrequested')
  await pending
  assert.deepEqual(views.snapshot().opened, ['original'])
})

// A failed build left its half-made site in the taskbar beside "Nothing was
// installed": a site answering for an agent is that agent's work until it is installed.
test('work another session delegated joins the taskbar only when the person opens it', () => {
  assert.equal(sessionJoins({opening: 'delegation'}), false)
  for (const opening of ['startup', 'conversation', 'session', 'schedule'] as const) assert.equal(sessionJoins({opening}), true)
})

test('a site joins the taskbar by itself only once it is meant to stay and its agent is installed', () => {
  const site = (configuration: object, temporary = false) => ({id: 'service:a', name: 'calorie-tracker', driver: 'process', desired: 'running' as const,
    status: 'running' as const, ...temporary ? {temporary: true as const} : {}, configuration: configuration as never})
  const candidate = site({recipient: {entry: 'estimate', root: {$ref: 'sha256:candidate'}}})
  assert.equal(serviceJoins(candidate, new Set()), false)
  assert.equal(serviceJoins(candidate, new Set(['sha256:candidate'])), true)
  assert.equal(serviceJoins(site({recipient: {entry: 'estimate', root: 'sha256:candidate'}}, true), new Set(['sha256:candidate'])), false)
  assert.equal(serviceJoins(site({name: 'Local website'}), new Set()), true)
  assert.equal(serviceJoins({...site({}), status: 'stopped'}, new Set()), false)
})
