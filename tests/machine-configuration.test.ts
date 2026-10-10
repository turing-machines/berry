import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, writeFile, mkdir, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {stringify} from 'yaml'
import {buildAssembly, assemblyConfiguration, openAssembly} from '../composition/assembly.ts'
import {HostComponents} from '../composition/components.ts'
import {Distribution, readPackageRequests} from '../composition/distribution.ts'
import {ComponentManager} from '../machine/components.ts'
import {mergeConfiguration} from '../utils/object.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {compose} from '../composition/compose.ts'
import type {Machine} from '../machine/machine.ts'
import {credentialEnvironment} from '../composition/credential-environment.ts'

const limits = {calls: 4, steps: 12, concurrency: 1, timeout: 10000}
const noNetwork: typeof fetch = async () => {throw new Error('Configuration tests never dispatch external requests')}
const signal = () => AbortSignal.timeout(10000)

test('the optional Gemini call assembly prepares its published agent through ordinary custody without opening media or inference', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-gemini-assembly-')), workspace = join(directory, 'workspace')
  await mkdir(workspace)
  const bytes = await buildAssembly(resolve('assemblies/gemini-call.yaml'))
  const host = await new HostComponents({workspace, state: join(directory, 'machine.sqlite'), environment: {},
    credentialEnvironment: credentialEnvironment({GEMINI_API_KEY: 'controlled-fixture-no-provider-dispatch',
      UNSELECTED_SERVICE_KEY: 'must-not-reach-custody'})}, undefined, assemblyConfiguration(bytes)).open()
  let machine: Machine | undefined
  t.after(async () => {await host.close(); await machine?.close(); await rm(directory, {recursive: true, force: true})})
  const opened = await openAssembly(new MemoryStore(), bytes, host, {}, noNetwork, host.code, undefined, host.files, '5')
  machine = opened.machine
  assert.equal(opened.assembly.entry, undefined)
  assert.equal(opened.machine.pendingInstallations.length, 0)
  assert.equal(machine.executions.length, 0)
  const installed = machine.installations.find(item => item.package?.name === 'berry/gemini-call')!
  assert.ok(installed)
  assert.equal(installed.agents!.call!.title, 'Voice Call')
  assert.ok(machine.targets.some(target => target.id === 'gemini-live-conversation'))
  assert.ok(!machine.targets.some(target => target.id.startsWith('openai-realtime')))
  const id = await machine.invoke(installed.root, 'call', {milliseconds: 1800010},
    {calls: 10, steps: 20, concurrency: 2, deadline: Date.now() + 5000})
  const outcome = await machine.run(id)
  assert.equal(outcome.status, 'failed')
  assert.match(JSON.stringify(outcome), /No audio was opened/)
  assert.equal(machine.inspect(id).calls.length, 0)
  assert.equal((await opened.assembly.usage.read() as any).outstanding, 0)
})

