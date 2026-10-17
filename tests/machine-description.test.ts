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
  const detailReads: boolean[] = []
  const environment = new Map([['host.platform', platform], ['host.runtime', '/runtime/node'],
    ['composition.workspace', '/work'], ['SECRET', 'do-not-disclose']])
  const read: Binding = {id: 'reader', version: '1', definition: {name: 'reader', description: 'Read metadata'},
    step: input => input.results.length ? {state: null, calls: [], consume: [input.results[0]!.id], result: input.results[0]!.outcome}
      : {state: null, consume: [], calls: [{target: "machine.catalog.read", args: input.input ?? {}, permissions: []}]}}
  const machine = await compose(new MemoryStore(), machine => [read, machineTool(machine, {
    host: {platform, architecture: 'x64', mode}, environment,
    components: async () => {reads++; if (fault) throw new Error('private-source-secret'); return selections},
    observations: (_signal, details) => {detailReads.push(details === true); return observations}, harnesses: async () => undefined, now: () => 1000,
  }), {id: 'dangerous', version: '1', tool: {definition: {name: 'dangerous', description: 'Does work'},
    delegation: {permissions: ['read', 'write'], defaults: ['read']},
    execute: async () => {throw new Error('Metadata must not execute capabilities')}}}], 2, {...(load ? {load} : {}), ...(bundle ? {bundle} : {})})
  t.after(() => machine.close())
  return {machine, environment, detailReads, get reads() {return reads}, set observations(value: ComponentObservation[]) {observations = value},
    set selections(value: ComponentRecord[]) {selections = value}, set fault(value: boolean) {fault = value},
    async run(args: Json = {select: ['$.machine']}, grants = ["machine.catalog.read"]) {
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
  assert.deepEqual(snapshot.tools.items.find((item: any) => item.id === 'dangerous').delegation,
    {permissions: ['read', 'write'], defaults: ['read']}, 'Broker scope is observed independently of permission to invoke it')
  assert.equal(snapshot.tools.items.find((item: any) => item.id === "machine.catalog.read").permission, 'granted-name', 'Read uses the owning execution, not empty child permissions')
  assert.equal(snapshot.software.harnesses.source.status, 'unavailable')
  assert.equal(snapshot.software.harnesses.source.complete, false)
  assert.doesNotMatch(JSON.stringify(result), /do-not-disclose/)
  assert.deepEqual(f.machine.inspect(id).calls.map(call => call.target?.id), ["machine.catalog.read"])
  const original = JSON.stringify(result)
  f.observations = [{id: 'new', revision: '1', appliedVersion: 1, status: 'ready', resources: []}]
  await f.run()
  assert.equal(JSON.stringify((await f.machine.details(id)).outcome!.content), original, 'A later observation never rewrites an accepted result')
  const denied = await f.run({}, [])
  assert.equal(denied.outcome.status, 'failed')
  assert.equal(f.reads, 2, 'Denied reads perform no metadata IO')
})

test('internal calls cannot displace their coordinating work from the root overview', async t=>{
  const machine=await compose(new MemoryStore(), machine=>[
    machineTool(machine,{host:{platform:'linux',architecture:'x64',mode:'local'},environment:new Map(),
      components:async()=>[],observations:()=>[],harnesses:async()=>undefined,now:()=>1000}),
    {id:'leaf',version:'1',definition:{name:'leaf',description:'Internal work'},
      step:()=>({state:null,consume:[],calls:[],result:{status:'completed',content:'Observed'}})},
    {id:'coordinator',version:'1',definition:{name:'coordinator',description:'Original project'},step:input=>{
      const consume=input.results.map(item=>item.id)
      if(input.state===null)return {state:0,consume,calls:Array.from({length:40},()=>({target:'leaf'}))}
      if(input.state===41)return {state:41,consume,calls:[],result:input.results[0]!.outcome}
      const count=Number(input.state)+input.results.length
      return {state:count===40?41:count,consume,calls:count===40?[{target:"machine.catalog.read",args:{select:['$.machine.work']}}]:[]}
    }},
  ],4)
  t.after(()=>machine.close())
  const id=await machine.start('coordinator','Original project',['leaf',"machine.catalog.read"],{calls:64,steps:128,concurrency:4,deadline:Date.now()+10000})
  const outcome=await machine.run(id)
  assert.equal(outcome.status,'completed',JSON.stringify(outcome))
  const work=(outcome.content as any).values['$.machine.work']
  assert.ok(work.items.some((item:any)=>item.executionId===id))
  assert.equal(work.children.total,32)
  assert.ok(work.children.items.length>0 && work.children.items.length<=32)
  assert.equal(work.children.more,true)
  assert.ok(work.children.items.every((item:any)=>item.parentExecutionId===id && item.rootExecutionId===id))
})

