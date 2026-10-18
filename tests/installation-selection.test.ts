import {test} from 'node:test'
import assert from 'node:assert/strict'
import {compose} from '../composition/compose.ts'
import {Agents} from '../machine/agents.ts'
import {Machine} from '../machine/machine.ts'
import {History} from '../machine/history/history.ts'
import {State} from '../machine/history/state.ts'
import {Memory, reference} from '../machine/memory/memory.ts'
import {exportBundle} from '../machine/memory/bundle.ts'
import {packageBundle} from '../machine/package.ts'
import {Control} from '../machine/control/control.ts'
import {Bindings, UnavailableBinding} from '../machine/control/bindings.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import type {BoundComposition, CompositionLoader} from '../machine/installations.ts'
import type {Binding} from '../machine/control/step.ts'
import {parseSource} from '../native/parse.ts'
import {FaultStore, TestClock} from './helpers.ts'

const clock = new TestClock()
const limits = {calls: 16, steps: 64, concurrency: 2, timeout: 60000}
const bytes = (revision: string) => {
  const memory = new Memory(), root = memory.put({revision})
  return packageBundle(exportBundle(memory, root), {name: 'test/diary', version: '1'}, revision === 'library' ? undefined
    : {entry: {title: 'Calorie Diary', description: revision, entry: 'entry'}})
}
// A small independent root interpreter; no native format, code worker or model.
// A changed description or export grant stands for a later program of that root.
const composition = (read: (ref: string) => unknown, root: string, change: {description?: string; permissions?: string[]} = {}): BoundComposition => {
  const {revision} = read(root) as {revision: string}
  const id = root + '/entry'
  return {bindings: [{id, version: root, definition: {name: 'entry', title: 'Calorie Diary', description: change.description ?? revision},
    port: {input: true, output: true, limits: {messages: 64, bytes: 8192, pending: 8}},
    step: ({state, messages}) => ({state, consume: [], calls: [], wait: true,
      consumeMessages: messages.map(message => message.id),
      updates: messages.map(message => ({kind: 'message', content: `${revision}: ${message.content}`}))}),
    resume: ({state}) => state, sourceUpdates: true,
  }], exports: [{name: 'entry', target: id, permissions: change.permissions ?? [], conversation: true}]}
}
const variant = (change: Parameters<typeof composition>[2]): CompositionLoader => {
  const loader: CompositionLoader = (read, root) => composition(read, root, change)
  loader.describe = () => ({entry: 'entry'})
  return loader
}
const load = variant({})

test('historical preparation selections reopen as separate content and preparation identities without rewriting history', async t => {
  const machine = await compose(new MemoryStore(), [], 1, {load, clock})
  t.after(() => machine.close())
  const prepared = await machine.prepare(bytes('historical'), [])
  const content = machine.installations[0]!.installation.package!.$ref
  const saved = await machine.state!.set('selected.installations', 'historical', 0, reference(prepared))
  const snapshot = await machine.export()
  const restored = await compose(new MemoryStore(), [], 1, {load, clock, bundle: snapshot})
  t.after(() => restored.close())
  assert.deepEqual(restored.selections, [{id: 'historical', root: content, preparation: prepared, version: saved.version}])
  assert.deepEqual(await restored.export(), snapshot)
  assert.equal(new Agents(restored, {limits}, clock).list()[0]!.available, true)
})

test('launcher entry is distinct from callable exports, survives unavailable bindings and never rewrites retained content', async t => {
  const interpreter: CompositionLoader = async (read, root, permissions, resources) => {
    const bound = await load(read, root, permissions, resources)
    const helper = {...bound.bindings[0]!, id: root + '/helper', definition: {name: 'helper', description: 'Callable handler'}}
    return {bindings: [...bound.bindings, helper], exports: [...bound.exports,
      {name: 'helper', target: helper.id, permissions: [], conversation: true}]}
  }
  interpreter.describe = (read, root) => (read(root) as {revision:string}).revision === 'library' ? {} : {entry: 'entry'}
  const machine = await compose(new MemoryStore(), [], 2, {load: interpreter, clock})
  t.after(() => machine.close())
  const root = await machine.prepare(bytes('application'), [])
  const library = await machine.prepare(bytes('library'), [])
  const exact = await machine.export(root)
  await machine.selectInstallation('application', 0, root)
  await machine.selectInstallation('library', 0, library)
  const agents = new Agents(machine, {limits}, clock)
  assert.deepEqual(agents.list().map(entry => entry.name), ['entry'], 'Even conversational exports are not implicit launcher entries')
  const helper = await machine.invoke(root, 'helper', undefined, {...limits, deadline: clock.now() + 60000}, 'helper-test')
  assert.equal(machine.inspect(helper).target.definition.name, 'helper', 'Export invocation remains available')
  const unavailable: CompositionLoader = () => {throw new UnavailableBinding('Component removed')}
  unavailable.describe = interpreter.describe
  const restored = await compose(new MemoryStore(), [], 2, {bundle: await machine.export(), load: unavailable, clock})
  t.after(() => restored.close())
  const listed = new Agents(restored, {limits}, clock).list()
  assert.deepEqual(listed.map(entry => [entry.name, entry.available, entry.reason]), [['entry', false, 'Component removed']])
  assert.deepEqual(await restored.export(root), exact, 'Presentation metadata does not change accepted identities or bytes')
})