test('host platform conditions resolve to concrete packages without a runtime vendor dispatcher', async t => {
  const packages = [{package: 'berry/web@2'}, {package: 'berry/windows-audio@3', id: 'microphone', platforms: ['win32']},
    {package: 'berry/alsa-audio@2', id: 'microphone', platforms: ['linux']}]
  assert.deepEqual(readPackageRequests(packages, 'darwin'), [{package: 'berry/web@2'}])
  assert.deepEqual(readPackageRequests(packages, 'win32'), [{package: 'berry/web@2'}, {package: 'berry/windows-audio@3', id: 'microphone'}])
  assert.deepEqual(readPackageRequests(packages, 'linux'), [{package: 'berry/web@2'}, {package: 'berry/alsa-audio@2', id: 'microphone'}])
  assert.throws(() => readPackageRequests([{package: 'vendor/device@1', platforms: []}]), /platforms/)
  assert.throws(() => readPackageRequests([{package: 'vendor/device@1', platforms: ['linux', 'linux']}]), /platforms/)
  assert.throws(() => readPackageRequests(packages), /assembly construction/, 'Editing a running machine requires a concrete selection')
  const directory = await mkdtemp(join(tmpdir(), 'berry-device-platform-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const file = join(directory, 'assembly.yaml')
  await writeFile(file, stringify({packages, capabilities: [], entry: null, permissions: [], limits}))
  const compiled = assemblyConfiguration(await buildAssembly(file, 'win32'))
  assert.deepEqual(compiled.packages.map(({package: selected}) => selected), ['berry/web@2', 'berry/windows-audio@3'])
  assert.ok(compiled.packages.every(request => !('platforms' in request)), 'The retained assembly records an exact platform selection')
  assert.equal(compiled.packages[1]!.id, 'microphone', 'A portable consumer can keep one configured supplier name across host distributions')
})

test('package defaults merge with overrides while State retains only the explicit values', async t => {
  const machine = await compose(new MemoryStore(), [], 1)
  t.after(() => machine.close())
  const defaults = {network: {timeout: 30, secure: true}, enabled: true, ports: [80, 443], label: 'default'}
  const pkg = {id: 'example/configurable', revision: '1', capabilities: [], dependencies: [], defaults,
    configuration: {type: 'object' as const, properties: {network: {type: 'object' as const,
      properties: {timeout: {type: 'number' as const}, secure: {type: 'boolean' as const}}, required: ['timeout', 'secure'], additionalProperties: false},
    enabled: {type: 'boolean' as const}, ports: {type: 'array' as const, items: {type: 'number' as const}}, label: {type: 'string' as const}},
    required: ['network', 'enabled', 'ports', 'label'], additionalProperties: false}}
  const manager = new ComponentManager(machine.state!, [pkg])
  const overrides = {network: {timeout: 0}, enabled: false, ports: []}
  const selected = await manager.select('example', 0, {package: pkg.id, revision: '1', enabled: true, configuration: overrides})
  assert.deepEqual(selected.selection!.configuration, overrides)
  assert.deepEqual((await manager.plan()).get('example')!.record.selection!.configuration,
    {network: {timeout: 0, secure: true}, enabled: false, ports: [], label: 'default'})
  assert.deepEqual(mergeConfiguration<unknown>({object: {value: 1}}, {object: null}), {object: null})
  await assert.rejects(manager.select('example', selected.version, {package: pkg.id, revision: '1', enabled: true, configuration: {network: {secure: null}}}))
  assert.deepEqual(await manager.read('example'), selected, 'Rejected settings do not change the selected configuration')
  await manager.select('example', selected.version, {package: pkg.id, revision: '1', enabled: true})
  assert.equal((await manager.read('example')).selection!.configuration, undefined)
  assert.deepEqual((await manager.plan()).get('example')!.record.selection!.configuration, defaults)
})

test('configuration merge treats prototype property names as ordinary owned data', () => {
  const defaults = JSON.parse('{"constructor":"factory","toString":"label","nested":{"__proto__":{"enabled":true}}}')
  const overrides = JSON.parse('{"nested":{"__proto__":{"enabled":false}}}')
  const result = mergeConfiguration(defaults, overrides)
  assert.deepEqual(result, JSON.parse('{"constructor":"factory","toString":"label","nested":{"__proto__":{"enabled":false}}}'))
  assert.equal(Object.getPrototypeOf(result), Object.prototype)
  assert.equal(Object.getPrototypeOf(result.nested), Object.prototype)
  assert.equal(Object.hasOwn({}, 'enabled'), false)
})

test('concurrent and failed distribution loading cannot publish a partial catalog', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-distribution-failure-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  await writeFile(join(directory, 'valid.mjs'), `import {Component} from '${pathToFileURL(resolve('machine/component.ts')).href}'
export class Valid extends Component {
  static package = {id: 'valid', revision: '1', dependencies: [], capabilities: []}
  start() {return {}}
}`)
  const index = join(directory, 'packages.yaml')
  await writeFile(index, stringify([{package: 'example/valid@1', module: './valid.mjs#Valid'}, {package: 'example/broken@1', module: './absent.mjs#Broken'}]))
  const distribution = new Distribution(index)
  const first = distribution.open(), second = distribution.open()
  assert.equal(first, second)
  await assert.rejects(first, /absent/)
  await assert.rejects(second, /absent/)
  await assert.rejects(distribution.open(), /absent/, 'Reopening cannot reinterpret a failed catalog as complete')
  assert.deepEqual(distribution.types, [])
  assert.deepEqual(distribution.profiles, [])
})

test('one package configuration survives edits, removal, changed defaults and reopening without replacing agent work', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-configuration-')), workspace = join(directory, 'workspace')
  await mkdir(workspace)
  const declaration = join(directory, 'machine.yaml'), manifest = join(directory, 'manifest.yaml')
  await writeFile(manifest, 'package: {name: test/agent, version: "1"}\nagents: {agent: {title: Test agent, description: Controlled application fixture, entry: agent}}\n')
  await writeFile(join(directory, 'agent.md'), '---\nname: agent\ndescription: Configuration witness\nlanguage: javascript\n---\nexport default () => "retained"\n')
  const initial = {packages: [{package: 'berry/web@2'}, {package: './manifest.yaml', id: 'agent'}], capabilities: [], entry: 'agent', permissions: [], limits}
  await writeFile(declaration, stringify({...initial, packages: [{package: manifest}]}))
  await assert.rejects(buildAssembly(declaration), /local manifest package requires an explicit instance id/)
  await writeFile(declaration, stringify({...initial, packages: [{package: 'berry/playwright-browser@1', config: {headless: 'invalid'}}]}))
  await assert.rejects(buildAssembly(declaration), /headless/)
  await writeFile(declaration, stringify(initial))
  let store = new MemoryStore(), host: HostComponents, machine: Machine
  const open = async () => {
    const bytes = await buildAssembly(declaration)
    host = await new HostComponents({workspace, state: join(directory, 'machine.sqlite'), environment: {}}, undefined, assemblyConfiguration(bytes)).open()
    machine = (await openAssembly(store, bytes, host, {}, noNetwork, host.code)).machine
  }
  const close = async () => {
    const retained = await Array.fromAsync(store.read())
    await host.close(); await machine.close()
    store = new MemoryStore(retained)
  }
  t.after(async () => {await host?.close(); await machine?.close(); await rm(directory, {recursive: true, force: true})})
  await open()
  const accepted = machine!.selections[0]!, identity = machine!.id
  const work = await machine!.invoke(accepted.preparation!, 'agent', undefined, {...limits, deadline: Date.now() + 10000})
  assert.deepEqual(await machine!.run(work), {status: 'completed', content: 'retained'})
  const resource = () => host!.channels(machine!).find(item => item.name === 'configuration')!
  let snapshot = await resource().read(signal()) as any
  assert.deepEqual(snapshot.configuration.packages.map((item: any) => item.package), ['berry/web@2', accepted.root])
  await resource().send({id: 'web', version: snapshot.versions.web, selection: null}, signal())
  await resource().send({id: 'mail', version: 0, selection: {package: 'berry/resend@3'}}, signal())
  snapshot = await resource().read(signal()) as any
  assert.ok(snapshot.configuration.packages.some((item: any) => item.package === 'berry/resend@3' && !('config' in item)))
  await assert.rejects(resource().send({id: 'mail', version: 0, selection: null}, signal()), /version conflict/)
  await close()
  await writeFile(declaration, stringify({...initial, packages: [...initial.packages, {package: 'berry/serper@1'}]}))
  await writeFile(join(directory, 'agent.md'), '---\nname: agent\ndescription: Changed shipped source\nlanguage: javascript\n---\nexport default () => "changed"\n')
  await open()
  assert.equal(machine!.id, identity)
  assert.deepEqual(machine!.selections, [accepted])
  assert.deepEqual(machine!.inspect(work).outcome, {status: 'completed', content: 'retained'})
  const manager = new ComponentManager(machine!.state!, [])
  assert.equal((await manager.read('web')).selection, null)
  assert.equal((await manager.read('serper')).version, 0, 'A later distribution never adds a new default to an existing machine')
  assert.equal((await manager.read('mail')).selection!.enabled, true)
  assert.ok(machine!.targets.some(target => target.id === 'mail'), 'An installed component publishes capabilities absent from the initial capability list')
  await resource().send({id: accepted.id, version: accepted.version, selection: null}, signal())
  await close(); await open()
  snapshot = await resource().read(signal()) as any
  assert.deepEqual(snapshot.configuration.packages, [{package: 'berry/resend@3'}])
  assert.equal(machine!.selections[0]!.root, null)
})