test('machine discovery finds configured connections before use and exposes details only on request', async t => {
  const f = await fixture(t)
  f.selections = [{id: 'film-account', version: 2, selection: {enabled: true, dependencies: {},
    configuration: {secret: 'PRIVATE_CUSTODY_REFERENCE'}, package: {id: 'supplier', revision: '1', dependencies: [], capabilities: ['{id}.mcp'],
      presentation: {name: 'Studio Provider', description: 'Media generation', publisher: 'Fixture', version: '1', family: 'integration'}}}}]
  f.observations = [{id: 'film-account', revision: '1', appliedVersion: 2, status: 'ready', resources: [], capabilities: ['film-account.mcp'],
    details: [{status: 'observed', value: {connections: [{id: 'site', state: 'configured', authorization: {kind: 'oauth', status: 'ready'}, permittedTools: []}]}}]}]
  const path = '$.machine.software.components'
  const brief = (await f.run({query: {path, text: 'studio provider'}})).outcome
  assert.equal(brief.status, 'completed')
  const row = (brief.content as any).values[path].items[0]
  assert.equal(row.id, 'film-account'); assert.equal(row.details, undefined)
  assert.deepEqual(row.declaredCapabilities, ['film-account.mcp'])
  const result = await f.run({query: {path, id: 'film-account', details: true}})
  assert.equal((result.outcome.content as any).values[path].items[0].details[0].value.connections[0].authorization.status, 'ready')
  assert.doesNotMatch(JSON.stringify(result.outcome), /PRIVATE_CUSTODY_REFERENCE/)
  assert.deepEqual(f.machine.inspect(result.id).calls.map(call => call.target?.id), ["machine.catalog.read"])
  const summary = (await f.run({})).outcome.content as any
  assert.equal(summary.values['$.machine.summary'].components.items[0].title, 'Studio Provider')
  assert.deepEqual(f.detailReads, [false, true, false], 'Public custody detail is read only when requested, never for the default prompt')
})

test('search traverses the full projection with bounded pages and invalidates changed queries and grants', async t => {
  const f = await fixture(t), path = '$.machine.resources.other'
  const resources = Array.from({length: 5000}, (_, i) => ({component: 'local', id: String(i).padStart(5, '0'), identity: 'scope-' + i,
    interfaces: [{name: 'fixture.local', version: 1}]}))
  f.observations = [{id: 'local', revision: '1', appliedVersion: 1, status: 'ready', resources}]
  const exact = (await f.run({query: {path, id: '04999'}})).outcome.content as any
  assert.equal(exact.values[path].items[0].id, '04999')
  const query = {path, component: 'local', interface: 'fixture.local', text: 'scope', limit: 100}
  const first = (await f.run({query})).outcome.content as any, page = first.values[path]
  assert.equal(page.items.length, 100); assert.equal(page.total, 5000); assert.equal(page.complete, false)
  const second = (await f.run({query: {...query, cursor: page.next}})).outcome.content as any
  assert.equal(second.values[path].items[0].id, '00100')
  for (const [request, grants] of [[{...query, text: 'different', cursor: page.next}, ["machine.catalog.read"]],
    [{...query, cursor: page.next}, ["machine.catalog.read", 'dangerous']]] as const) {
    const result = (await f.run({query: request}, [...grants])).outcome
    assert.equal(result.status, 'failed'); assert.match(String(result.content), /cursor is stale/)
  }
  resources.pop()
  const changed = (await f.run({query: {...query, cursor: page.next}})).outcome
  assert.equal(changed.status, 'failed'); assert.match(String(changed.content), /cursor is stale/)
  const none = (await f.run({query: {path, text: 'does not exist'}})).outcome.content as any
  assert.deepEqual(none.values[path].items, []); assert.equal(none.values[path].complete, true)
})

