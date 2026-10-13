import {ControlledGeneration} from './fixtures/model-resource.ts'
import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {AnthropicComponent} from '../components/anthropic/component.ts'
import {TestComponent} from './fixtures/component.ts'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, writeFile, rm} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {stringify} from 'yaml'
import {ComponentScope, Component} from '../machine/component.ts'
import {HostComponents} from '../composition/components.ts'
import {assemblyConfiguration, buildAssembly, openAssembly} from '../composition/assembly.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import type {Binding} from '../machine/control/step.ts'
import {targetOf} from '../machine/control/step.ts'
import {describeModels} from '../composition/models.ts'
import type {ModelProvider} from '../machine/models/provider.ts'
import {buildComposition} from '../native/build.ts'
import type {Json} from '../machine/memory/value.ts'
import {Resource, type ResourceInterface} from '../machine/resource.ts'
import type {ComponentSnapshot} from '../machine/components.ts'
import type {ComponentContribution} from '../components/contracts.ts'
import type {HostChannel} from '../server/channel.ts'

class SuppliedResource extends Resource {
  readonly interfaces: readonly ResourceInterface[]
  constructor(component: string, id: string, identity: string, interfaces = [{name: 'example.read', version: 1}]) {
    super(component, id, identity)
    this.interfaces = interfaces
  }
}

test('component observations derive current resources without persisting an inventory or granting access', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-resource-observation-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const declaration = join(directory, 'assembly.yaml')
  await writeFile(declaration, stringify({capabilities: ['machine.state.read', "machine.catalog.read"], packages: {"dynamic": {version: "1"}}, entry: null, permissions: ["machine.catalog.read"],
    limits: {calls: 4, steps: 8, concurrency: 1, timeout: 10000}}))
  const bytes = await buildAssembly(declaration)
  let current: Resource[] = []
  const component = new TestComponent<ComponentContribution, []>('dynamic', [], () => ({value: {
    bind: () => ({value: {bindings: [], get resources() {return current}}}),
  }}))
  const host = await new HostComponents(undefined, undefined, assemblyConfiguration(bytes), [{targets: [], component}]).open()
  const {machine} = await openAssembly(new MemoryStore(), bytes, host, {}, async () => {throw new Error('Unexpected network')}, host.code)
  t.after(async () => {await host.close(); await machine.close()})
  const read = async () => await host.channels(machine).find(channel => channel.name === 'components')!.read(new AbortController().signal) as ComponentSnapshot
  const initial = await read()
  assert.deepEqual(initial.activation.bindings.find(item => item.id === 'dynamic')!.resources, [])
  current = [new SuppliedResource('dynamic', 'connection', 'first-session', [{name: 'example.read', version: 1}, {name: 'example.read', version: 2}])]
  const connected = await read(), observed = connected.activation.bindings.find(item => item.id === 'dynamic')!
  assert.deepEqual(observed.resources, [{component: 'dynamic', id: 'connection', identity: 'first-session', interfaces: current[0]!.interfaces}])
  const root = await machine.prepare(buildComposition([{path: 'inspect.md', content: "---\nname: inspect\ndescription: Inspect supplied resources\nlanguage: javascript\ntools: [machine.catalog.read]\n---\nexport default (_, tools) => tools[\"machine.catalog.read\"]({select:[\"$.machine.resources.other\"]})"}], 'inspect', [], ["machine.catalog.read"]), ["machine.catalog.read"])
  const id = await machine.invoke(root, 'inspect', {}, {calls: 4, steps: 8, concurrency: 1, deadline: Date.now() + 10000})
  const projected = await machine.run(id)
  assert.equal(projected.status, 'completed', JSON.stringify(projected))
  assert.equal((projected.content as any).values['$.machine.resources.other'].items[0].identity, 'first-session', 'Ordinary readers and management share the supplying owner')
  assert.ok(!machine.targets.some(target => target.id === 'connection'), 'Observing a supplied object never creates a callable binding')
  current = []
  assert.deepEqual((await read()).activation.bindings.find(item => item.id === 'dynamic')!.resources, [])
  assert.equal(observed.resources![0]!.identity, 'first-session', 'Earlier observations keep their exact facts')
  current = [new SuppliedResource('another-component', 'connection', 'wrong-owner')]
  const invalid = (await read()).activation.bindings.find(item => item.id === 'dynamic')!
  assert.match(invalid.resourceError!, /Invalid or duplicate supplied resource/)
  assert.equal(invalid.resources, undefined, 'An invalid observation cannot present stale success')
  current = [new SuppliedResource('dynamic', 'connection', 'second-session')]
  const restored = await read()
  assert.equal(restored.activation.bindings.find(item => item.id === 'dynamic')!.resources![0]!.identity, 'second-session')
  assert.deepEqual(restored.selections, initial.selections, 'Resource discovery does not rewrite component configuration')
})

