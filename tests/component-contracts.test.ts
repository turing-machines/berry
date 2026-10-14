import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, writeFile, readFile, rm} from 'node:fs/promises'
import {createServer} from 'node:http'
import {createHash} from 'node:crypto'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {stringify} from 'yaml'
import {distribution} from '../composition/distribution.ts'
import {readComponentDescriptor, componentMeaning} from '../machine/components.ts'
import {ComponentAccess} from '../composition/component-access.ts'
import {HostComponents} from '../composition/components.ts'
import {assemblyConfiguration, buildAssembly, openAssembly} from '../composition/assembly.ts'
import {compose} from '../composition/compose.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {Memory} from '../machine/memory/memory.ts'
import {exportBundle} from '../machine/memory/bundle.ts'
import {packageBundle} from '../machine/package.ts'
import type {ComponentSnapshot} from '../machine/components.ts'
import {buildComposition} from '../native/build.ts'
import {Component} from '../machine/component.ts'
import type {ComponentContribution} from '../components/contracts.ts'
import type {ComponentHost} from '../components/host.ts'
import type {ComponentRecord} from '../machine/components.ts'

test('independent component classes use public contracts and rejected contributions cannot publish or disable peers', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-component-types-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const events: string[] = []
  class Working extends Component<ComponentContribution> {
    static readonly package = {id: 'independent', revision: '1', capabilities: ['independent_read'], dependencies: []}
    constructor(_host: ComponentHost, selected: ComponentRecord) {super(selected.id)}
    start(): ComponentContribution {return {bindings: [{id: 'independent_read', version: '1', tool: {
      definition: {name: 'independent_read', description: 'Read independent data', input: {type: 'object'}},
      execute: async () => ({isError: false, content: 'independent result'}),
    }}]}}
    override async close() {events.push('working closed')}
  }
  class Rejected extends Component<ComponentContribution> {
    static readonly package = {id: 'rejected', revision: '1', capabilities: ['invalid_read'], dependencies: []}
    constructor(_host: ComponentHost, selected: ComponentRecord) {super(selected.id)}
    start(): ComponentContribution {return {bind: () => ({value: {bindings: [{id: 'invalid_read', version: '', tool: {
      definition: {name: 'invalid_read', description: 'Invalid implementation'}, execute: async () => {throw new Error('Rejected capability executed')},
    }}]}, close: async () => {events.push('attachment closed')}})}}
    override async close() {events.push('rejected closed')}
  }
  class Dependent extends Component<ComponentContribution> {
    static readonly package = {id: 'dependent', revision: '1', capabilities: [], dependencies: ['rejected']}
    constructor(_host: ComponentHost, selected: ComponentRecord, dependencies: ReadonlyMap<string, Component<ComponentContribution>>) {super(selected.id, [...dependencies.values()])}
    start(): ComponentContribution {throw new Error('Rejected dependency was used')}
  }
  const manifest = join(directory, 'assembly.yaml')
  await writeFile(manifest, stringify({capabilities: ['independent_read', 'invalid_read'], entry: null, permissions: ['independent_read'],
    packages: {"independent": {version: "1"}, "rejected": {version: "1"}, "dependent": {version: "1"}},
    limits: {calls: 4, steps: 8, concurrency: 1, timeout: 10000}}))
  const bytes = await buildAssembly(manifest)
  const host = new HostComponents(undefined, undefined, assemblyConfiguration(bytes), [], [], [Dependent, Rejected, Working])
  await host.open()
  const {machine} = await openAssembly(new MemoryStore(), bytes, host, {}, async () => {throw new Error('Unexpected inference')}, host.code)
  t.after(async () => {await host.close(); await machine.close()})
  const snapshot = await host.channels(machine).find(resource => resource.name === 'components')!.read(signal()) as ComponentSnapshot
  assert.equal(snapshot.activation.bindings.find(item => item.id === 'independent')!.status, 'ready')
  assert.equal(snapshot.activation.bindings.find(item => item.id === 'rejected')!.status, 'failed')
  assert.equal(snapshot.activation.bindings.find(item => item.id === 'dependent')!.status, 'failed')
  assert.ok(!machine.targets.some(target => target.id === 'invalid_read'))
  assert.deepEqual(events, ['attachment closed', 'rejected closed'])
  const bundle = buildComposition([{path: 'reader.md', content: '---\nname: reader\ndescription: Read independent data\nlanguage: javascript\ntools: [independent_read]\n---\nexport default (_, tools) => tools.independent_read({})'}], 'reader', [], ['independent_read'])
  const prepared = await machine.prepare(bundle, ['independent_read'])
  const execution = await machine.invoke(prepared, 'reader', {}, {calls: 4, steps: 8, concurrency: 1, deadline: Date.now() + 10000})
  assert.deepEqual(await machine.run(execution), {status: 'completed', content: 'independent result'})
  await host.close()
  assert.deepEqual(events, ['attachment closed', 'rejected closed', 'working closed'])
})