test('a bare machine admits arbitrary bundle data; installation-shaped bytes carry no authority after transfer', async t => {
  const source = await compose(new MemoryStore(), [], 1, {load, clock})
  const root = await source.prepare(bytes('first'), [])
  const artifact = await source.export(root)
  const history = await History.open(new MemoryStore(), () => 'plain-content')
  const machine = new Machine(await Control.open(history, new Bindings([]), clock, 1))
  t.after(async () => {await source.close(); await machine.close()})
  assert.equal(await machine.admit(artifact), root)
  assert.deepEqual(machine.installations, [])
  const state = new State(history), first = await state.set('documents', 'current', 0, reference(root))
  assert.equal((first.value as {$ref: string}).$ref, root)
  const restored = await compose(new MemoryStore(), [], 1, {bundle: await machine.export(), load, clock})
  t.after(() => restored.close())
  assert.deepEqual(restored.installations, [])
  assert.deepEqual(await restored.export(root), artifact)
  const retained = await restored.selectInstallation('forged', 0, root)
  assert.equal(retained.root, root)
  assert.equal(retained.preparation, undefined, 'Selecting transferred preparation-shaped data grants no execution authority')
  await assert.rejects(restored.invoke(root, 'entry', undefined, {...limits, deadline: clock.now() + 1000}), /Unknown installed/)
})

test('selection replacement, copies, removal and rollback preserve exact sessions and survive reopening', async t => {
  let machine = await compose(new MemoryStore(), [], 2, {load, clock})
  t.after(() => machine.close())
  const first = await machine.prepare(bytes('first'), [])
  const second = await machine.prepare(bytes('second'), [])
  const configuration = {entry: {target: 'absent-startup', permissions: []}, limits}
  let agents = new Agents(machine, configuration, clock)
  assert.deepEqual(agents.list(), [], 'Test candidates do not enter the launcher')
  const selected = await machine.selectInstallation('diary', 0, first)
  const entry = agents.list()[0]!
  assert.equal(entry.name, 'entry')
  assert.equal(entry.title, 'Calorie Diary')
  const old = await agents.open(entry.id)
  const updated = await machine.selectInstallation('diary', selected.version, second)
  assert.equal(agents.list().length, 1)
  assert.equal(agents.list()[0]!.id, entry.id, 'Logical launcher identity survives revision changes')
  assert.equal(await agents.open(entry.id), old, 'Opening existing work does not migrate it')
  const newer = await agents.start(entry.id, undefined, 'new-session')
  assert.notEqual(machine.inspect(old).target.id, machine.inspect(newer).target.id)
  assert.equal(agents.session(old).description, 'first')
  assert.equal(agents.session(newer).description, 'second')
  const independent = await machine.selectInstallation('another-diary', 0, second)
  assert.equal(agents.list().length, 2, 'Equal titles and content do not merge explicit independent selections')
  await machine.selectInstallation('another-diary', independent.version, null)
  const removed = await machine.selectInstallation('diary', updated.version, null)
  assert.deepEqual(agents.list(), [])
  assert.equal((await agents.sessions()).items.length, 2)
  assert.equal(await agents.start(entry.id, undefined, 'new-session'), newer, 'Lost receipt remains idempotent after removal')
  await machine.cancel(old)
  const budget = () => ({calls: limits.calls, steps: limits.steps, concurrency: limits.concurrency, deadline: clock.now() + limits.timeout})
  await assert.rejects(agents.send(old, {id: 'after-removal', content: 'Continue'}, budget()), /Selected agent preparation is unavailable/)
  const rollback = await machine.selectInstallation('diary', removed.version, first)
  const {executionId: resumed} = await agents.send(old, {id: 'after-rollback', content: 'Continue'}, budget())
  assert.equal(machine.inspect(resumed).target.id, machine.inspect(old).target.id)
  await assert.rejects(machine.selectInstallation('diary', selected.version, second), /version conflict/, 'ABA cannot conceal an intervening update')
  const snapshot = await machine.export()
  await machine.close()
  machine = await compose(new MemoryStore(), [], 2, {bundle: snapshot, load, clock})
  agents = new Agents(machine, configuration, clock)
  assert.deepEqual(machine.selections.find(item => item.id === 'diary'), rollback)
  assert.equal(agents.list()[0]!.target, entry.target)
  assert.equal((await agents.sessions()).items.length, 2)
  assert.equal(agents.session(old).executionId, resumed)
  assert.deepEqual(await machine.export(), snapshot)
})