test('resource provenance and interface conflicts refuse component admission and release its bound scope', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-resource-admission-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const declarations = [
    {id: 'foreign', resources: [new SuppliedResource('other', 'access', 'foreign')]},
    {id: 'duplicate', resources: [new SuppliedResource('duplicate', 'access', 'first'), new SuppliedResource('duplicate', 'access', 'second')]},
    {id: 'invalid', resources: [new SuppliedResource('invalid', 'access', 'invalid', [{name: 'example.read', version: 0}])]},
  ]
  const closed: string[] = [], declaration = join(directory, 'assembly.yaml')
  await writeFile(declaration, stringify({capabilities: ['probe'], packages: Object.fromEntries(declarations.map(item => [item.id, {version: '1'}])), entry: null, permissions: ['probe'],
    limits: {calls: 4, steps: 8, concurrency: 1, timeout: 10000}}))
  const bytes = await buildAssembly(declaration)
  const host = await new HostComponents(undefined, undefined, assemblyConfiguration(bytes), declarations.map(({id, resources}) => ({targets: ['probe'],
    component: new TestComponent<ComponentContribution, []>(id, [], () => ({value: {bind: () => ({value: {bindings: [probe], resources}, close: async () => {closed.push(id)}})}})),
  }))).open()
  const {machine} = await openAssembly(new MemoryStore(), bytes, host, {}, async () => {throw new Error('Unexpected network')}, host.code)
  t.after(async () => {await host.close(); await machine.close()})
  const snapshot = await host.channels(machine).find(channel => channel.name === 'components')!.read(new AbortController().signal) as ComponentSnapshot
  for (const {id} of declarations) {
    const observed = snapshot.activation.bindings.find(item => item.id === id)!
    assert.equal(observed.status, 'failed')
    assert.match(observed.reason!, /supplied resource/)
    assert.equal(observed.resources, undefined)
  }
  assert.deepEqual(closed, declarations.map(item => item.id))
  assert.ok(!machine.targets.some(target => target.id === 'probe'))
  await host.close()
  assert.equal(closed.length, declarations.length, 'Rejected scope cleanup is not replayed at host close')
})

