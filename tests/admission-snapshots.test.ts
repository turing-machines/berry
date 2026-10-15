import {test} from 'node:test'
import assert from 'node:assert/strict'
import {compose} from '../composition/compose.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {ComponentManager} from '../machine/components.ts'
import {Secrets, SecretStore, type SecretWrite} from '../machine/secrets.ts'
import {Surfaces} from '../machine/ui/surfaces.ts'
import {Schedules, type ScheduleConfiguration} from '../machine/schedules.ts'
import {Memory} from '../machine/memory/memory.ts'
import {exportBundle} from '../machine/memory/bundle.ts'
import type {InvocationSource} from '../machine/invocation-authority.ts'
import type {Binding} from '../machine/control/step.ts'
import {TestClock, setup, limits} from './helpers.ts'
import {MachinePermissions} from '../machine/permissions.ts'
import {packageBundle} from '../machine/package.ts'
import {History} from '../machine/history/history.ts'
import {Bindings} from '../machine/control/bindings.ts'
import {Installations} from '../machine/installations.ts'
import {State} from '../machine/history/state.ts'
import {Machine} from '../machine/machine.ts'

test('component selection and review capture the submitted choice before reading State', async t => {
  const machine = await compose(new MemoryStore(), [], 1)
  t.after(() => machine.close())
  const pkg = {id: 'test/component', revision: '1', dependencies: [], capabilities: []}
  const manager = new ComponentManager(machine.state!, [pkg])
  for (const operation of ['select', 'check', 'selectionWrite'] as const) {
    const request = {package: pkg.id, revision: '1', enabled: true}
    const pending = manager[operation](operation, 0, request)
    request.enabled = false
    const result = await pending
    const selection = 'value' in result ? result.value : 'revision' in result ? result.selection.selection : result.selection
    assert.equal((selection as {enabled: boolean}).enabled, true, operation)
  }
})

test('secret creation retains the requested custody item and destination grants across reference admission', async t => {
  const storage = new MemoryStore(), machine = await compose(storage, [], 1)
  t.after(() => machine.close())
  const writes: SecretWrite[] = []
  class Store extends SecretStore {
    constructor() {super('vault', 'store', 'custody')}
    async inspect() {return {revision: '1', entries: []}}
    async read() {return null}
    async write(_revision: string, change: SecretWrite) {writes.push(change); return this.inspect()}
  }
  const secrets = new Secrets(machine.state!, 'fixture')
  secrets.admit('vault', 'Fixture vault', new Store())
  const reference = {store: 'vault', identity: 'custody', item: 'original'}
  const entry = {value: 'fixture-only-private-value', uses: ['model:original'], hint: ''}
  const pending = secrets.create('selected', reference, '1', entry)
  reference.item = 'replacement'
  entry.uses.push('process')
  await pending
  assert.deepEqual(await secrets.reference('selected'), {store: 'vault', identity: 'custody', item: 'original'})
  assert.deepEqual(writes, [{action: 'create', name: 'original', entry: {value: 'fixture-only-private-value', uses: ['model:original'], hint: ''}}])
  assert.doesNotMatch(JSON.stringify(await Array.fromAsync(storage.read())), /fixture-only-private-value/)
})

test('UI draft writes capture the version and value before resolving their publication', async t => {
  const machine = await compose(new MemoryStore(), [], 1)
  t.after(() => machine.close())
  const surfaces = new Surfaces(machine.state!, new TestClock(), async () => assert.fail('Draft writes execute no actions'))
  const publication = await surfaces.publish('owner', 'publish', {title: 'Draft', fallback: '', document: {format: 'text', content: 'Draft'}, actions: [], active: true})
  const source = {surface: publication.surface, revision: publication.revision}
  const write = {version: 0, value: {text: 'original'}}
  const pending = surfaces.draft(source, 'form', write)
  write.value.text = 'replacement'
  const accepted = await pending
  assert.deepEqual(accepted.value, {text: 'original'})
  assert.deepEqual(await surfaces.draft(source, 'form'), accepted)
})

