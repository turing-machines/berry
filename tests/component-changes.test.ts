import {test} from 'node:test'
import assert from 'node:assert/strict'
import {History} from '../machine/history/history.ts'
import {State} from '../machine/history/state.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {ComponentManager, type ComponentReview} from '../machine/components.ts'
import {MachinePermissions} from '../machine/permissions.ts'
import {ComponentAdministration} from '../composition/component-resource.ts'
import {compose} from '../composition/compose.ts'
import {compositionLoader} from '../composition/native.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import {buildComposition} from '../native/build.ts'
import {SystemClock} from '../adapters/clock/system.ts'

test('State conditions reject a queued stale review without changing any writes and survive reopening', async t => {
  const store = new MemoryStore(), history = await History.open(store, () => 'conditional-state'), state = new State(history)
  t.after(() => history.close())
  const initial = await state.set('components', 'reader', 0, 'original')
  const version = state.version('components')
  const adding = state.set('components', 'new', 0, 'concurrent')
  const stale = state.setBatch([{namespace: 'components', key: 'reader', version: initial.version, value: 'changed'},
    {namespace: 'other', key: 'record', version: 0, value: true}], undefined, [{namespace: 'components', version}])
  await adding
  await assert.rejects(stale, /reviewed configuration changed/)
  assert.deepEqual(await state.get('components', 'reader'), initial)
  assert.equal((await state.get('other', 'record')).version, 0)
  const removed = await state.set('components', 'new', (await state.get('components', 'new')).version, null)
  assert.equal(state.version('components'), removed.version, 'Removal cannot restore an old collection version')
  const entries = await Array.fromAsync(store.read())
  const reopened = await History.open(new MemoryStore(entries), () => 'unused')
  t.after(() => reopened.close())
  const restored = new State(reopened)
  assert.equal(restored.version('components'), removed.version)
  await restored.set('other', 'record', 0, true, undefined, [{namespace: 'components', version: removed.version}])
  await assert.rejects(restored.set('other', 'absent', 0, true, undefined, [{namespace: 'components', key: 'new', version: 0}]), /version conflict/)
})

test('component dry-run identifies transitive consumers without selection or execution', async t => {
  const machine = await compose(new MemoryStore(), [], 1)
  t.after(() => machine.close())
  const packages = [
    {id: 'storage', revision: '1', capabilities: ['read_data'], dependencies: [], contracts: ['storage-v1']},
    {id: 'indexer', revision: '1', capabilities: ['search_data'], dependencies: ['storage-v1']},
    {id: 'mail', revision: '1', capabilities: ['deliver'], dependencies: ['indexer']},
    {id: 'unrelated', revision: '1', capabilities: ['independent'], dependencies: []},
  ]
  const manager = new ComponentManager(machine.state!, packages)
  const storage = await manager.select('storage', 0, {package: 'storage', revision: '1', enabled: true})
  await manager.select('indexer', 0, {package: 'indexer', revision: '1', enabled: true, dependencies: {'storage-v1': 'storage'}})
  await manager.select('mail', 0, {package: 'mail', revision: '1', enabled: true})
  await manager.select('unrelated', 0, {package: 'unrelated', revision: '1', enabled: true})
  const revision = machine.revision, before = await manager.list()
  const checked = await manager.check('storage', storage.version, null)
  assert.deepEqual(checked.affected.map(item => item.id), ['indexer', 'mail', 'storage'])
  assert.ok(checked.affected.every(item => !item.available && item.reason))
  assert.equal(machine.revision, revision)
  assert.deepEqual(await manager.list(), before)
  assert.equal((await manager.plan()).get('mail')!.available, true)
  await assert.rejects(manager.check('storage', 0, null), /version conflict/)
})