test('component admission pins callable contributions and provider facts while resource observations stay live', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-admitted-contributions-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const declaration = join(directory, 'assembly.yaml'), reads = new Map<string, number>()
  const once = (name: string) => {const count = (reads.get(name) ?? 0) + 1; reads.set(name, count); return count === 1}
  const original = describeModels([new OpenRouterComponent()]).models.find(model => model.operation === 'generation' && model.interaction !== 'session')!
  const descriptor = {...original, connection: 'snapshot-model', provider: 'snapshot'}
  const provider = {id: 'snapshot', describe() {
    if (!once('inventory')) throw new Error('Provider inventory was observed after admission')
    return {models: [descriptor], preference: ['snapshot-model']}
  }, connect(descriptor) {
    if (descriptor.operation !== 'generation' || descriptor.interaction === 'session') throw new Error('Unsupported operation')
    return new ControlledGeneration(descriptor, {definition: {name: 'generate', description: 'Original model operation'}, prepare: () => null,
      execute: async () => ({isError: false, content: 'Original model'})})
  }} satisfies ModelProvider
  const tool = {definition: {name: 'accepted-tool', description: 'Original admitted operation'},
    execute: async () => ({isError: false, content: 'Original tool'})}
  const channel: HostChannel = {name: 'accepted-channel', read: async () => 'Original observation', send: async () => null,
    async *subscribe() {yield 'Original observation'}}
  let current: Resource[] = [], closed = 0, detail: Json = {phase: 'configured'}, detailFails = false
  const bound = {get bindings() {
    if (!once('bound-bindings')) throw new Error('Bound bindings were read twice')
    return [{id: 'accepted-bound', version: '1', tool}]
  }, get channels() {if (!once('bound-channels')) throw new Error('Bound channels were read twice'); return []},
    get resources() {return current}, observe: async () => {if (detailFails) throw new Error('PRIVATE_DIAGNOSTIC'); return detail}}
  const source: ComponentContribution = {
    get bindings() {if (!once('bindings')) throw new Error('Bindings were read twice'); return [probe, {id: 'accepted-tool', version: '1', tool}]},
    get channels() {if (!once('channels')) throw new Error('Channels were read twice'); return [channel]},
    get drivers() {if (!once('drivers')) throw new Error('Drivers were read twice'); return []},
    get environment() {if (!once('environment')) throw new Error('Environment was read twice'); return {admitted: 'original'}},
    get providers() {if (!once('providers')) throw new Error('Providers were read twice'); return [provider]},
    get views() {if (!once('views')) throw new Error('Views were read twice'); return [{id: 'accepted-view', title: 'Accepted view', profile: 'json', resource: channel.name}]},
    scope(id) {if (!once('scope')) throw new Error('Scope was rebound'); return {id, version: '1', tool}},
    bind() {return {get value() {if (!once('bound-value')) throw new Error('Bound value was read twice'); return bound}, close: async () => {closed++}}},
  }
  const mutate = new TestComponent('mutator', [], () => {
    tool.execute = async () => ({isError: false, content: 'Replaced tool'})
    bound.observe = async () => {throw new Error('Replaced observer must never run')}
    provider.connect = () => {throw new Error('Replaced provider callable')}
    return {value: {}}
  })
  await writeFile(declaration, stringify({capabilities: ['probe', 'accepted-tool', 'accepted-bound', 'accepted-scope'],
    packages: {"snapshot": {version: "1"}, "mutator": {version: "1"}}, entry: null, permissions: ['accepted-tool', 'accepted-bound', 'accepted-scope', 'snapshot-model'],
    limits: {calls: 4, steps: 8, concurrency: 1, timeout: 10000}}))
  const bytes = await buildAssembly(declaration)
  const workspace = join(directory, 'workspace')
  await mkdir(workspace)
  const host = await new HostComponents({workspace, state: join(directory, 'state.sqlite'), environment: {},
    access: {'accepted-scope': {component: 'snapshot', connections: ['original']}}}, undefined, assemblyConfiguration(bytes), [
    {targets: ['probe', 'accepted-tool', 'accepted-bound'], component: new TestComponent('snapshot', [], () => ({value: source}))},
    {targets: [], component: mutate},
  ]).open()
  const {machine, assembly} = await openAssembly(new MemoryStore(), bytes, host, {}, async () => {throw new Error('Unexpected network')}, host.code)
  t.after(async () => {await host.close(); await machine.close()})
  for (const target of ['accepted-tool', 'accepted-bound', 'accepted-scope']) {
    const id = await machine.start('probe', {target, args: {}}, [target], {calls: 4, steps: 8, concurrency: 1, deadline: Date.now() + 10000})
    assert.deepEqual(await machine.run(id), {status: 'completed', content: 'Original tool'})
  }
  const selected = assembly.catalog.resolve({provider: 'snapshot', id: descriptor.id}, {operation: 'generation', tools: false, structured_output: false})
  assert.equal((await selected.generation.execute(null, {id: 'original-model', signal: AbortSignal.timeout(5000)})).content, 'Original model')
  assert.equal(host.environment(machine).get('admitted'), 'original')
  const read = async () => await host.channels(machine).find(item => item.name === 'components')!.read(AbortSignal.timeout(5000)) as ComponentSnapshot
  let observation = (await read()).activation.bindings.find(item => item.id === 'snapshot')!
  assert.equal(observation.status, 'ready')
  assert.deepEqual(observation.details, [{status: 'observed', value: {phase: 'configured'}}])
  assert.deepEqual(observation.resources!.map(item => item.id), ['snapshot-model'])
  current = [new SuppliedResource('snapshot', 'connected', 'new-session')]
  detail = {phase: 'connected'}
  observation = (await read()).activation.bindings.find(item => item.id === 'snapshot')!
  assert.deepEqual(observation.resources!.map(item => item.id), ['connected', 'snapshot-model'])
  assert.deepEqual(observation.details, [{status: 'observed', value: {phase: 'connected'}}])
  detailFails = true
  const failed = (await read()).activation.bindings.find(item => item.id === 'snapshot')!
  assert.deepEqual(failed.details, [{status: 'unavailable'}]); assert.equal(failed.status, 'ready')
  assert.equal(failed.resources!.length, 2, 'A failed public read does not withdraw admitted resources')
  assert.doesNotMatch(JSON.stringify(failed), /PRIVATE_DIAGNOSTIC/)
  detailFails = false; detail = 'x'.repeat(17 * 1024)
  assert.deepEqual((await read()).activation.bindings.find(item => item.id === 'snapshot')!.details, [{status: 'unavailable'}])
  assert.equal((await read()).activation.views.find(view => view.id === 'accepted-view')!.available, true)
  assert.equal(await host.channels(machine).find(item => item.name === channel.name)!.read(AbortSignal.timeout(5000)), 'Original observation')
  assert.ok([...reads.values()].every(count => count === 1), 'Accepted executable fields are read once; dynamic discovery cannot replace them')
  await host.close()
  assert.equal(closed, 1)
})

test('a provider cannot claim another installation while an independent component remains available', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-provider-owner-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const declaration = join(directory, 'assembly.yaml')
  let closed = 0
  const provider: ModelProvider = {id: 'someone-else', describe() {throw new Error('Foreign inventory must not be consulted')}, connect() {throw new Error('Foreign provider must not connect')}}
  await writeFile(declaration, stringify({capabilities: ['probe'], packages: {"foreign-provider": {version: "1"}, "healthy": {version: "1"}}, entry: null,
    permissions: [], limits: {calls: 4, steps: 8, concurrency: 1, timeout: 10000}}))
  const bytes = await buildAssembly(declaration)
  const host = await new HostComponents(undefined, undefined, assemblyConfiguration(bytes), [
    {targets: [], component: new TestComponent('foreign-provider', [], () => ({value: {providers: [provider], bind: () => ({value: {bindings: []}, close: async () => {closed++}})}}))},
    {targets: ['probe'], component: new TestComponent('healthy', [], () => ({value: {bindings: [probe]}}))},
  ]).open()
  const {machine, assembly} = await openAssembly(new MemoryStore(), bytes, host, {}, async () => {throw new Error('Unexpected network')}, host.code)
  t.after(async () => {await host.close(); await machine.close()})
  const snapshot = await host.channels(machine).find(item => item.name === 'components')!.read(AbortSignal.timeout(5000)) as ComponentSnapshot
  const refused = snapshot.activation.bindings.find(item => item.id === 'foreign-provider')!
  assert.equal(refused.status, 'failed')
  assert.match(refused.reason!, /provider must belong to its supplying component/)
  assert.equal(snapshot.activation.bindings.find(item => item.id === 'healthy')!.status, 'ready')
  assert.ok(machine.targets.some(target => target.id === 'probe'))
  assert.deepEqual(assembly.catalog.resources(), [])
  assert.equal(closed, 1)
})

