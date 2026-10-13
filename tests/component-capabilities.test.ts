import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, writeFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {ComponentManager, readComponentDescriptor, type ComponentSnapshot, type ComponentReview} from '../machine/components.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {compose} from '../composition/compose.ts'
import {HostComponents} from '../composition/components.ts'
import {buildAssembly, openAssembly} from '../composition/assembly.ts'
import {buildDirectory} from '../adapters/workspace/directory.ts'
import {exportBundle, importBundle} from '../machine/memory/bundle.ts'
import {reference} from '../machine/memory/memory.ts'
import {packageBundle} from '../machine/package.ts'
import {buildComposition} from '../native/build.ts'

test('installation-relative callable declarations validate their final names before State changes', async t => {
  const machine = await compose(new MemoryStore(), [], 1)
  t.after(() => machine.close())
  const pkg = {id: 'vendor', revision: 'one', dependencies: [], capabilities: ['{id}.read']}
  const manager = new ComponentManager(machine.state!, [pkg, {...pkg, revision: 'collision', capabilities: ['first.read', '{id}.read']}])
  await assert.rejects(manager.select('invalid/name', 0, {package: 'vendor', revision: 'one', enabled: true}), /Tool name/)
  await assert.rejects(manager.select('first', 0, {package: 'vendor', revision: 'collision', enabled: true}), /names collide/)
  assert.equal((await manager.read('first')).version, 0)
  for (const name of ['{account}.read', 'read.{id}', '{id}.', '{id}.{id}.read'])
    assert.throws(() => readComponentDescriptor({...pkg, capabilities: [name]}), /Invalid component package/)
})

