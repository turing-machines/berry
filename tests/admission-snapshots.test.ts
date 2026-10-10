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
import {TestClock} from './helpers.ts'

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