test('competing and failed selection commits never silently replace a chosen revision', async t => {
  for (const after of [false, true]) {
    const store = new FaultStore(), machine = await compose(store, [], 1, {load, clock})
    t.after(() => machine.close())
    const first = await machine.prepare(bytes('first'), []), second = await machine.prepare(bytes('second'), [])
    const selected = await machine.selectInstallation('diary', 0, first)
    const outcomes = await Promise.allSettled([
      machine.selectInstallation('diary', selected.version, second),
      machine.selectInstallation('diary', selected.version, null),
    ])
    assert.equal(outcomes.filter(item => item.status === 'fulfilled').length, 1)
    const current = machine.selections.find(item => item.id === 'diary')!
    store.failAt = machine.revision; store.after = after
    await assert.rejects(machine.selectInstallation('diary', current.version, first), /Injected/)
    assert.deepEqual(machine.selections.find(item => item.id === 'diary'), current)
    await machine.close()
    const restored = await compose(new MemoryStore(await Array.fromAsync(store.read())), [], 1, {load, clock})
    t.after(() => restored.close())
    assert.equal(restored.selections.find(item => item.id === 'diary')!.root, after ? machine.installations.find(item => item.root === first)!.installation.package!.$ref : current.root)
  }
})

test('a display title is shared callable metadata, independent of the entry name and implementation', () => {
  for (const body of ['language: javascript\n---\nexport default function() {}',
    'model: {select: {operation: generation}}\n---\nAnswer the user.', '---\nReusable instructions.']) {
    const parsed = parseSource(`---\nname: entry\ntitle: Calorie Diary\ndescription: Track meals.\n${body}`)
    assert.equal(parsed.definition.name, 'entry')
    assert.equal(parsed.definition.title, 'Calorie Diary')
  }
  assert.throws(() => parseSource('---\nname: entry\ntitle: 42\ndescription: Meals\n---\nInstructions'), /title/)
})

// Incident 2026-10-17: Builder conversations whose recorded grant no longer
// matched their preparation lost their conversation flag, and the client showed
// only their site. They could not continue either: a conversation belongs to
// its agent and now follows the agent's current program and grant.
test('a conversation whose exact program is no longer supplied follows its agent', async t => {
  const machine = await compose(new MemoryStore(), [], 1, {load, clock})
  t.after(() => machine.close())
  await machine.selectInstallation('diary', 0, await machine.prepare(bytes('first'), []))
  const agents = new Agents(machine, {limits}, clock), id = await agents.open(agents.list()[0]!.id)
  assert.equal(agents.session(id).conversation, true)
  await machine.cancel(id)
  const restored = await compose(new MemoryStore(), [], 1, {load: variant({description: 'changed'}), clock, bundle: await machine.export()})
  t.after(() => restored.close())
  const reopened = new Agents(restored, {limits}, clock)
  assert.deepEqual([reopened.session(id).conversation, reopened.session(id).available], [true, false], 'Its agent has no available program yet')
  const before = restored.selections[0]!.preparation
  await reopened.renewSelections()
  assert.notEqual(restored.selections[0]!.preparation, before, 'The agent is prepared again from its own package and grants')
  await reopened.renewSelections()
  const session = reopened.session(id)
  assert.deepEqual({conversation: session.conversation, title: session.title, available: session.available, acceptsInput: session.acceptsInput},
    {conversation: true, title: 'Calorie Diary', available: true, acceptsInput: true})
  assert.equal(await reopened.follow(id), true)
  assert.equal(restored.inspect(restored.queries.latest(id)).target.definition.description, 'changed')
  assert.equal(await reopened.follow(id), false, 'A conversation on its agent stays where it is')
})