test('a directly supplied model is observed once through its catalog and keeps its accepted owner', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-model-observation-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const declaration = join(directory, 'assembly.yaml')
  const original = describeModels([new OpenRouterComponent()]).models.find(model => model.operation === 'generation' && model.interaction !== 'session')!
  const descriptor = {...original, connection: 'direct-model', provider: 'direct'}
  const model = new ControlledGeneration(descriptor, {definition: {name: 'generate', description: 'Direct model'}, prepare: () => null,
    execute: async () => ({isError: false, content: 'Direct reply'})})
  let current: Resource[] = [model]
  await writeFile(declaration, stringify({capabilities: [], packages: {"direct": {version: "1"}}, entry: null, permissions: ['direct-model'],
    limits: {calls: 4, steps: 8, concurrency: 1, timeout: 10000}}))
  const bytes = await buildAssembly(declaration)
  const host = await new HostComponents(undefined, undefined, assemblyConfiguration(bytes), [{targets: ['direct-model'],
    component: new TestComponent('direct', [], () => ({value: {get resources() {return current}}})),
  }]).open()
  const {machine, assembly} = await openAssembly(new MemoryStore(), bytes, host, {}, async () => {throw new Error('Unexpected network')}, host.code)
  t.after(async () => {await host.close(); await machine.close()})
  const read = async () => (await host.channels(machine).find(item => item.name === 'components')!.read(AbortSignal.timeout(5000)) as ComponentSnapshot)
    .activation.bindings.find(item => item.id === 'direct')!
  assert.equal((await read()).resources!.length, 1, 'Contribution and ModelCatalog expose the same actual owner')
  assert.equal(assembly.catalog.resources()[0], model)
  current = []
  assert.equal((await read()).resources![0]!.identity, model.identity, 'Removing a discovery entry cannot replace an admitted callable')
  current = [new ControlledGeneration(descriptor, {definition: model.definition, prepare: () => null,
    execute: async () => ({isError: false, content: 'Replacement'})}, {identity: 'other-access'})]
  assert.match((await read()).resourceError!, /duplicate supplied resource/)
  assert.equal(assembly.catalog.resources()[0], model, 'A conflicting live description cannot change the pinned model owner')
})

test('a component cleans partial initialization exactly once without retrying its start', async () => {
  let allocations = 0, disposals = 0
  class PartialComponent extends Component<null> {
    constructor() {super('partial')}
    start(): null {allocations++; throw new Error('Initialization interrupted after allocation')}
    override async close() {disposals++}
  }
  const scope = new ComponentScope([new PartialComponent()])
  await assert.rejects(scope.open(), /after allocation/)
  assert.equal(disposals, 1, 'Partial allocation is released before the failure is reported')
  await assert.rejects(scope.open(), /after allocation/)
  await scope.close()
  assert.equal(allocations, 1)
  assert.equal(disposals, 1)
})

test('selected component dependencies open once and close in reverse order without activating unrelated code', async () => {
  const events: string[] = []
  const shared = new TestComponent('shared', [], () => {events.push('shared'); return {value: 7, close: async () => {events.push('close shared')}}})
  const first = new TestComponent('first', [shared], ([value]) => {events.push('first'); return {value: value + 1, close: async () => {events.push('close first')}}})
  const second = new TestComponent('second', [shared], ([value]) => {events.push('second'); return {value, close: async () => {events.push('close second')}}})
  const unrelated = new TestComponent('unrelated', [], () => {throw new Error('Unselected component was activated')})
  const scope = new ComponentScope([first, second])
  await Promise.all([scope.open(), scope.open()])
  assert.equal(scope.get(first), 8)
  assert.throws(() => scope.get(unrelated), /unavailable/)
  await Promise.all([scope.close(), scope.close()])
  assert.deepEqual(events, ['shared', 'first', 'second', 'close second', 'close first', 'close shared'])
  await assert.rejects(scope.open(), /closing/)
})