test('retained hosting capabilities allow explicit adoption of a new operation without granting it implicitly', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-hosting-catalog-'))
  const declaration = join(directory, 'machine.yaml')
  await writeFile(declaration, stringify({packages: [], capabilities: ['serve', 'stop_service'], entry: null, permissions: ['serve', 'stop_service'], limits}))
  const bytes = await buildAssembly(declaration)
  const host = await new HostComponents(undefined, undefined, assemblyConfiguration(bytes)).open()
  const {machine, assembly} = await openAssembly(new MemoryStore(), bytes, host, {}, noNetwork, host.code)
  t.after(async () => {await host.close(); await machine.close(); await rm(directory, {recursive: true, force: true})})
  assert.ok(machine.targets.some(target => target.id === 'replace_service'))
  assert.ok(!assembly.permissions.includes('replace_service'))
  const admin = host.channels(machine).find(item => item.name === 'components')!
  const before = await admin.read(signal()) as any
  const receipt = await admin.send({action: 'permissions', version: before.permissions.selected.version,
    permissions: [...before.permissions.selected.permissions, 'replace_service']}, signal()) as any
  assert.ok(receipt.selected.permissions.includes('replace_service'))
  assert.ok(!receipt.applied.permissions.includes('replace_service'), 'Accepted work keeps its original grants until a new opening/preparation')
})