const signal = () => AbortSignal.timeout(15000)

test('a declarative stdio MCP capability borrows its one declared resident process across restart', {timeout: 30000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-package-stdio-')), workspace = join(directory, 'workspace')
  await mkdir(workspace)
  const memory = new Memory(), root = memory.put({implementation: 'component-v1', dependencies: ['computer'],
    services: {peer: {driver: 'process', configuration: {name: 'Packaged peer', command: process.execPath,
      args: [fileURLToPath(new URL('./fixtures/mcp-server.mjs', import.meta.url))]}}},
    capabilities: {gateway: {profile: 'mcp', service: 'peer', definition: {connection: 'local', tools: ['echo']}}}})
  const bytes = packageBundle(exportBundle(memory, root), {name: '@independent/stdio', version: '1'})
  const source = join(directory, 'provider.bundle'), manifest = join(directory, 'machine.yaml')
  await writeFile(source, bytes)
  await writeFile(manifest, stringify({packages: {'berry/local-computer': {version: '3'}}, capabilities: ['word-count'],
    entry: null, permissions: ['word-count'], limits: {calls: 8, steps: 24, concurrency: 1, timeout: 15000}}))
  const assembly = await buildAssembly(manifest), state = join(directory, 'state.sqlite')
  const open = async () => {
    const host = await new HostComponents({workspace, state, environment: {PATH: process.env.PATH ?? '',
      ...(process.env.SystemRoot ? {SystemRoot: process.env.SystemRoot} : {})}}, undefined, assemblyConfiguration(assembly)).open()
    const {machine} = await openAssembly(state, assembly, host, {}, async () => {throw new Error('Unexpected inference')}, host.code)
    return {host, machine}
  }
  let owner = await open()
  const close = async () => {await owner.host.close(); await owner.machine.close()}
  t.after(async () => {await close(); await rm(directory, {recursive: true, force: true})})
  const admin = () => owner.host.channels(owner.machine).find(channel => channel.name === 'components')!
  const acquired = await admin().send({action: 'acquire', source, integrity: 'sha256:' + createHash('sha256').update(bytes).digest('hex')}, signal()) as any
  await admin().send({id: 'provider', version: 0, selection: {package: acquired.package.id, revision: acquired.package.revision,
    enabled: true, dependencies: {computer: 'computer'}, configuration: {connections: {local: {transport: 'stdio'}}}}}, signal())
  const snapshot = await admin().read(signal()) as ComponentSnapshot
  await admin().send({action: 'permissions', version: snapshot.permissions.selected.version, permissions: ['word-count', 'provider.gateway']}, signal())
  await close(); owner = await open()
  const bundle = buildComposition([{path: 'use.md', content: '---\nname: use\ndescription: Use a packaged operation\nlanguage: javascript\ntools: []\n---\nexport default (_, tools) => tools.echo({value: 12})'}], 'use')
  const prepared = await owner.machine.prepare(bundle, ['provider.gateway'])
  const invoke = async () => owner.machine.run(await owner.machine.invoke(prepared, 'use', {}, {calls: 8, steps: 24, concurrency: 1, deadline: Date.now() + 10000}))
  const result = await invoke()
  assert.equal(result.status, 'completed', JSON.stringify(result))
  assert.equal(await readFile(join(workspace, 'launches'), 'utf8'), 'once\n')
  await close(); owner = await open()
  assert.equal((await invoke()).status, 'completed', 'The original preparation restores with its exact supplier')
  assert.equal(await readFile(join(workspace, 'launches'), 'utf8'), 'once\nonce\n', 'One declared process per host activation')
  const observed = await admin().read(signal()) as ComponentSnapshot
  assert.equal(observed.activation.services.length, 1)
})

