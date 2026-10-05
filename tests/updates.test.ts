import {test} from 'node:test'
import assert from 'node:assert/strict'
import {compose} from '../composition/compose.ts'
import {Agents} from '../machine/agents.ts'
import {History} from '../machine/history/history.ts'
import {State} from '../machine/history/state.ts'
import {Bindings} from '../machine/control/bindings.ts'
import {Installations, type CompositionLoader} from '../machine/installations.ts'
import {ComponentManager, type ComponentPackage} from '../machine/components.ts'
import {Memory} from '../machine/memory/memory.ts'
import {exportBundle} from '../machine/memory/bundle.ts'
import {packageBundle} from '../machine/package.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {TestClock, FaultStore} from './helpers.ts'
import {Host} from '../composition/host.ts'
import {Api} from '../clients/shared/api.ts'

const clock = new TestClock(), limits = {calls: 4, steps: 8, concurrency: 1, timeout: 30000}
const load: CompositionLoader = (read, root) => {
  const version = read(root) as string
  return {bindings: [{id: root, version, definition: {name: 'main', description: 'Controlled versioned behavior'},
    step: () => ({state: {version}, consume: [], calls: [], result: {status: 'completed', content: version}})}],
    exports: [{name: 'main', target: root, permissions: []}]}
}
function bundle(version: string, agents = ['assistant', 'journal']) {
  const memory = new Memory(), root = memory.put(version)
  return packageBundle(exportBundle(memory, root), {name: 'test/personal', version},
    Object.fromEntries(agents.map(id => [id, {entry: 'main', title: id, description: 'Controlled public agent'}])))
}
const packages: readonly ComponentPackage[] = ['1', '2'].map(revision =>
  ({id: 'test/provider', revision, capabilities: [], dependencies: []}))

test('reviewed bundle updates retain two agents, original outcomes, application data and removal history', async t => {
  let machine = await compose(new MemoryStore(), [], 1, {load, clock})
  t.after(() => machine.close())
  const first = await machine.prepare(bundle('1'), []), second = await machine.prepare(bundle('2', ['assistant']), [])
  const installed = await machine.selectInstallation('personal', 0, first)
  const agents = new Agents(machine, {limits}, clock)
  const initial = await Promise.all(agents.list().map(agent => agents.start(agent.id, undefined, agent.name)))
  for (const id of initial) await machine.run(id)
  const executions = initial.map(id => machine.inspect(id))
  const data = await machine.state!.set('user', 'notes', 0, {text: 'My enduring notes'})
  const change = {id: 'personal', version: installed.version, root: second}
  const before = await machine.export(), review = await machine.reviewInstallation(change)
  assert.deepEqual(await machine.export(), before, 'Review is read-only')
  assert.deepEqual(Object.keys(review.agents.before).sort(), ['assistant', 'journal'])
  assert.deepEqual(Object.keys(review.agents.after), ['assistant'])
  assert.deepEqual(review.packages, {before: {name: 'test/personal', version: '1'}, after: {name: 'test/personal', version: '2'}})
  assert.equal(review.update.activation, 'new-instances')
  assert.equal(review.update.machineId, machine.id)
  assert.equal(review.bindings.added.length, 1)
  assert.equal(review.bindings.removed.length, 1)
  const selected = await machine.updateInstallation(change, review.review)
  assert.equal(selected.preparation, second)
  assert.deepEqual(initial.map(id => machine.inspect(id)), executions)
  assert.deepEqual(await machine.state!.get('user', 'notes'), data)
  assert.equal((await agents.instances()).items.length, 2)
  const remove = {id: 'personal', version: selected.version, root: null}
  await machine.updateInstallation(remove, (await machine.reviewInstallation(remove)).review)
  const snapshot = await machine.export()
  await machine.close()
  machine = await compose(new MemoryStore(), [], 1, {load, clock, bundle: snapshot})
  assert.deepEqual(await machine.state!.get('user', 'notes'), data)
  assert.deepEqual(initial.map(id => machine.inspect(id)), executions)
  assert.equal(machine.installations.length, 2)
  assert.equal(new Agents(machine, {limits}, clock).list().length, 0)
})

test('bundle review rejects changed candidates, dependencies and receipts from another machine', async t => {
  const machines = await Promise.all([1, 2].map(() => compose(new MemoryStore(), [], 1, {load, clock})))
  t.after(async () => {for (const machine of machines) await machine.close()})
  const [machine, foreign] = machines as [typeof machines[number], typeof machines[number]]
  const first = await machine.prepare(bundle('1'), []), second = await machine.prepare(bundle('2'), [])
  await foreign.prepare(bundle('1'), [])
  await foreign.prepare(bundle('2'), [])
  const installed = await machine.selectInstallation('personal', 0, first)
  const other = await foreign.selectInstallation('personal', 0, first)
  assert.equal(installed.version, other.version, 'Versions alone do not identify a machine')
  const change = {id: 'personal', version: installed.version, root: second}
  const review = await machine.reviewInstallation(change)
  await assert.rejects(foreign.updateInstallation(change, review.review), /review is stale/)
  await assert.rejects(machine.updateInstallation({...change, root: first}, review.review), /review is stale/)
  const dependency = await machine.state!.set('machine.components', 'provider', 0, {revision: 'first'})
  await machine.state!.set('machine.components', 'provider', dependency.version, null)
  await assert.rejects(machine.updateInstallation(change, review.review), /review is stale/)
  assert.equal(machine.selections[0]!.preparation, first)
})