test('retained communication selection exposes new call IO for explicit grants only', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-call-io-catalog-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const declaration = join(directory, 'machine.yaml')
  await writeFile(declaration, stringify({packages: [], capabilities: ['list_executions'], entry: null, permissions: ['list_executions'], limits}))
  const bytes = await buildAssembly(declaration)
  const host = await new HostComponents(undefined, undefined, assemblyConfiguration(bytes)).open()
  const {machine, assembly} = await openAssembly(new MemoryStore(), bytes, host, {}, noNetwork, host.code)
  t.after(async () => {await host.close(); await machine.close()})
  for (const name of ['read_call', 'send_call']) {
    assert.ok(machine.targets.some(target => target.id === name))
    assert.ok(!assembly.permissions.includes(name))
  }
  const admin = host.channels(machine).find(item => item.name === 'components')!
  const before = await admin.read(signal()) as any
  const receipt = await admin.send({action: 'permissions', version: before.permissions.selected.version,
    permissions: [...before.permissions.selected.permissions, 'read_call', 'send_call']}, signal()) as any
  assert.ok(receipt.selected.permissions.includes('read_call'))
  assert.ok(!receipt.applied.permissions.includes('read_call'))
})

test('a distribution loads an independent component through its declaration without editing host construction', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-distribution-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const base = pathToFileURL(resolve('machine/component.ts')).href
  await writeFile(join(directory, 'component.mjs'), `import {Component} from '${base}'\nexport class Independent extends Component {
    static package = {id: 'example/independent', revision: '1', dependencies: [], capabilities: ['example_read']}
    constructor(host, installation) {super(installation.id)}
    start() {return {bindings: [{id: 'example_read', version: '1', tool: {
      definition: {name: 'example_read', description: 'Read a controlled independent value'},
      execute: async () => ({isError: false, content: 'independent'})
    }}]}}
  }\n`)
  const index = join(directory, 'packages.yaml')
  await writeFile(index, stringify([{package: 'example/independent@1', module: './component.mjs#Independent'}]))
  const published = await new Distribution(index).open()
  assert.equal(published.component('example/independent@1')!.package.id, 'example/independent')
  const path = join(directory, 'machine.yaml')
  await writeFile(path, stringify({packages: [{package: 'example/independent@1', id: 'independent'}], capabilities: ['example_read'], entry: null, permissions: [], limits}))
  const bytes = await buildAssembly(path)
  const host = await new HostComponents(undefined, undefined, assemblyConfiguration(bytes), [], [], published.types).open()
  const store = new MemoryStore()
  const {machine} = await openAssembly(store, bytes, host, {}, noNetwork, host.code)
  t.after(async () => {await host.close(); await machine.close()})
  assert.equal((await new ComponentManager(machine.state!, []).read('independent')).selection!.package.id, 'example/independent')
  assert.ok((await host.inspect()).host.some(item => item.id === 'independent' && item.status === 'ready'))
  const resource = host.channels(machine).find(item => item.name === 'configuration')!
  const current = await resource.read(signal()) as any
  await resource.send({id: 'independent', version: current.versions.independent, selection: null}, signal())
  const records = await Array.fromAsync(store.read())
  await host.close(); await machine.close()
  const withoutVendor = await new HostComponents(undefined, undefined, assemblyConfiguration(bytes)).open()
  const reopened = await openAssembly(new MemoryStore(records), bytes, withoutVendor, {}, noNetwork, withoutVendor.code)
  t.after(async () => {await withoutVendor.close(); await reopened.machine.close()})
  assert.equal((await new ComponentManager(reopened.machine.state!, []).read('independent')).selection, null,
    'Removing a package never requires the old implementation to remain in the host distribution')
})