// Incident 2026-10-17: an app update left its bundled agents on the package of
// the machine's first opening, and a separate follower then raced renewal, so
// one opening made three preparations and moved Home three times. One owner
// now decides what a selection runs, and moves only to an available program.
// Incident 2026-10-18: renewal swallowed every failure, so an agent that could
// not follow the app looked as if the app did not ship it.
test('an agent the app ships follows the app\'s package while on the one it last applied; the person\'s package, a removal and a failure stay with reasons', async t => {
  const shipping: CompositionLoader = (read, root) => {
    if ((read(root) as {revision: string}).revision === 'broken') throw new Error('This program needs a resource the machine lacks')
    return composition(read, root)
  }
  shipping.describe = () => ({entry: 'entry'})
  shipping.inspect = async (read, root) => ({problems: [], exports: ['entry'],
    permissions: (read(root) as {revision: string}).revision === 'asking' ? [{id: 'mail', title: 'Mail', description: 'Send mail', available: true}] : []})
  const machine = await compose(new MemoryStore(), [], 1, {load: shipping, clock})
  t.after(() => machine.close())
  for (const id of ['diary', 'removed', 'waiting', 'mine', 'studio']) await machine.selectInstallation(id, 0, await machine.prepare(bytes('first'), []))
  await machine.selectInstallation('removed', machine.selections.find(item => item.id === 'removed')!.version, null)
  // The person replaced the package the app last applied to "mine".
  const first = machine.selections.find(item => item.id === 'mine')!.root!
  await machine.state!.set('machine.configuration', 'installations.declared', 0, {installations: {mine: first}})
  await machine.selectInstallation('mine', machine.selections.find(item => item.id === 'mine')!.version, await machine.prepare(bytes('own'), []))
  const shipped = new Map([['diary', bytes('second')], ['removed', bytes('second')], ['waiting', bytes('broken')], ['mine', bytes('second')]])
  const before = new Map(machine.selections.map(item => [item.id, item]))
  const agents = new Agents(machine, {limits}, clock, async id => id === 'studio' ? {type: 'user', bytes: bytes('asking'), grants: ['mail']}
    : shipped.has(id) ? {type: 'system', bytes: shipped.get(id)!, grants: []} : undefined)

  const failed = await agents.renewSelections()
  const diary = machine.selections.find(item => item.id === 'diary')!
  assert.equal(machine.installations.find(item => item.root === diary.preparation)!.agents.entry!.description, 'second',
    'The agent now runs the app\'s package')
  assert.deepEqual(machine.selections.find(item => item.id === 'removed'), before.get('removed'), 'A removal is the person\'s choice')
  assert.deepEqual(machine.selections.find(item => item.id === 'mine'), before.get('mine'), 'The person\'s own package stays theirs')
  assert.deepEqual(machine.selections.find(item => item.id === 'waiting'), before.get('waiting'), 'An agent never moves to a program it cannot run')
  assert.deepEqual(machine.selections.find(item => item.id === 'studio'), before.get('studio'), 'A user agent never gains a grant the person did not give')
  assert.deepEqual(failed.map(item => item.id).sort(), ['studio', 'waiting'])
  const listed = new Map(agents.list().map(entry => [entry.selection?.id, entry]))
  assert.match(listed.get('waiting')!.reason ?? '', /^Updating it to the app's package failed: This program needs a resource the machine lacks/)
  assert.match(listed.get('studio')!.reason ?? '', /asks for permissions you have not granted: mail$/)
  assert.equal(listed.get('studio')!.available, true, 'It keeps running its earlier package')
  assert.deepEqual((await machine.state!.get('machine.configuration', 'installations.declared')).value,
    {installations: {mine: first, diary: diary.root}}, 'What the app applied is recorded with the move')
  const revision = machine.revision
  assert.equal((await agents.renewSelections()).length, 2, 'A failed attempt keeps its reason without being repeated')
  assert.equal(machine.revision, revision, 'Once on the app\'s package, renewal changes nothing')
})

test('a conversation whose recorded grant outgrew its agent continues with only the agent\'s grant', async t => {
  const tool: Binding = {id: 'extra', version: '1', tool: {definition: {name: 'extra', description: 'Granted once'}, execute: async () => ({isError: false, content: null})}}
  const machine = await compose(new MemoryStore(), [tool], 1, {load: variant({permissions: ['extra']}), clock})
  t.after(() => machine.close())
  await machine.selectInstallation('diary', 0, await machine.prepare(bytes('first'), ['extra']))
  const agents = new Agents(machine, {limits}, clock), id = await agents.open(agents.list()[0]!.id)
  assert.deepEqual(machine.inspect(id).permissions, ['extra'])
  await machine.cancel(id)
  const restored = await compose(new MemoryStore(), [tool], 1, {load: variant({permissions: []}), clock, bundle: await machine.export()})
  t.after(() => restored.close())
  const reopened = new Agents(restored, {limits}, clock)
  await restored.selectInstallation('diary', restored.selections[0]!.version, await restored.prepare(bytes('first'), []))
  assert.deepEqual([reopened.session(id).conversation, reopened.session(id).available], [true, true])
  assert.equal(await reopened.follow(id), true)
  assert.deepEqual(restored.inspect(restored.queries.latest(id)).permissions, [], 'The outgrown grant is never lent')
  assert.deepEqual([reopened.session(id).available, reopened.session(id).acceptsInput], [true, true])
})