test('component graph conflicts fail before effects and failed construction never retries an uncertain cleanup', async () => {
  let effects = 0, closes = 0
  const first = new TestComponent('same', [], () => {effects++; return {value: 1}})
  const second = new TestComponent('same', [], () => {effects++; return {value: 2}})
  assert.throws(() => new ComponentScope([first, second]), /Duplicate/)
  const dependencies: Component<unknown>[] = []
  const cycle: Component<unknown> = {id: 'cycle', dependencies, start: () => {effects++; return 0}, close: async () => {}}
  dependencies.push(cycle)
  assert.throws(() => new ComponentScope([cycle]), /Cyclic/)
  assert.equal(effects, 0)
  const owned = new TestComponent('owned', [], () => ({value: 1, close: async () => {closes++; throw new Error('Stop acknowledgement lost')}}))
  const failed = new TestComponent('failed', [owned], () => {effects++; throw new Error('Initialization failed')})
  const scope = new ComponentScope([failed])
  await assert.rejects(scope.open(), /construction and cleanup/)
  await assert.rejects(scope.open(), /construction and cleanup/)
  await assert.rejects(scope.close(), /unconfirmed/)
  assert.equal(effects, 1)
  assert.equal(closes, 1)
  assert.equal(scope.inspect().find(item => item.id === 'owned')!.status, 'unknown')
})

test('closing during initialization awaits and closes the exact returned resource without starting later dependents', async () => {
  const entered = Promise.withResolvers<void>(), returned = Promise.withResolvers<void>()
  let closed = 0, later = 0, signal: AbortSignal | undefined
  const pending = new TestComponent('pending', [], async (_, lifetime) => {
    signal = lifetime; entered.resolve(); await returned.promise
    return {value: 'original', close: async () => {closed++}}
  })
  const next = new TestComponent('next', [pending], () => {later++; return {value: null}})
  const scope = new ComponentScope([next]), opening = assert.rejects(scope.open(), /abort/i)
  await entered.promise
  const closing = scope.close()
  assert.equal(signal!.aborted, true)
  returned.resolve()
  await Promise.all([opening, closing])
  assert.equal(closed, 1)
  assert.equal(later, 0)
})

test('a validated component graph retains its factories and dependency edges until shutdown', async () => {
  const dependency = new TestComponent('original', [], () => ({value: 7}))
  const dependencies: Component<unknown>[] = [dependency]
  const recipe = {id: 'consumer', dependencies, start: (context: import('../machine/component.ts').ComponentContext) => context.get(dependency), close: async () => {}}
  const scope = new ComponentScope([recipe])
  recipe.id = 'changed'
  recipe.start = () => {throw new Error('Changed factory ran')}
  dependencies.length = 0
  await scope.open()
  assert.equal(scope.get(recipe), 7)
  assert.deepEqual(scope.inspect().map(({id, dependencies}) => ({id, dependencies})), [
    {id: 'original', dependencies: []}, {id: 'consumer', dependencies: ['original']},
  ])
  await scope.close()
})

test('a selected host omits browser activation and releases the preflight owner independently', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-components-')), workspace = join(directory, 'workspace')
  await mkdir(workspace)
  const path = join(directory, 'assembly.yaml')
  await writeFile(path, stringify({capabilities: [],packages:{'example/text-report':{version:'1',source:resolve('examples/text-report/package.yaml')}}, entry: 'example/text-report', permissions: [], limits: {calls: 4, steps: 8, concurrency: 2, timeout: 10000}}))
  const bytes = await buildAssembly(path)
  const host = await new HostComponents({workspace, state: join(directory, 'state.sqlite'), environment: {}, browserEndpoint: 'http://127.0.0.1:1'}, undefined, assemblyConfiguration(bytes)).open()
  t.after(async () => {await host.close(); await rm(directory, {recursive: true, force: true})})
  assert.ok(!(await host.inspect()).host.some(item => item.id === 'browser'))
  const {machine, assembly} = await openAssembly(new MemoryStore(), bytes, host, {}, async () => {throw new Error('Unexpected network')}, host.code, undefined, host.files)
  t.after(() => machine.close())
  assert.equal((await host.inspect()).machines.length, 1, 'The validation owner was released')
  assert.equal((await host.inspect()).machines[0]!.machine, machine.id)
  assert.ok(!machine.targets.some(target=>['word-count','text-report'].includes(target.id)),'No ambient host demonstration binding is installed')
  const count=machine.targets.find(target=>target.definition.name==='word-count')!
  assert.ok(count.id.startsWith('sha256:'));assert.equal(count.kind,'step','The example imports an ordinary authored routine')
  const id = await machine.start(assembly.entry!.target, 'One two three', assembly.entry!.permissions, {calls: 4, steps: 8, concurrency: 2, deadline: Date.now() + 10000})
  assert.deepEqual(await machine.run(id), {status: 'completed', content: 'Words: 3'})
})

const probe: Binding = {id: 'probe', version: '1', definition: {name: 'probe', description: 'Exercise an admitted capability', input: {type: 'object'}},
  step: ({input, calls, results}) => {
    if (!calls.length) {
      const request = input as {target: string; args: Record<string, Json>}
      return {state: null, consume: [], calls: [{target: request.target, args: request.args}]}
    }
    return {state: null, consume: results.map(item => item.id), calls: [], result: results[0]!.outcome}
  },
}