test('one acquired host package supplies two independent instances through admission, permissions and update review', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-scoped-component-')), workspace = join(directory, 'workspace')
  await mkdir(workspace)
  const declaration = join(directory, 'assembly.yaml')
  await writeFile(declaration, "packages: {}\ncapabilities:\n  - machine.state.read\nentry: null\npermissions: []\nlimits:\n  calls: 8\n  steps: 16\n  concurrency: 2\n  timeout: 10000\n")
  const bytes = await buildAssembly(declaration), state = join(directory, 'machine.sqlite')
  const open = async () => {
    const host = await new HostComponents({workspace, state, environment: {}}, undefined, {packages: [], capabilities: ['machine.state.read']}).open()
    return {host, ...await openAssembly(state, bytes, host, {}, async () => {throw new Error('Unexpected external IO')}, host.code)}
  }
  let owner = await open()
  const close = async () => {await owner.host.close(); await owner.machine.close()}
  t.after(async () => {await close(); await rm(directory, {recursive: true, force: true})})
  const signal = () => AbortSignal.timeout(10000)
  const admin = () => owner.host.channels(owner.machine).find(channel => channel.name === 'components')!
  const snapshot = async () => await admin().read(signal()) as ComponentSnapshot
  const source = `import {Component, Resource, Device} from './berry-sdk.mjs';
class Reader extends Resource {
  constructor(component, value) {super(component, 'reader', component + ':' + value); this.value = value;}
  interfaces = [{name: 'fixture.reader', version: 1}];
  read() {return {owner: this.component, value: this.value};}
}
class Peripheral extends Device {
  constructor(component) {super({component, id: 'sensor', identity: component + ':remote-sensor', instance: globalThis.crypto.randomUUID()},
    {kind: 'remote', identity: 'controlled-node', description: 'Independent remote sensor'},
    {at: 1, name: 'Vendor environmental sensor', presence: 'present', permission: 'unknown', continuity: 'logical-endpoint', detail: 'Controlled observation'});}
  interfaces = [{name: 'vendor.temperature', version: 1}, {name: 'vendor.battery', version: 1}];
  readTemperature() {return {value: 20, unit: 'C'};}
  readBattery() {return {value: 90, unit: 'percent'};}
}
export default class Vendor extends Component {
  constructor(host, installation) {super(installation.id); this.resource = new Reader(this.id, installation.selection.configuration.label); this.device = new Peripheral(this.id);}
  start() {const resource = this.resource, device = this.device, id = this.id + '.read'; return {resources: [resource, device],
    refreshResources: async () => device.recordObservation({...device.observation, at: device.observation.at + 1, name: 'Refreshed vendor sensor'}), bindings: [{id, version: resource.identity,
    tool: {definition: {name: id, description: 'Read the explicitly selected independent resource'},
      execute: async () => ({isError: false, content: resource.read()})}}]};}
}`
  const program = buildDirectory({type: 'directory', children: [{name: 'entry.mjs', value: {type: 'file', executable: false, blob: Buffer.from(source).toString('base64')}}]})
  const {memory, root} = importBundle(program)
  const module = memory.put({implementation: 'host-module-v1', program: reference(root), entry: 'entry.mjs', dependencies: [], capabilities: ['{id}.read'],
    presentation: {name: 'Independent Scoped Reader', description: 'Two installations of one controlled vendor package.', publisher: 'Independent', version: 'one', family: 'data'},
    configuration: {type: 'object', properties: {label: {type: 'string'}}, required: ['label'], additionalProperties: false}})
  const bundle = packageBundle(exportBundle(memory, module), {name: 'independent/scoped-reader', version: 'one'}), file = join(directory, 'component.bundle')
  await writeFile(file, bundle)
  const acquired = await admin().send({action: 'acquire', source: file, integrity: 'sha256:' + createHash('sha256').update(bundle).digest('hex')}, signal()) as {package: {id: string; revision: string}}
  for (const id of ['first', 'second']) await admin().send({id, version: 0, selection: {package: acquired.package.id,
    revision: acquired.package.revision, enabled: true, trusted: true, configuration: {label: id + ' account'}}}, signal())
  const before = await snapshot()
  await admin().send({action: 'permissions', version: before.permissions.selected.version, permissions: ['first.read', 'second.read']}, signal())
  assert.ok(!owner.machine.targets.some(target => target.id === 'first.read'), 'Saving configuration grants no running capability')
  await close(); owner = await open()
  const active = await snapshot()
  for (const id of ['first', 'second']) {
    const observation = active.activation.bindings.find(item => item.id === id)!
    assert.equal(observation.status, 'ready', observation.reason)
    assert.deepEqual(observation.capabilities, [id + '.read'])
    assert.equal(observation.resources![0]!.component, id)
    const device = observation.resources!.find(resource => resource.id === 'sensor')!
    assert.ok('device' in device)
    assert.equal(device.device.environment.kind, 'remote')
    assert.equal(device.device.observation.name, 'Vendor environmental sensor')
    assert.deepEqual(device.interfaces.map(contract => contract.name), ['vendor.temperature', 'vendor.battery'])
    assert.equal(observation.refreshableResources, true)
  }
  const targets = owner.machine.targets.map(target => target.id)
  await admin().send({action: 'refresh-resources', id: 'first'}, signal())
  const refreshed = await snapshot()
  for (const id of ['first', 'second']) {
    const device = refreshed.activation.bindings.find(item => item.id === id)!.resources!.find(resource => resource.id === 'sensor')!
    assert.ok('device' in device)
    assert.equal(device.device.observation.name, id === 'first' ? 'Refreshed vendor sensor' : 'Vendor environmental sensor')
  }
  assert.deepEqual(refreshed.selections, active.selections, 'Discovery cannot change selected package configuration')
  assert.deepEqual(owner.machine.targets.map(target => target.id), targets, 'Discovery cannot admit another executable interface')
  await assert.rejects(admin().send({action: 'refresh-resources', id: 'absent'}, signal()), /no available resource refresh/)
  const compiled = buildComposition([{path: 'read.md', content: '---\nname: read\ndescription: Read two installed accounts\nlanguage: javascript\ntools: [first.read, second.read]\n---\nexport default async (_, tools) => Promise.all([tools["first.read"](), tools["second.read"]()])\n'}], 'read', [], ['first.read', 'second.read'])
  const preparation = await owner.machine.prepare(compiled, ['first.read', 'second.read'])
  const execution = await owner.machine.invoke(preparation, 'read', undefined, {calls: 8, steps: 16, concurrency: 2, deadline: Date.now() + 10000})
  const outcome = await owner.machine.run(execution)
  assert.deepEqual(outcome, {status: 'completed', content: [{owner: 'first', value: 'first account'}, {owner: 'second', value: 'second account'}]})
  const held = (await snapshot()).selections.find(item => item.id === 'first')!
  const review = await admin().send({id: 'first', version: held.version, selection: null, dryRun: true}, signal()) as ComponentReview
  assert.deepEqual(review.affected.map(item => ({id: item.id, capabilities: item.capabilities})), [{id: 'first', capabilities: ['first.read']}])
  await admin().send({id: 'first', version: held.version, selection: null, review: review.review}, signal())
  await close(); owner = await open()
  const reopened = await snapshot()
  assert.equal(reopened.activation.bindings.find(item => item.id === 'first')?.status, 'unavailable')
  assert.equal(reopened.activation.bindings.find(item => item.id === 'second')?.status, 'ready')
  // An old accepted preparation keeps its exact missing target as a refusal,
  // rather than losing its historical identity or taking another installation.
  const refused = await owner.machine.invoke(preparation, 'read', undefined, {calls: 8, steps: 16, concurrency: 2, deadline: Date.now() + 10000})
  assert.match(JSON.stringify(await owner.machine.run(refused)), /resource_unavailable/)
  assert.ok(owner.machine.targets.some(target => target.id === 'second.read'))
  assert.deepEqual(await owner.machine.outcome(owner.machine.inspect(execution).outcome!), outcome)
})