test('search does not mistake a broker delegation ceiling for the Tool identity', async t => {
  const f = await fixture(t), path = '$.machine.tools'
  const result = (await f.run({query: {path, text: 'write', details: true}})).outcome
  assert.equal(result.status, 'completed')
  assert.deepEqual((result.content as any).values[path].items, [])
  const found = (await f.run({query: {path, text: 'dangerous'}})).outcome.content as any
  assert.deepEqual(found.values[path].items.map((row: any) => row.id), ['dangerous'])
  assert.equal(found.values[path].items[0].delegation, undefined)
})

test('Tool schema discovery is explicit and never turns metadata permission into admission', async t => {
  const f = await fixture(t), path = '$.machine.tools'
  const brief = (await f.run({query: {path, id: 'dangerous'}})).outcome.content as any
  assert.equal(brief.values[path].items[0].definition, undefined)
  const result = await f.run({query: {path, id: 'dangerous', permission: 'not-granted', details: true}})
  const row = (result.outcome.content as any).values[path].items[0]
  assert.equal(row.definition.description, 'Does work'); assert.equal(row.permission, 'not-granted')
  assert.deepEqual(f.machine.inspect(result.id).calls.map(call => call.target?.id), ["machine.catalog.read"])
  assert.equal((await f.run({select: ['$.machine'], query: {path}})).outcome.status, 'failed')
  assert.equal((await f.run({query: {path: '$.machine.resources.other', permission: 'granted-name'}})).outcome.status, 'failed')
  const reads = f.reads
  assert.equal((await f.run({query: {path, text: 'x'.repeat(513)}})).outcome.status, 'failed')
  assert.equal(f.reads, reads, 'Invalid queries refuse before reading component owners')
})

test('callable discovery distinguishes execution kind, owner category and contextual callbacks', async t => {
  const f = await fixture(t), path = '$.machine.tools'
  f.machine.supply([{id: 'machine.ui.reply', version: '1', tool: {
    definition: {name: 'machine.ui.reply', visibility: 'contextual', description: 'Admitted callback'},
    execute: async () => {throw new Error('Discovery cannot invoke this callback')},
  }}, {id: 'machine.service.serve', version: '1', definition: {name: 'machine.service.serve', description: 'A platform Step'},
    step: () => {throw new Error('Discovery cannot invoke the service Step')}}])
  const rows = async (query: Record<string, Json>) => {
    const result = (await f.run({query: {path, ...query}})).outcome
    assert.equal(result.status, 'completed', JSON.stringify(result))
    return (result.content as any).values[path].items as {id: string; kind: string; category: string; group: string}[]
  }
  assert.deepEqual((await rows({kind: 'step'})).map(row => [row.id, row.category]), [['machine.service.serve', 'platform'], ['reader', 'compositions']])
  assert.deepEqual((await rows({category: 'platform'})).map(row => [row.id, row.kind, row.group]),
    [['machine.catalog.read', 'tool', 'catalog'], ['machine.service.serve', 'step', 'service']])
  assert.deepEqual((await rows({category: 'internal'})).map(row => row.id), ['machine.ui.reply'])
  assert.deepEqual((await rows({category: 'components', kind: 'tool'})).map(row => row.id), ['dangerous'])
  assert.equal((await f.run({query: {path: '$.machine.agents', kind: 'step'}})).outcome.status, 'failed')
})