test('separately granted connection views retain identity when another account is added and cannot use it', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-connection-scope-')), workspace = join(directory, 'workspace')
  await mkdir(workspace)
  t.after(() => rm(directory, {recursive: true, force: true}))
  const declaration = join(directory, 'assembly.yaml')
  const registration = {targets: ['probe'], component: new TestComponent('probe', [], () => ({value: {bindings: [probe]}}))}
  const open = async (extra: boolean) => {
    await writeFile(declaration, stringify({capabilities: ['probe', 'mail.personal', 'mcp.docs', 'machine.state.read'],
      packages: {"probe": {version: "1"}, "berry/resend": {version: "3", config: [{id: 'personal', address: 'personal@example.com', secret: 'PERSONAL'},
        ...(extra ? [{id: 'other', address: 'other@example.com', secret: 'OTHER'}] : [])]}, "berry/mcp": {version: "5", config: {servers: [{id: 'docs', transport: 'http', url: 'http://127.0.0.1:1/docs', tools: ['read']},
        ...(extra ? [{id: 'other', transport: 'http', url: 'http://127.0.0.1:1/other', tools: ['write']}] : [])]}}},
      entry: null, permissions: ['mail.personal', 'mcp.docs', 'machine.state.read'], limits: {calls: 8, steps: 16, concurrency: 2, timeout: 10000}}))
    const bytes = await buildAssembly(declaration)
    const host = await new HostComponents({workspace, state: join(directory, 'state.sqlite'), environment: {},
      access: {'mail.personal': {component: 'mail', connections: ['personal']}, 'mcp.docs': {component: 'mcp', connections: ['docs']}},
    }, undefined, assemblyConfiguration(bytes), [registration]).open()
    const {machine} = await openAssembly(new MemoryStore(), bytes, host, {}, async () => {throw new Error('Unexpected network')}, host.code)
    t.after(async () => {await host.close(); await machine.close()})
    return machine
  }
  const first = await open(false), second = await open(true)
  for (const id of ['mail.personal', 'mcp.docs']) assert.deepEqual(first.targets.find(target => target.id === id), second.targets.find(target => target.id === id))
  const run = async (target: string, args: Record<string, Json>) => {
    const id = await second.start('probe', {target, args}, ['mail.personal', 'mcp.docs'], {calls: 4, steps: 8, concurrency: 1, deadline: Date.now() + 10000})
    return second.run(id)
  }
  const mailDiscovery = await run('mail.personal', {action: 'addresses'})
  assert.equal(mailDiscovery.status, 'completed')
  const boxes = (mailDiscovery as unknown as {content: {mailboxes: {id: string; address: string; receiving: unknown; sending: {maximumTextBytes: number}}[]}}).content.mailboxes
  assert.equal(boxes.length, 1)
  assert.equal(boxes[0]!.id, 'personal'); assert.equal(boxes[0]!.address, 'personal@example.com')
  assert.equal(boxes[0]!.receiving, null); assert.equal(boxes[0]!.sending.maximumTextBytes, 262144)
  assert.match(JSON.stringify(await run('mail.personal', {action: 'read', mailbox: 'personal', id: 'fixture'})), /does not support/)
  assert.match(JSON.stringify(await run('mail.personal', {action: 'read', mailbox: 'other', id: 'fixture'})), /outside this mail capability/)
  const foreign = await second.prepare(buildComposition([{path: 'select.md', content: '---\nname: select\ndescription: Refuse a foreign account\nlanguage: javascript\ntools: []\n---\nexport default (_, tools) => tools.other_write({})'}], 'select'), ['mcp.docs'])
  const selection = await second.invoke(foreign, 'select', {}, {calls: 4, steps: 8, concurrency: 1, deadline: Date.now() + 10000})
  assert.match(JSON.stringify(await second.run(selection)), /not declared/)
  const receiver = await second.prepare(buildComposition([{path: 'count.md', content: '---\nname: count\ndescription: Forward an admitted input\nlanguage: javascript\ntools: [machine.state.read]\n---\nexport default (input, tools) => tools["machine.state.read"](input)'}], 'count', [], ['machine.state.read']), ['machine.state.read'])
  assert.match(JSON.stringify(await run('mail.personal', {action: 'receive', mailbox: 'personal', recipient: {root: receiver, entry: 'count',
    limits: {calls: 4, steps: 8, concurrency: 1, timeout: 10000}}})), /Recipient exceeds caller resource grants: machine\.state\.read/)
  assert.ok(!second.targets.some(target => ['mail.exchange', 'mcp.gateway', 'mcp.manage'].includes(target.id)), 'Aggregate administrative capabilities were not granted or selected')
  assert.deepEqual(second.targets.find(target => target.id === 'probe'), targetOf(probe))
})