test('a reviewed component change reports both agents, refuses stale confirmation and preserves accepted outcomes', async t => {
  const runtime = new JavaScript(), store = new MemoryStore()
  let calls = 0
  const tool = {id: 'shared_read', version: '1', tool: {definition: {name: 'shared_read', description: 'Read a controlled shared value'},
    execute: async () => {calls++; return {isError: false, content: 'retained result'}}}}
  const machine = await compose(store, [tool], 1, {load: compositionLoader(new ModelCatalog([]), ['shared_read'], runtime)})
  t.after(async () => {await machine.close(); await runtime.close()})
  const pkg = {id: 'example/reader', revision: '1', capabilities: ['shared_read'], dependencies: []}
  const manager = new ComponentManager(machine.state!, [pkg])
  const component = await manager.select('reader', 0, {package: pkg.id, revision: pkg.revision, enabled: true})
  const authority = new MachinePermissions(machine.state!), permissions = await authority.initialize(['shared_read'])
  const admin = new ComponentAdministration(manager, machine, new SystemClock(), [], authority, permissions,
    async () => ({bindings: [{id: 'reader', revision: '1', appliedVersion: component.version, status: 'ready', capabilities: ['shared_read']}], views: [], services: []}))
  const bytes = buildComposition([{path: 'read.md', content: '---\nname: reader\ndescription: Use a configured shared component\nlanguage: javascript\ntools: [shared_read]\n---\nexport default (_, tools) => tools.shared_read()\n'}], 'reader', [], ['shared_read'])
  const preparation = await machine.prepare(bytes, ['shared_read'])
  await machine.selectInstallation('first', 0, preparation)
  await machine.selectInstallation('second', 0, preparation)
  const execution = await machine.invoke(preparation, 'reader', undefined, {calls: 2, steps: 8, concurrency: 1, deadline: Date.now() + 10000})
  const outcome = await machine.run(execution)
  const request = {id: 'reader', version: component.version, selection: null}
  const signal = AbortSignal.timeout(10000), revision = machine.revision
  const preview = await admin.send({...request, dryRun: true}, signal) as unknown as ComponentReview
  assert.deepEqual(preview.applications.map(item => item.id), ['first', 'second'])
  assert.equal(preview.retainedPreparations, 1)
  assert.equal(machine.revision, revision, 'Dry-run writes neither selection nor execution evidence')
  assert.equal(calls, 1, 'Review never invokes a capability')
  await machine.selectInstallation('third', 0, preparation)
  await assert.rejects(admin.send({...request, review: preview.review}, signal), /stale/)
  assert.deepEqual(await manager.read('reader'), component)
  const current = await admin.send({...request, dryRun: true}, signal) as unknown as ComponentReview
  await machine.state!.set('user', 'ongoing-work', 0, 'unrelated progress')
  await admin.send({...request, review: current.review}, signal)
  assert.equal((await manager.read('reader')).selection, null)
  assert.deepEqual(machine.inspect(execution).outcome, outcome)
  assert.equal(calls, 1)
  assert.ok(machine.targets.some(target => target.id === 'shared_read'), 'Saved selection does not replace active bindings')
})

test('component review retains indirect consumers without knowing their language or Tool names', async t => {
  const runtime = new JavaScript()
  const names = ['vendor.delegate', 'build_agent']
  const machine = await compose(new MemoryStore(), names.map(id => ({id, version: '1', tool: {
    definition: {name: id, description: 'A controlled indirect consumer'},
    execute: async () => {throw new Error('Review must not execute the consumer')},
  }})), 1, {load: compositionLoader(new ModelCatalog([]), names, runtime)})
  t.after(async () => {await machine.close(); await runtime.close()})
  const pkg = {id: 'example/device', revision: '1', capabilities: ['device.read'], dependencies: []}
  const manager = new ComponentManager(machine.state!, [pkg])
  const component = await manager.select('device', 0, {package: pkg.id, revision: pkg.revision, enabled: true})
  const authority = new MachinePermissions(machine.state!), permissions = await authority.initialize(names)
  const admin = new ComponentAdministration(manager, machine, new SystemClock(), [], authority, permissions,
    async () => ({bindings: [{id: 'device', revision: '1', appliedVersion: component.version, status: 'ready', capabilities: ['device.read']}], views: [], services: []}))
  for (const [index, name] of names.entries()) {
    const bytes = buildComposition([{path: 'indirect.md', content: `---\nname: indirect\ndescription: Use a captured indirect dependency\nlanguage: javascript\ntools: [${name}]\n---\nexport default (_, tools) => tools[${JSON.stringify(name)}]()\n`}], 'indirect', [], [name])
    const preparation = await machine.prepare(bytes, [name])
    await machine.selectInstallation('consumer-' + index, 0, preparation)
  }
  const revision = machine.revision
  const preview = await admin.send({id: 'device', version: component.version, selection: null, dryRun: true}, AbortSignal.timeout(10000)) as unknown as ComponentReview
  assert.deepEqual(preview.applications.map(item => item.id), ['consumer-0', 'consumer-1'])
  assert.ok(preview.applications.every(item => item.uncertain && item.capabilities.length === 0))
  assert.equal(preview.retainedPreparations, 2)
  assert.equal(machine.revision, revision)
})
