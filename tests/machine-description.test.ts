import {test, type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {compose} from '../composition/compose.ts'
import {machineTool} from '../composition/machine-description.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import type {ComponentObservation, ComponentRecord} from '../machine/components.ts'
import type {Binding} from '../machine/control/step.ts'
import type {Json} from '../machine/memory/value.ts'
import type {CompositionLoader} from '../machine/installations.ts'
import {agentId} from '../machine/agents.ts'
import {packageBundle} from '../machine/package.ts'
import {Memory, reference} from '../machine/memory/memory.ts'
import {exportBundle} from '../machine/memory/bundle.ts'

async function fixture(t: TestContext, platform = 'linux', mode: 'local' | 'hosted' = 'local', load?: CompositionLoader, bundle?: Uint8Array) {
  let observations: ComponentObservation[] = [], selections: ComponentRecord[] = [], reads = 0, fault = false
  const environment = new Map([['host.platform', platform], ['host.runtime', '/runtime/node'],
    ['composition.workspace', '/work'], ['SECRET', 'do-not-disclose']])
  const read: Binding = {id: 'reader', version: '1', definition: {name: 'reader', description: 'Read metadata'},
    step: input => input.results.length ? {state: null, calls: [], consume: [input.results[0]!.id], result: input.results[0]!.outcome}
      : {state: null, consume: [], calls: [{target: 'get_machine', args: input.input ?? {}, permissions: []}]}}
  const machine = await compose(new MemoryStore(), machine => [read, machineTool(machine, {
    host: {platform, architecture: 'x64', mode}, environment,
    components: async () => {reads++; if (fault) throw new Error('private-source-secret'); return selections},
    observations: () => observations, harnesses: async () => undefined, now: () => 1000,
  }), {id: 'dangerous', version: '1', tool: {definition: {name: 'dangerous', description: 'Does work'},
    execute: async () => {throw new Error('Metadata must not execute capabilities')}}}], 2, {...(load ? {load} : {}), ...(bundle ? {bundle} : {})})
  t.after(() => machine.close())
  return {machine, environment, get reads() {return reads}, set observations(value: ComponentObservation[]) {observations = value},
    set selections(value: ComponentRecord[]) {selections = value}, set fault(value: boolean) {fault = value},
    async run(args: Json = {select: ['$.machine']}, grants = ['get_machine']) {
      const id = await machine.start('reader', args, grants, {calls: 4, steps: 8, concurrency: 2, deadline: Date.now() + 5000})
      return {id, outcome: await machine.run(id)}
    }}
}

test('one recorded projection serves all selected paths and never lends host grants or secrets', async t => {
  const f = await fixture(t)
  const {id, outcome} = await f.run({select: ['$.machine', '$.machine.environments.host.platform', '$.machine.missing']})
  assert.equal(outcome.status, 'completed', JSON.stringify(outcome))
  const result = outcome.content as any, snapshot = result.values['$.machine']
  assert.equal(result.values['$.machine.environments.host.platform'], 'linux')
  assert.match(result.unavailable['$.machine.missing'], /unavailable/)
  assert.equal(f.reads, 1)
  assert.equal(snapshot.tools.items.find((item: any) => item.id === 'dangerous').permission, 'not-granted')
  assert.equal(snapshot.tools.items.find((item: any) => item.id === 'get_machine').permission, 'granted-name', 'Read uses the owning execution, not empty child permissions')
  assert.equal(snapshot.software.harnesses.source.status, 'unavailable')
  assert.equal(snapshot.software.harnesses.source.complete, false)
  assert.doesNotMatch(JSON.stringify(result), /do-not-disclose/)
  assert.deepEqual(f.machine.inspect(id).calls.map(call => call.target?.id), ['get_machine'])
  const original = JSON.stringify(result)
  f.observations = [{id: 'new', revision: '1', appliedVersion: 1, status: 'ready', resources: []}]
  await f.run()
  assert.equal(JSON.stringify(f.machine.inspect(id).outcome!.content), original, 'A later observation never rewrites an accepted result')
  const denied = await f.run({}, [])
  assert.equal(denied.outcome.status, 'failed')
  assert.equal(f.reads, 2, 'Denied reads perform no metadata IO')
})

test('agents are a root section of individual declarations, including pending selections, rather than packages', async t => {
  const load: CompositionLoader = (read, root) => {
    const {names} = read(root) as {names: string[]}
    return {bindings: names.map(name => ({id: root + '/' + name, version: '1', definition: {name, description: 'Declared entry'},
      step: () => {throw new Error('Discovery must never start an agent')}})),
    exports: names.map(name => ({name, target: root + '/' + name, permissions: []}))}
  }
  const f = await fixture(t, 'linux', 'local', load), memory = new Memory()
  const content = exportBundle(memory, memory.put({names: ['alpha', 'beta']}))
  const declarations = {beta: {entry: 'beta', title: 'Beta', description: 'Second agent'}, alpha: {entry: 'alpha', title: 'Alpha', description: 'First agent'}}
  const prepared = await f.machine.prepare(packageBundle(content, {name: 'test/agents', version: '1'}, declarations), [])
  await f.machine.selectInstallation('team', 0, prepared)
  await f.machine.selectInstallation('other-team', 0, prepared)
  const library = await f.machine.prepare(packageBundle(content, {name: 'test/library', version: '1'}), [])
  await f.machine.selectInstallation('library', 0, library)
  const pending = await f.machine.admit(packageBundle(content, {name: 'test/pending', version: '1'}, declarations))
  await f.machine.selectInstallation('pending', 0, pending, [])
  const {outcome} = await f.run({select: ['$.machine.agents', '$.machine.software.agents', '$.machine.software.applications']})
  assert.equal(outcome.status, 'completed', JSON.stringify(outcome))
  const result = outcome.content as any, agents = result.values['$.machine.agents']
  assert.equal(agents.total, 6, 'Count declarations rather than packages; a library adds no agents')
  assert.deepEqual(agents.items.map((item: any) => [item.installation, item.name, item.status]), [
    ['other-team', 'alpha', 'available'], ['other-team', 'beta', 'available'],
    ['pending', 'alpha', 'pending'], ['pending', 'beta', 'pending'], ['team', 'alpha', 'available'], ['team', 'beta', 'available'],
  ])
  assert.equal(agents.items[0].id, agentId('other-team', 'alpha'))
  assert.match(result.unavailable['$.machine.software.agents'], /unavailable/, 'Agents have one root path, with no software alias')
  assert.match(result.unavailable['$.machine.software.applications'], /unavailable/, 'No alias or invented application inventory')
  const summary = (await f.run({})).outcome.content as any
  assert.equal(summary.values['$.machine.summary'].agents.total, 6)
})

test('default prompt summary remains small as catalogs grow and excludes denied operation owners and full descriptors', async t => {
  const f = await fixture(t)
  f.observations = [
    {id: 'allowed', revision: '1', appliedVersion: 1, status: 'ready', capabilities: ['dangerous']},
    {id: 'denied', revision: '1', appliedVersion: 1, status: 'ready', capabilities: ['ungranted']},
    {id: 'catalog', revision: '1', appliedVersion: 1, status: 'ready', resources: Array.from({length: 5000}, (_, index) => ({
      component: 'catalog', id: String(index).padStart(5, '0'), identity: 'full-resource-identity'.repeat(40), interfaces: [{name: 'test.custom', version: 1}],
    }))},
  ]
  const {outcome} = await f.run({}, ['get_machine', 'dangerous'])
  assert.equal(outcome.status, 'completed', JSON.stringify(outcome).slice(0, 300))
  const result = outcome.content as any, summary = result.values['$.machine.summary']
  assert.deepEqual(Object.keys(result.values), ['$.machine.summary'])
  assert.ok(Buffer.byteLength(JSON.stringify(summary)) <= 4096)
  assert.deepEqual(summary.operations.items, [{component: 'allowed', grantedTools: 1}])
  assert.equal(summary.observedResources.other, 5000)
  assert.doesNotMatch(JSON.stringify(summary), /full-resource-identity|ungranted|Does work|sha256:/)
  const detail = await f.run({select: ['$.machine.resources.other.items[4999]']})
  assert.equal((detail.outcome.content as any).values['$.machine.resources.other.items[4999]'].id, '04999')
})

test('host OS and deployment mode use one schema; remote devices retain independent placement', async t => {
  for (const platform of ['win32', 'linux', 'darwin']) for (const mode of ['local', 'hosted'] as const) {
    const f = await fixture(t, platform, mode)
    f.observations = [{id: 'sensor', revision: '1', appliedVersion: 2, status: 'ready', resources: [{component: 'sensor', id: 'input', identity: 'scope',
      interfaces: [{name: 'test.input', version: 1}], device: {reference: {component: 'sensor', id: 'input', identity: 'scope', instance: 'second'},
        environment: {kind: 'remote', identity: 'other-host', description: 'Remote supplier'}, withdrawn: false,
        observation: {at: 3, name: '{{ $.input.secret }}', presence: 'unknown', permission: 'denied', continuity: 'logical-endpoint', detail: 'Private diagnostic'}}}],
      resourceObservations: [{at: 3, complete: false, status: 'failed', scope: 'configured inputs'}]}]
    const {outcome} = await f.run()
    assert.equal(outcome.status, 'completed', JSON.stringify(outcome))
    const snapshot = (outcome.content as any).values['$.machine']
    assert.equal(snapshot.environments.host.platform, platform)
    assert.equal(snapshot.environments.host.mode, mode)
    assert.equal(snapshot.resources.devices.items[0].device.environment.kind, 'remote')
    assert.equal(snapshot.resources.devices.items[0].device.observation.name, '{{ $.input.secret }}')
    assert.equal(snapshot.software.components.items[0].resources.observations[0].complete, false)
    assert.doesNotMatch(JSON.stringify(snapshot), /Private diagnostic/)
  }
})

test('summary bounds disclose omitted device hints and oversized environments while detail paths retain the original data', async t => {
  const f = await fixture(t)
  f.environment.set('composition.workspace', '/' + 'workspace'.repeat(1000))
  f.observations = [{id: 'audio', revision: '1', appliedVersion: 1, status: 'ready', resources: Array.from({length: 1000}, (_, index) => ({
    component: 'audio', id: String(index), identity: 'scope', interfaces: [{name: 'test.audio', version: 1}],
    device: {reference: {component: 'audio', id: String(index), identity: 'scope', instance: 'held'},
      environment: {kind: 'host' as const, identity: 'host', description: 'Host audio'}, withdrawn: false,
      observation: {at: 900, name: 'Microphone ' + index, presence: 'present' as const, permission: 'unknown' as const,
        continuity: 'logical-endpoint' as const}},
  }))}]
  const {outcome} = await f.run({}), summary = (outcome.content as any).values['$.machine.summary']
  assert.equal(outcome.status, 'completed')
  assert.ok(Buffer.byteLength(JSON.stringify(summary)) <= 4096)
  assert.equal(summary.complete, false)
  assert.equal(summary.environments.omitted, true)
  assert.equal(summary.devices.total, 1000)
  assert.equal(summary.devices.complete, false)
  assert.ok(summary.devices.items.length > 0 && summary.devices.items.length < 1000)
  assert.equal(summary.devices.items[0].observedAt, 900, 'Read time cannot make device evidence younger')
  const detail = await f.run({select: ['$.machine.environments.workspace.root']})
  assert.equal((detail.outcome.content as any).values['$.machine.environments.workspace.root'], f.environment.get('composition.workspace'))
  f.environment.set('composition.workspace', '')
  const base = (await f.run({select: ['$.machine.environments']})).outcome.content as any
  f.environment.set('composition.workspace', 'x'.repeat(1024 - Buffer.byteLength(JSON.stringify(base.values['$.machine.environments']))))
  const edge = ((await f.run({})).outcome.content as any).values['$.machine.summary']
  assert.equal(Buffer.byteLength(JSON.stringify(edge.environments)), 1024)
  assert.ok(Buffer.byteLength(JSON.stringify(edge)) <= 4096, 'The largest fitting environment and populated hints share the entire summary allowance')
})

test('selected configuration is distinct from applied objects and incomplete inventories stay incomplete', async t => {
  const f = await fixture(t)
  f.selections = [{id: 'audio', version: 9, selection: {enabled: false, package: {id: 'audio', revision: '2', capabilities: [], dependencies: []},
    configuration: {key: 'secret-configuration'}, dependencies: {}}}]
  f.observations = [{id: 'audio', revision: '1', appliedVersion: 2, status: 'ready', resources: [], resourceError: 'secret-diagnostic',
    resourceObservations: [{at: 900, complete: false, scope: 'input endpoints', status: 'failed'}]}]
  const {outcome} = await f.run(), snapshot = (outcome.content as any).values['$.machine']
  const component = snapshot.software.components.items[0]
  assert.deepEqual(component.selected, {version: 9, package: 'audio', revision: '2', enabled: false})
  assert.equal(component.applied.version, 2)
  assert.equal(component.resources.status, 'failed')
  assert.equal(component.resources.observations[0].complete, false)
  assert.deepEqual(snapshot.resources.devices.items, [])
  assert.doesNotMatch(JSON.stringify(snapshot), /secret-/)
})

test('large catalogs retain complete JSON rows, explicit omissions, stable order and a byte bound', async t => {
  const f = await fixture(t)
  f.observations = [{id: 'many', revision: '1', appliedVersion: 1, status: 'ready', resources: Array.from({length: 5000}, (_, index) => ({
    component: 'many', id: String(index).padStart(5, '0'), identity: 'x'.repeat(400), interfaces: [{name: 'test.custom', version: 1}],
  })).reverse()}]
  const {outcome} = await f.run({select: ['$.machine', '$.machine.resources.other.complete']}), result = outcome.content as any
  assert.equal(outcome.status, 'completed', JSON.stringify(outcome).slice(0, 300))
  const list = result.values['$.machine'].resources.other
  assert.equal(list.total, 5000)
  assert.equal(list.complete, false)
  assert.ok(list.items.length > 0 && list.items.length < 5000)
  assert.equal(list.items[0].id, '00000')
  assert.deepEqual(list.items.map((item: any) => item.id), list.items.map((item: any) => item.id).sort())
  assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 64 * 1024)
  assert.equal(result.values['$.machine'].observation.projectionComplete, false)
  assert.equal(result.values['$.machine.resources.other.complete'], false, 'Selected flags describe the same bounded projection')
  const selected = await f.run({select: ['$.machine.resources.other.items[4999]']})
  assert.equal(selected.outcome.status, 'completed')
  assert.equal((selected.outcome.content as any).values['$.machine.resources.other.items[4999]'].id, '04999', 'Selection precedes overview truncation')
})