test('page byte bounds retain whole rows and oversized detail refuses without a stuck cursor', async t => {
  const f = await fixture(t), path = '$.machine.resources.other'
  f.observations = [{id: 'large', revision: '1', appliedVersion: 1, status: 'ready', resources: [0, 1, 2].map(index => ({
    component: 'large', id: String(index), identity: 'x'.repeat(20000), interfaces: [{name: 'fixture.large', version: 1}],
  }))}]
  const first = (await f.run({query: {path}})).outcome.content as any
  assert.equal(first.values[path].items.length, 2)
  assert.ok(Buffer.byteLength(JSON.stringify(first)) <= 64 * 1024)
  const second = (await f.run({query: {path, cursor: first.values[path].next}})).outcome.content as any
  assert.equal(second.values[path].items[0].id, '2'); assert.equal(second.values[path].complete, true)
  f.observations = [{id: 'oversized', revision: '1', appliedVersion: 1, status: 'ready', resources: [{
    component: 'oversized', id: 'one', identity: 'x'.repeat(50000), interfaces: [],
  }]}]
  const refused = (await f.run({query: {path}})).outcome
  assert.equal(refused.status, 'failed'); assert.match(String(refused.content), /exceeds 48 KiB/)
  const detail = (await f.run({select: [path + '.items[0].id']})).outcome.content as any
  assert.equal(detail.values[path + '.items[0].id'], 'one')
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
  const callable = f.machine.installations.find(item => item.root === prepared)!.installation.exports[0]!.target
  const catalog = (await f.run({query: {path: '$.machine.tools', id: callable}})).outcome.content as any
  assert.deepEqual(catalog.values['$.machine.tools'].items.map((item: any) => [item.category, item.group, item.permission]),
    [['compositions', 'test/agents@1, test/library@1', 'not-granted']], 'Shared exact code names both packages without creating a grant')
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
  const {outcome} = await f.run({}, ["machine.catalog.read", 'dangerous'])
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
  const privateOrigin = {preparation: reference(privatePreparation), agent: 'writer', selection: 'private-team'}
  await assert.rejects(f.machine.start('writer', 'PRIVATE REQUEST', ['dangerous'], limits, undefined, privateOrigin), /Selected agent preparation is unavailable/)
  await f.machine.selectInstallation('private-team', 0, privatePreparation)
  const hidden = await f.machine.start('writer', 'PRIVATE REQUEST', ['dangerous'], limits, undefined, privateOrigin)
  await f.machine.run(id); await f.machine.run(hidden)
  await f.machine.selectInstallation('private-team', f.machine.selections.find(selection => selection.id === 'private-team')!.version, null)
  const read = async (reader = f) => {
    const {outcome} = await reader.run({select: ['$.machine.work', '$.machine.agents']})
    assert.equal(outcome.status, 'completed', JSON.stringify(outcome))
    const values = (outcome.content as any).values
    assert.doesNotMatch(JSON.stringify(values), /PRIVATE REQUEST/)
    return values
  }
  const before = await read(), observed = before['$.machine.work'].items.find((item: any) => item.executionId === id)
  const metadata = before['$.machine.work'].items.find((item: any) => item.executionId === hidden)
  assert.equal(metadata.access, 'metadata')
  assert.equal(metadata.acceptsInput, false)
  // One status rule for every thread: ended work that can take input again waits.
  assert.equal(metadata.status, 'idle')
  assert.deepEqual(metadata.recent, [])
  assert.equal(metadata.request, undefined)
  assert.equal(observed.agent.id, agentId('team', 'writer'))
  assert.equal(observed.request.preview, JSON.stringify('Draft Cedar'))
  assert.equal(observed.acceptsInput, true)
  assert.equal(observed.recent.at(-1).direction, 'output')
  assert.match(observed.recent.at(-1).preview, /Draft Cedar/)
  assert.doesNotMatch(observed.recent.at(-1).preview, /conversation.activity/)
  const original = JSON.stringify(before)
  const revision = 'Переработай заключение. '.repeat(200)
  const receipt = await f.machine.sendThread(id, {id: 'revision', content: revision}, limits)
  await f.machine.run(receipt.executionId)
  await f.machine.selectInstallation('team', f.machine.selections.find(selection => selection.id === 'team')!.version, null)
  const after = await read(), current = after['$.machine.work'].items.find((item: any) => item.executionId === receipt.executionId)
  assert.deepEqual(after['$.machine.work'].items.find((item: any) => item.executionId === id).recent, observed.recent,
    'An older execution observation cannot expose messages from a later continuation')
  assert.equal(after['$.machine.agents'].total, 0, 'Removing a selection updates declarations without deleting retained work')
  assert.equal(current.thread, id)
  assert.equal(current.session, id)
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

test('a mail resource describes its address and the Tool that operates it', async t => {
  const f = await fixture(t)
  f.observations = [{id: 'cloud-mail', revision: '3', appliedVersion: 1, status: 'ready', capabilities: ['cloud-mail.exchange'],
    resources: [{component: 'cloud-mail', id: 'box', identity: 'scope-box', interfaces: [{name: 'berry.mail.sender', version: 2}],
      mail: {address: 'person@mail.example.test', tool: 'cloud-mail.exchange', sending: true, receiving: false}}]}]
  const {outcome} = await f.run({select: ['$.machine.resources.connections']})
  assert.equal(outcome.status, 'completed', JSON.stringify(outcome))
  assert.deepEqual((outcome.content as any).values['$.machine.resources.connections'].items[0].mail,
    {address: 'person@mail.example.test', tool: 'cloud-mail.exchange', sending: true, receiving: false})
})