test('two machines share host construction and retain separate bound resources and release lifetimes', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-bound-component-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const declaration = join(directory, 'assembly.yaml'), closed: string[] = []
  await writeFile(declaration, stringify({capabilities: ['probe'], packages: {"shared-surface": {version: "1"}, "bound-probe": {version: "1"}}, entry: null, permissions: [], limits: {calls: 4, steps: 8, concurrency: 1, timeout: 10000}}))
  const bytes = await buildAssembly(declaration)
  let sharedOpens = 0, sharedCloses = 0
  const host = await new HostComponents(undefined, undefined, assemblyConfiguration(bytes), [{targets: [], component: new TestComponent('shared-surface', [], () => ({value: {
    channels: [{name: 'shared', open: async () => {sharedOpens++}, close: async () => {sharedCloses++},
      read: async () => 'shared', send: async () => null, subscribe: async function* () {yield 'shared'}}],
    views: [{id: 'observation', title: 'Shared observation', profile: 'json', resource: 'shared'},
      {id: 'unsupported', title: 'Future view', profile: 'future-profile', resource: 'shared'}],
  }, close: async () => {sharedCloses++}}))}, {targets: ['probe'],
    component: new TestComponent('bound-probe', [], () => ({value: {bind: ({machineId}) => ({value: {bindings: [probe], channels: [{name: 'owner',
      read: async () => machineId, send: async () => null, subscribe: async function* () {yield machineId},
    }]}, close: async () => {closed.push(machineId)}})}})),
  }]).open()
  t.after(() => host.close())
  const open = () => openAssembly(new MemoryStore(), bytes, host, {}, async () => {throw new Error('Unexpected network')}, host.code)
  const first = (await open()).machine, second = (await open()).machine
  t.after(async () => {await first.close(); await second.close()})
  assert.equal(closed.length, 0, 'Managed components activate only for the actual machine')
  const signal = new AbortController().signal
  const resource = (machine: typeof first, name: string) => host.channels(machine).find(item => item.name === name)!
  const components = await resource(first, 'components').read(signal) as {activation: {views: {id: string; available: boolean}[]}}
  assert.equal(components.activation.views.find(item => item.id === 'observation')!.available, true)
  assert.equal(components.activation.views.find(item => item.id === 'unsupported')!.available, true, 'The host validates ownership; renderer support belongs to each client')
  assert.equal(resource(first, 'shared').open, undefined, 'HTTP borrows observations, not component activation')
  assert.equal(resource(second, 'shared').open, undefined)
  assert.equal(sharedOpens, 1)
  await resource(first, 'shared').close?.()
  assert.equal(await resource(first, 'owner').read(signal), first.id)
  assert.equal(await resource(second, 'owner').read(signal), second.id)
  await host.release(first)
  assert.throws(() => host.channels(first), /unavailable/)
  assert.equal(sharedCloses, 0, 'Releasing one machine does not dispose the host surface')
  assert.equal(await resource(second, 'owner').read(signal), second.id)
  await host.close()
  await host.release(second)
  assert.equal(closed.filter(id => id === first.id).length, 1)
  assert.equal(closed.filter(id => id === second.id).length, 1)
  assert.equal(sharedCloses, 1)
})