test('invalid scopes refuse before observing sources', async t => {
  const f = await fixture(t)
  for (const select of [['$.parent.machine'], ['$.machine', '$.machine'], ['$.machine.*'], []]) {
    const {outcome} = await f.run({select})
    assert.equal(outcome.status, 'failed')
  }
  assert.equal(f.reads, 0)
  f.fault = true
  const failed = await f.run()
  assert.equal(failed.outcome.status, 'failed')
  assert.doesNotMatch(JSON.stringify(failed.outcome), /private-source-secret/)
})

test('machine work context follows accepted history, exact grants and continuations, including after removal and reopening', async t => {
  const worker: Binding = {id: 'writer', version: '1', definition: {name: 'writer', description: 'Write and revise text'},
    port: {input: true, output: true, limits: {messages: 64, bytes: 65536, pending: 8}},
    step: ({input, messages, state}) => ({state, consume: [], calls: [], consumeMessages: messages.map(message => message.id),
      updates: [{kind: 'message', content: {text: messages.at(-1)?.content ?? input ?? null}},
        {kind: 'progress', content: {type: 'conversation.activity', state: 'waiting'}}],
      result: {status: 'completed', content: 'Done'}}), resume: ({state}) => state}
  const load: CompositionLoader = (_read, _root, permissions, resources) => ({
    bindings: [...resources.filter(binding => permissions.includes(binding.id)), worker],
    exports: [{name: 'writer', target: worker.id, permissions}]})
  const f = await fixture(t, 'linux', 'local', load), memory = new Memory()
  const content = exportBundle(memory, memory.put({worker: true}))
  const bundle = packageBundle(content, {name: 'test/writer', version: '1'}, {
    writer: {entry: 'writer', title: 'Author', description: 'Write and revise text'},
  })
  const preparation = await f.machine.prepare(bundle, []), privatePreparation = await f.machine.prepare(bundle, ['dangerous'])
  await f.machine.selectInstallation('team', 0, preparation)
  const limits = {calls: 10, steps: 20, concurrency: 2, deadline: Date.now() + 20000}
  const id = await f.machine.start('writer', 'Draft Cedar', [], limits, undefined,
    {preparation: reference(preparation), agent: 'writer', selection: 'team'})
  const hidden = await f.machine.start('writer', 'PRIVATE REQUEST', ['dangerous'], limits, undefined,
    {preparation: reference(privatePreparation), agent: 'writer', selection: 'private-team'})
  await f.machine.run(id); await f.machine.run(hidden)
  const read = async (reader = f) => {
    const {outcome} = await reader.run({select: ['$.machine.work', '$.machine.agents']})
    assert.equal(outcome.status, 'completed', JSON.stringify(outcome))
    const values = (outcome.content as any).values
    assert.doesNotMatch(JSON.stringify(values), /PRIVATE REQUEST/)
    return values
  }
  const before = await read(), observed = before['$.machine.work'].items.find((item: any) => item.executionId === id)
  assert.equal(observed.agent.id, agentId('team', 'writer'))
  assert.equal(observed.request.preview, JSON.stringify('Draft Cedar'))
  assert.equal(observed.acceptsInput, true)
  assert.equal(observed.recent.at(-1).direction, 'output')
  assert.match(observed.recent.at(-1).preview, /Draft Cedar/)
  assert.doesNotMatch(observed.recent.at(-1).preview, /conversation.activity/)
  const original = JSON.stringify(before)
  const revision = 'Переработай заключение. '.repeat(200)
  const receipt = await f.machine.sendInstance(id, {id: 'revision', content: revision}, limits)
  await f.machine.run(receipt.executionId)
  await f.machine.selectInstallation('team', f.machine.selections.find(selection => selection.id === 'team')!.version, null)
  const after = await read(), current = after['$.machine.work'].items.find((item: any) => item.executionId === receipt.executionId)
  assert.deepEqual(after['$.machine.work'].items.find((item: any) => item.executionId === id).recent, observed.recent,
    'An older execution observation cannot expose messages from a later continuation')
  assert.equal(after['$.machine.agents'].total, 0, 'Removing a selection updates declarations without deleting retained work')
  assert.equal(current.instance, id)
  assert.equal(current.agent.title, 'Author', 'Original preparation identifies old work after removal')
  assert.equal(current.request.preview, JSON.stringify('Draft Cedar'))
  assert.equal(current.recent.length, 2)
  assert.ok(current.recent.every((item: any) => Buffer.byteLength(item.preview) <= 1024 && item.truncated))
  assert.equal(JSON.stringify(before), original, 'Recorded observations are immutable')
  const restored = await fixture(t, 'linux', 'local', load, await f.machine.export())
  const reopened = await read(restored)
  assert.deepEqual(reopened['$.machine.work'].items.find((item: any) => item.executionId === receipt.executionId), current,
    'History rebuilds the same context without an extra context store or inference')
  const summary = (await restored.run({})).outcome.content as any
  assert.ok(Buffer.byteLength(JSON.stringify(summary.values['$.machine.summary'])) <= 4096)
  assert.doesNotMatch(JSON.stringify(summary), /Draft Cedar|Переработай|PRIVATE REQUEST/)
})