test('bundle conditions close the gap between recomputing a review and committing its selection', async t => {
  const history = await History.open(new MemoryStore(), () => 'selection-race')
  t.after(() => history.close())
  const state = new State(history), owner = await Installations.open(history, new Bindings([]), state)
  await owner.bind(load)
  const root = await owner.prepare(bundle('1'), [])
  const change = {id: 'personal', version: 0, root}, review = await owner.reviewUpdate(change)
  const select = owner.select.bind(owner)
  owner.select = async (...args) => {
    await state.set('machine.components', 'provider', 0, {revision: 'changed-after-review'})
    return select(...args)
  }
  await assert.rejects(owner.applyUpdate(change, review.review), /State version conflict/)
  assert.equal((await state.get('selected.installations', 'personal')).version, 0)
  assert.deepEqual(owner.selections, [])
})

test('component owners share guarded update review and retain configuration and user data', async t => {
  const history = await History.open(new MemoryStore(), () => 'component-update')
  t.after(() => history.close())
  const state = new State(history), owner = new ComponentManager(state, packages)
  const settings = {account: 'personal', credential: 'retained-secret-reference'}
  const first = await owner.select('provider', 0, {package: 'test/provider', revision: '1', enabled: true, configuration: settings})
  const notes = await state.set('user', 'notes', 0, ['Original application data'])
  const change = {id: 'provider', version: first.version,
    selection: {package: 'test/provider', revision: '2', enabled: true, configuration: settings}}
  const review = await owner.reviewUpdate(change), revision = history.revision
  assert.equal(review.update.activation, 'next-host-open')
  assert.equal(history.revision, revision)
  const select = owner.select.bind(owner)
  owner.select = async (...args) => {
    await state.set('selected.installations', 'new-consumer', 0, null)
    return select(...args)
  }
  await assert.rejects(owner.applyUpdate(change, review.review), /State version conflict/)
  owner.select = select
  await assert.rejects(owner.applyUpdate(change, review.review), /review is stale/)
  const fresh = await owner.reviewUpdate(change)
  const selected = await owner.applyUpdate(change, fresh.review)
  assert.deepEqual(selected.selection!.configuration, settings)
  assert.equal(selected.selection!.package.revision, '2')
  assert.deepEqual(await state.get('user', 'notes'), notes)
})

test('a lost update acknowledgement reopens the accepted selection without replaying the write', async t => {
  const store = new FaultStore()
  let machine = await compose(store, [], 1, {load, clock})
  t.after(() => machine.close())
  const root = await machine.prepare(bundle('1'), [])
  const change = {id: 'personal', version: 0, root}, review = await machine.reviewInstallation(change)
  store.failAt = machine.revision; store.after = true
  await assert.rejects(machine.updateInstallation(change, review.review), /lost acknowledgement/)
  await machine.close()
  const records: string[] = []
  for await (const record of store.read()) records.push(record)
  machine = await compose(new MemoryStore(records), [], 1, {load, clock})
  assert.equal(machine.selections[0]!.preparation, root)
  const revision = machine.revision
  await assert.rejects(machine.updateInstallation(change, review.review), /at version/)
  assert.equal(machine.revision, revision, 'The caller must observe the accepted receipt, not replay the old review')
})

test('client administration reviews and applies exact bundle changes over authenticated HTTP', async t => {
  const machine = await compose(new MemoryStore(), [], 1, {load, clock})
  const host = new Host(machine, {limits, token: 'controlled-update-owner-token-at-least-32'}, clock)
  t.after(() => host.close())
  const api = new Api({url: await host.listen(), token: 'controlled-update-owner-token-at-least-32'}, fetch)
  const signal = AbortSignal.timeout(5000), root = await machine.prepare(bundle('1'), [])
  const before = machine.revision, review = await api.reviewInstallation('personal', 0, root, signal)
  assert.equal(machine.revision, before)
  await machine.state!.set('machine.components', 'provider', 0, null)
  await assert.rejects(api.applyInstallation('personal', 0, root, review.review, signal), /review is stale/)
  assert.equal(machine.selections.length, 0)
  assert.equal((await api.selectInstallation('personal', 0, root, signal)).preparation, root)
})

test('reset invalidates old owners and reviews even when the machine identity is retained', async t => {
  const history = await History.open(new MemoryStore(), () => 'generation-fixture')
  t.after(() => history.close())
  const state = new State(history), owner = new ComponentManager(state, packages)
  const change = {id: 'provider', version: 0, selection: {package: 'test/provider', revision: '1', enabled: true}}
  const before = await owner.reviewUpdate(change)
  await history.reset(history.generation)
  await assert.rejects(owner.applyUpdate(change, before.review), /reopen/)
  const replacement = new ComponentManager(new State(history), packages), after = await replacement.reviewUpdate(change)
  assert.equal(before.update.machineId, after.update.machineId)
  assert.deepEqual(before.update.conditions, after.update.conditions)
  assert.notEqual(before.update.generation, after.update.generation)
  await assert.rejects(replacement.applyUpdate(change, before.review), /review is stale/)
  assert.equal((await replacement.read('provider')).version, 0)
})