test('two accepted agents reuse a scoped mailbox across reopening and refuse replacement instead of redirecting old work', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-scoped-agents-')), workspace = join(directory, 'workspace')
  await mkdir(workspace)
  const declaration = join(directory, 'assembly.yaml')
  let store = new MemoryStore()
  const open = async (extra: boolean, replaced = false) => {
    await writeFile(declaration, stringify({capabilities: ['mail.personal'], packages: {"berry/resend": {version: "3", config: [{id: 'personal', address: replaced ? 'replacement@example.com' : 'personal@example.com', secret: 'PERSONAL'},
        ...(extra ? [{id: 'other', address: 'other@example.com', secret: 'OTHER'}] : [])]}}, entry: null, permissions: ['mail.personal'],
      limits: {calls: 8, steps: 16, concurrency: 1, timeout: 10000}}))
    const bytes = await buildAssembly(declaration)
    const host = await new HostComponents({workspace, state: join(directory, 'state.sqlite'), environment: {},
      access: {'mail.personal': {component: 'mail', connections: ['personal']}},
    }, undefined, assemblyConfiguration(bytes)).open()
    try {
      const {machine} = await openAssembly(store, bytes, host, {}, async () => {throw new Error('Unexpected network')}, host.code)
      return {host, machine}
    } catch (error) {await host.close(); throw error}
  }
  let owner = await open(false)
  const close = async () => {
    const records = await Array.fromAsync(store.read())
    await owner.host.close(); await owner.machine.close()
    store = new MemoryStore(records)
  }
  t.after(async () => {await owner.host.close(); await owner.machine.close(); await rm(directory, {recursive: true, force: true})})
  const roots: string[] = []
  for (const name of ['inbox_assistant', 'correspondence_reviewer']) {
    const bundle = buildComposition([{path: name + '.md', content: `---\nname: ${name}\ndescription: Use the admitted mailbox\nlanguage: javascript\ntools: [mail.personal]\n---\nexport default (input, tools) => tools["mail.personal"](input)`}], name, [], ['mail.personal'])
    const root = await owner.machine.prepare(bundle, ['mail.personal'])
    await owner.machine.selectInstallation(name, 0, root)
    roots.push(root)
  }
  const invoke = async (index: number) => {
    const installation = owner.machine.installations.find(item => item.root === roots[index])!
    const id = await owner.machine.invoke(roots[index]!, installation.installation.exports[0]!.name, {action: 'addresses'},
      {calls: 4, steps: 8, concurrency: 1, deadline: Date.now() + 10000})
    const result = await owner.machine.run(id)
    assert.match(JSON.stringify(result), /personal@example.com/)
    assert.doesNotMatch(JSON.stringify(result), /other@example.com|replacement@example.com/)
    return id
  }
  const completed = await invoke(0), identity = owner.machine.id
  await close()
  owner = await open(true)
  assert.equal(owner.machine.id, identity)
  assert.ok(roots.every(root => owner.machine.installations.find(item => item.root === root)?.available))
  await invoke(0); await invoke(1)
  assert.equal(owner.machine.selections.length, 2)
  await close()
  owner = await open(true, true)
  assert.ok(roots.every(root => owner.machine.installations.find(item => item.root === root)?.available), 'Changed host defaults cannot replace an accepted mailbox')
  await invoke(0)
  const administration = owner.host.channels(owner.machine).find(resource => resource.name === 'components')!
  const snapshot = await administration.read(new AbortController().signal) as {selections: import('../machine/components.ts').ComponentRecord[]}
  const selected = snapshot.selections.find(item => item.id === 'mail')!
  await administration.send({id: 'mail', version: selected.version, selection: {package: 'mail', revision: '4', enabled: true,
    configuration: [{id: 'personal', address: 'replacement@example.com', secret: 'PERSONAL'}]}}, new AbortController().signal)
  await close()
  owner = await open(false)
  assert.ok(roots.every(root => owner.machine.installations.find(item => item.root === root)?.available === false))
  assert.deepEqual(owner.machine.selections.map(item => item.preparation), roots)
  assert.match(JSON.stringify(await owner.machine.outcome(owner.machine.inspect(completed).outcome!)), /personal@example.com/)
  await assert.rejects(async () => owner.machine.invoke(roots[0]!, 'inbox_assistant', {action: 'addresses'},
    {calls: 4, steps: 8, concurrency: 1, deadline: Date.now() + 10000}), /Installed resource is unavailable or changed: mail\.personal/)
})

test('a contributed model provider builds and binds without adding a branch to the assembly or catalog', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-model-provider-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const original = describeModels([new OpenRouterComponent(), new AnthropicComponent()]).models.find(model => model.operation === 'generation' && model.interaction !== 'session')!
  const descriptor = {...original, connection: 'local-model', provider: 'local-fixture'}
  const provider: ModelProvider = {id: 'local-fixture', describe: () => ({models: [descriptor], preference: ['local-model']}), connect(descriptor, credential) {
    assert.equal(credential, undefined, 'Local providers need no artificial credential')
    if (descriptor.operation !== 'generation' || descriptor.interaction === 'session') throw new Error('Unsupported operation')
    return new ControlledGeneration(descriptor, {definition: {name: 'generate', description: 'Controlled local generation'}, prepare: () => null,
      execute: async () => ({isError: false, content: 'Local reply'})}, {identity: 'controlled-model'})
  }}
  const host = await new HostComponents(undefined, undefined, {packages: [], capabilities: []}, [{targets: [], component: new TestComponent('local-fixture', [], () => ({value: {providers: [provider]}}))}]).open()
  t.after(() => host.close())
  await writeFile(join(directory, 'assembly.yaml'), stringify({models: {preference: ['local-model']},
    packages: {"local-fixture": {version: "1"}}, entry: null, permissions: ['local-model'], limits: {calls: 4, steps: 8, concurrency: 1, timeout: 10000}}))
  const bytes = await buildAssembly(join(directory, 'assembly.yaml'))
  const {machine, assembly} = await openAssembly(new MemoryStore(), bytes, host, {}, async () => {throw new Error('Unexpected network')}, host.code)
  t.after(() => machine.close())
  assert.ok(machine.targets.some(target => target.id === 'local-model'))
  const selected = assembly.catalog.resolve({provider: 'local-fixture', id: descriptor.id}, {operation: 'generation', tools: false, structured_output: false})
  const observed = await host.channels(machine).find(channel => channel.name === 'components')!.read(new AbortController().signal) as ComponentSnapshot
  assert.deepEqual(observed.activation.bindings.find(item => item.id === 'local-fixture')!.resources,
    [{component: 'local-fixture', id: descriptor.connection, identity: selected.resource.identity, interfaces: selected.resource.interfaces,
      model: selected.resource.descriptor}])
  assert.equal(assembly.catalog.resources()[0], selected.resource, 'The management projection uses the actual admitted model owner')
  assert.equal((await selected.generation.execute(null, {id: 'fixture', signal: new AbortController().signal})).content, 'Local reply')
})