test('schedule creation captures both configuration and delegated authority before opening', async t => {
  const clock = new TestClock()
  const work: Binding = {id: 'work', version: '1', definition: {name: 'work', description: 'Complete a controlled occurrence'},
    step: () => ({state: null, consume: [], calls: [], result: {status: 'completed', content: null}})}
  const machine = await compose(new MemoryStore(), [], 1, {clock,
    load: () => ({bindings: [work], exports: [{name: 'work', target: 'work', permissions: []}]})})
  const schedules = new Schedules(machine, clock)
  t.after(async () => {await schedules.close(); await machine.close()})
  const memory = new Memory(), root = await machine.prepare(exportBundle(memory, memory.put({fixture: 'work'})), [])
  const configuration: ScheduleConfiguration & {input: {text: string}} = {name: 'Original', root, entry: 'work', input: {text: 'original'},
    start: 1000, interval: 1000, until: 10000, maxRuns: 1, missed: 'latest', limits: {calls: 0, steps: 2, concurrency: 1, timeout: 1000}}
  const permissions: string[] = [], source: InvocationSource = {kind: 'host', permissions}
  const pending = schedules.create(configuration, 'one', source)
  configuration.input.text = 'replacement'
  permissions.push('unrequested')
  const accepted = await pending as {configuration: {input: unknown}; authority: {source: InvocationSource}}
  assert.deepEqual(accepted.configuration.input, {text: 'original'})
  assert.deepEqual(accepted.authority.source, {kind: 'host', permissions: []})
})

test('initial host grants retain their submitted default while reading saved configuration', async t => {
  const machine = await compose(new MemoryStore(), [], 1)
  t.after(() => machine.close())
  const permissions = new MachinePermissions(machine.state!), defaults = ['original']
  const pending = permissions.initialize(defaults)
  defaults.push('later')
  assert.deepEqual((await pending).permissions, ['original'])
})

test('installation review keeps the submitted deferred preparation grants and connections', async t => {
  const history = await History.open(new MemoryStore(), () => 'review'), installations = await Installations.open(history, new Bindings([]))
  t.after(() => history.close())
  const memory = new Memory(), bytes = packageBundle(exportBundle(memory, memory.put({fixture: true})),
    {name: 'test/admission', version: '1'}, {worker: {entry: 'worker', title: 'Worker', description: 'Controlled entry'}})
  const root = await history.admit(bytes), permissions = ['original'], connections = {resource: 'original'}
  const pending = installations.check('review', 0, root, permissions, connections)
  permissions.push('later'); connections.resource = 'later'
  const result = await pending
  assert.deepEqual(result.permissions, ['original'])
  assert.deepEqual(result.connections, {resource: 'original'})
})

test('continuation admission retains its original version check callback', async t => {
  const fixture = await setup([{id: 'worker', version: '1', definition: {name: 'worker', description: 'Controlled continuation'},
    port: {input: true, output: false, limits: {messages: 8, bytes: 1024, pending: 2}},
    step: () => ({state: null, calls: [], consume: [], result: {status: 'completed', content: null}}), resume: ({state}) => state}])
  t.after(() => fixture.control.close())
  const id = await fixture.control.start('worker', null, [], limits)
  await fixture.control.run(id)
  const replacement = {target: fixture.control.view(id).target, origin: {fixture: true}, check: (): void => {throw new Error('Original review is stale')}}
  const pending = fixture.control.resume(id, limits, [], replacement)
  replacement.check = () => {}
  await assert.rejects(pending, /Original review is stale/)
  assert.equal(fixture.control.executions.length, 1)
})

test('machine continuation retains the reviewed State conditions before queued admission', async t => {
  const fixture = await setup([{id: 'worker', version: '1', definition: {name: 'worker', description: 'Controlled continuation'},
    port: {input: true, output: false, limits: {messages: 8, bytes: 1024, pending: 2}},
    step: () => ({state: null, calls: [], consume: [], result: {status: 'completed', content: null}}), resume: ({state}) => state}])
  t.after(() => fixture.control.close())
  const state = new State(fixture.history), machine = new Machine(fixture.control, undefined, state)
  const id = await machine.start('worker', null, [], limits)
  await machine.run(id)
  await state.set('selection', 'worker', 0, {selected: 'changed'})
  const conditions = [{namespace: 'selection', key: 'worker', version: 0}]
  const pending = machine.updateContinuation(id, machine.inspect(id).target, [], {review: 'original'}, limits, conditions)
  conditions.length = 0
  await assert.rejects(pending, /State version conflict/)
  assert.equal(machine.executions.length, 1)
})