test('component binding exposes scoped state and admitted input, without the machine facade', async t => {
  const machine = await compose(new MemoryStore(), [], 1)
  t.after(() => machine.close())
  const clock = new SystemClock(), first = new ComponentAccess(machine, clock, 'first'), second = new ComponentAccess(machine, clock, 'second')
  assert.deepEqual(Object.keys(first).sort(), ['content', 'inputs', 'machineId', 'origin', 'state'])
  const held = await first.state.set('settings', 'selected', 0, 'first only')
  assert.equal((await first.state.get('settings', 'selected')).version, held.version)
  assert.equal((await second.state.get('settings', 'selected')).value, null)
  assert.throws(() => first.state.get('../second', 'selected'), /Invalid component state collection/)
  await assert.rejects(first.inputs.accept('receipt', {execution: 'unaccepted'}, {id: 'one', content: 'input'}, 'not-a-call'))
  await assert.rejects(first.origin('not-a-call'))
  assert.equal(machine.queries.list({roots: true, limit: 10}).items.length, 0)
})

test('independent MCP implementations install as packages with optional UI and serve independent granted agents', {timeout: 30000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-component-conformance-')), workspace = join(directory, 'workspace')
  await mkdir(workspace)
  t.after(() => rm(directory, {recursive: true, force: true}))
  const calls = [0, 0]
  const urls: string[] = []
  for (const index of [0, 1]) {
    const server = createServer((request, response) => {
      if (request.method !== 'POST') {response.writeHead(405).end(); return}
      let body = ''
      request.on('data', chunk => {body += chunk})
      request.on('end', () => {
        const message = JSON.parse(body)
        if (message.id === undefined) {response.writeHead(202).end(); return}
        let result: unknown
        if (message.method === 'initialize') result = {protocolVersion: '2025-11-25', capabilities: {tools: {}}, serverInfo: {name: 'independent-' + index, version: '1'}}
        else if (message.method === 'tools/list') result = {tools: [{name: 'value', inputSchema: {type: 'object', properties: {}, additionalProperties: false}}]}
        else if (message.method === 'tools/call') {calls[index] = calls[index]! + 1; result = {content: [{type: 'text', text: 'provider-' + index}]}}
        else {response.writeHead(400).end(); return}
        response.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({jsonrpc: '2.0', id: message.id, result}))
      })
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    t.after(() => new Promise<void>((resolve, reject) => {server.close(error => error ? reject(error) : resolve()); server.closeAllConnections()}))
    const address = server.address()
    assert.ok(address && typeof address !== 'string')
    urls.push(`http://127.0.0.1:${address.port}/mcp`)
  }
  const memory = new Memory(), root = memory.put({implementation: 'component-v1', dependencies: [], services: {},
    capabilities: {gateway: {profile: 'mcp', definition: {connection: 'remote', tools: ['value']}}},
    views: [{id: 'status', title: 'Provider status', profile: 'json'}, {id: 'future', title: 'Optional future view', profile: 'independent-client-v1'}]})
  const bytes = packageBundle(exportBundle(memory, root), {name: '@independent/provider', version: '1'})
  const source = join(directory, 'provider.bundle'), manifest = join(directory, 'assembly.yaml')
  await writeFile(source, bytes)
  await writeFile(manifest, stringify({capabilities: ['machine.state.read'], entry: null, permissions: ['machine.state.read'], limits: {calls: 8, steps: 24, concurrency: 1, timeout: 15000}}))
  const assembly = await buildAssembly(manifest)
  let store = new MemoryStore()
  const open = async () => {
    const host = new HostComponents({workspace, state: join(directory, 'state.sqlite'), environment: {}}, undefined, assemblyConfiguration(assembly))
    const {machine} = await openAssembly(store, assembly, host, {}, async () => {throw new Error('Unexpected model inference')}, (await host.open()).code)
    return {host, machine}
  }
  let owner = await open()
  t.after(async () => {await owner.host.close(); await owner.machine.close()})
  const admin = owner.host.channels(owner.machine).find(resource => resource.name === 'components')!
  const acquired = await admin.send({action: 'acquire', source, integrity: 'sha256:' + createHash('sha256').update(bytes).digest('hex')}, signal()) as {package: {id: string; revision: string}}
  for (const index of [0, 1]) await admin.send({id: 'provider' + index, version: 0, selection: {package: acquired.package.id, revision: acquired.package.revision,
    enabled: true, configuration: {connections: {remote: {transport: 'http', url: urls[index]!}}}}}, signal())
  const initial = await admin.read(signal()) as ComponentSnapshot
  await admin.send({action: 'permissions', version: initial.permissions.selected.version, permissions: ['machine.state.read', 'provider0.gateway', 'provider1.gateway']}, signal())
  const saved = await Array.fromAsync(store.read())
  await owner.host.close(); await owner.machine.close()
  store = new MemoryStore(saved); owner = await open()
  const snapshot = await owner.host.channels(owner.machine).find(resource => resource.name === 'components')!.read(signal()) as ComponentSnapshot
  assert.equal(snapshot.contract, 'components-v1')
  assert.ok(!snapshot.selections.some(record => record.id === 'computer'), 'Remote capability does not imply local process authority')
  assert.equal(snapshot.activation.views.filter(view => view.available).length, 4)
  assert.ok(snapshot.activation.bindings.filter(item => item.id.startsWith('provider')).every(item => item.status === 'ready'))
  for (const index of [0, 1]) {
    const name = 'consumer' + index, tool = 'provider' + index + '.gateway'
    const bundle = buildComposition([{path: name + '.md', content: `---\nname: ${name}\ndescription: Use an explicitly granted provider\nlanguage: javascript\ntools: [${tool}]\n---\nexport default async (_, tools) => {
  return tools.value({})
}`}], name, [], [tool])
    const prepared = await owner.machine.prepare(bundle, [tool])
    await owner.machine.selectInstallation(name, 0, prepared)
    const execution = await owner.machine.invoke(prepared, name, {}, {calls: 8, steps: 24, concurrency: 1, deadline: Date.now() + 15000})
    const result = await owner.machine.run(execution)
    assert.match(JSON.stringify(result), new RegExp('provider-' + index))
  }
  assert.deepEqual(calls, [1, 1])
  const management = owner.host.channels(owner.machine).find(resource => resource.name === 'components')!
  await management.send({action: 'permissions', version: snapshot.permissions.selected.version, permissions: ['machine.state.read']}, signal())
  await management.send({id: 'provider1', version: snapshot.selections.find(item => item.id === 'provider1')!.version, selection: null}, signal())
  const retained = await Array.fromAsync(store.read())
  await owner.host.close(); await owner.machine.close()
  store = new MemoryStore(retained); owner = await open()
  assert.deepEqual(await owner.host.permissions(owner.machine), ['machine.state.read'])
  assert.ok(owner.machine.targets.some(target => target.id === 'provider0.gateway'))
  assert.ok(!owner.machine.targets.some(target => target.id === 'provider1.gateway'))
  const denied = buildComposition([{path: 'denied.md', content: '---\nname: denied\ndescription: Use a revoked capability\nlanguage: javascript\ntools: [provider0.gateway]\n---\nexport default (_, tools) => tools["provider0.gateway"]({action: "servers"})'}], 'denied', [], ['provider0.gateway'])
  await assert.rejects(owner.machine.prepare(denied, ['provider0.gateway']), /exceeds the machine grant/)
  assert.deepEqual(calls, [1, 1], 'Reopening after removal and revocation never replays external effects')
})


test('native components retain exact published predecessor releases alongside explicit new capabilities', async () => {
  const predecessors = JSON.parse(await readFile(new URL('./fixtures/native-component-releases.json', import.meta.url), 'utf8'))
  for (const [selector, id] of [['berry/local-computer@2', 'computer'], ['berry/host-computer@1', 'host-computer'], ['berry/harness@1', 'harness']]) {
    const prior = readComponentDescriptor(predecessors[id!]), shipped = distribution.component(selector!)!.package
    assert.equal(componentMeaning(shipped), componentMeaning(prior), selector)
    assert.equal(shipped.revision, prior.revision)
  }
  assert.equal(distribution.component('berry/local-computer@3')!.package.revision, '3')
  assert.equal(distribution.component('berry/host-computer@2')!.package.revision, '2')
  for (const name of ['berry/acp', 'berry/harness']) {
    assert.equal(distribution.component(name + '@1')!.package.capabilities.includes('{id}.sessions'), false)
    const previous = distribution.component(name + '@2')!.package, current = distribution.component(name + '@3')!.package
    assert.equal(previous.capabilities.includes('{id}.sessions'), true)
    assert.equal(previous.capabilities.includes('{id}.history'), false, 'Retained releases never gain automatic history access')
    assert.equal(current.capabilities.includes('{id}.history'), true)
    assert.equal(componentMeaning({...current, revision: previous.revision, capabilities: previous.capabilities}), componentMeaning(previous),
      'The explicit history revision preserves the original configuration and dependency contract')
  }
})
