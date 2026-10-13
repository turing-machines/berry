import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, writeFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {stringify} from 'yaml'
import {ComponentManager} from '../machine/components.ts'
import {compose} from '../composition/compose.ts'
import {HostComponents} from '../composition/components.ts'
import {TestComponent} from './fixtures/component.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {assemblyConfiguration, buildAssembly, openAssembly} from '../composition/assembly.ts'
import {reference} from '../machine/memory/memory.ts'
import {importBundle, exportBundle} from '../machine/memory/bundle.ts'
import {packageBundle} from '../machine/package.ts'
import {buildDirectory} from '../adapters/workspace/directory.ts'
import {createHash} from 'node:crypto'
import type {ComponentProfile} from '../components/profile.ts'
import type {Json} from '../machine/memory/value.ts'
import type {ComponentSnapshot} from '../machine/components.ts'
import {buildComposition} from '../native/build.ts'
import {setTimeout} from 'node:timers/promises'

const signal = () => new AbortController().signal
const network: typeof fetch = async () => {throw new Error('Unexpected network')}

test('configuration schemas refuse invalid selections before changing State', async t => {
  const machine = await compose(new MemoryStore(), [], 1)
  t.after(() => machine.close())
  const manager = new ComponentManager(machine.state!, [{id: 'device', revision: '1', capabilities: [], dependencies: [],
    configuration: {type: 'object', properties: {enabled: {type: 'boolean'}}, required: ['enabled'], additionalProperties: false}}])
  await assert.rejects(manager.select('device', 0, {package: 'device', revision: '1', enabled: true, configuration: {enabled: 'false'}}), /expected boolean/)
  assert.equal((await manager.read('device')).version, 0)
})

test('an acquired package uses retained programs, namespaced instances and the existing service owner', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-package-component-')), workspace = join(directory, 'workspace')
  await mkdir(workspace)
  const program = buildDirectory({type: 'directory', children: [{name: 'worker.mjs', value: {type: 'file', executable: false,
    blob: Buffer.from('setInterval(() => {}, 1000)').toString('base64')}}]})
  const {memory, root} = importBundle(program)
  const release = memory.put({implementation: 'component-v1', dependencies: ['computer'], services: {worker: {driver: 'process', configuration: {name: 'Worker', program: {root: reference(root), entry: 'worker.mjs'}}}},
    capabilities: {read: {profile: 'fixture.value', definition: 'original', service: 'worker'}}})
  const bytes = packageBundle(exportBundle(memory, release), {name: '@fixture/device', version: '1'})
  const source = join(directory, 'device.bundle'), declaration = join(directory, 'assembly.yaml')
  await writeFile(source, bytes)
  await writeFile(declaration, stringify({capabilities: ['machine.state.read', "machine.service.start"], packages: {"berry/local-computer": {version: "2"}}, entry: null, permissions: ['machine.state.read'],
    limits: {calls: 4, steps: 8, concurrency: 1, timeout: 10000}}))
  class ValueProfile implements ComponentProfile {
    readonly id = 'fixture.value'
    validate(value: Json) {if (typeof value !== 'string') throw new Error('Expected fixture text')}
    bind(scope: {component: string; id: string}, value: Json, _connections: unknown, _secrets: unknown, ready: () => Promise<void>) {
      const name = scope.component + '.' + scope.id
      return {value: {id: name, version: 'fixture-value-v1', tool: {definition: {name, description: 'Controlled package value'},
        execute: async () => {await ready(); return {isError: false, content: value}}}}}
    }
  }
  const assembly = await buildAssembly(declaration)
  let store = new MemoryStore()
  const open = async () => {
    const host = await new HostComponents({workspace, state: join(directory, 'state.sqlite'), environment: {}}, undefined,
      assemblyConfiguration(assembly), [], [new ValueProfile()]).open()
    const {machine} = await openAssembly(store, assembly, host, {}, network, host.code)
    return {host, machine}
  }
  let owner = await open()
  t.after(async () => {await owner.host.close(); await owner.machine.close(); await rm(directory, {recursive: true, force: true})})
  const administration = owner.host.channels(owner.machine).find(item => item.name === 'components')!
  const acquired = await administration.send({action: 'acquire', source, integrity: 'sha256:' + createHash('sha256').update(bytes).digest('hex')}, signal()) as {package: {id: string; revision: string}}
  assert.ok(!owner.machine.targets.some(item => item.id === 'first.read'))
  await assert.rejects(administration.send({id: 'invalid/name', version: 0, selection: {package: acquired.package.id,
    revision: acquired.package.revision, enabled: true, configuration: {}}}, signal()), /Tool name/)
  for (const id of ['first', 'second']) await administration.send({id, version: 0, selection: {package: acquired.package.id,
    revision: acquired.package.revision, enabled: true, configuration: {services: {worker: {command: process.execPath}}, connections: {}}}}, signal())
  assert.ok(!owner.machine.targets.some(item => item.id === 'first.read'), 'A selection does not change the current host graph')
  await owner.host.close()
  const records = await Array.fromAsync(store.read())
  await owner.machine.close()
  store = new MemoryStore(records)
  owner = await open()
  assert.ok(owner.machine.targets.some(item => item.id === 'first.read'), JSON.stringify((await owner.host.inspect())))
  assert.ok(owner.machine.targets.some(item => item.id === 'second.read'))
  const bundles = ['reader', 'auditor'].map(name => buildComposition([{path: name + '.md', content:
    `---\nname: ${name}\ndescription: Read an explicitly authorized component\nlanguage: javascript\ntools: [first.read]\n---\nexport default (input, tools) => tools["first.read"](input)`}], name, [], ['first.read']))
  await assert.rejects(owner.machine.prepare(bundles[0]!, ['first.read']), /exceeds the machine grant/)
  const permissions = owner.host.channels(owner.machine).find(item => item.name === 'components')!
  const before = await permissions.read(signal()) as ComponentSnapshot
  await assert.rejects(permissions.send({action: 'permissions', version: before.permissions.selected.version,
    permissions: ['unknown.operation']}, signal()), /unknown capability/)
  const desired = [...before.permissions.selected.permissions, 'first.read']
  let admittedServices: {id: string; binding: string}[] = []
  const deadline = performance.now() + 10000
  while (admittedServices.length < 2) {
    assert.ok(performance.now() < deadline, 'Both owned service acquisitions must become observable')
    admittedServices = (await owner.machine.state!.get('machine.services', 'entries')).value as typeof admittedServices ?? []
    if (admittedServices.length < 2) await setTimeout(10)
  }
  const admitted = admittedServices.map(({id, binding}) => ({id, binding})).sort((a, b) => a.id.localeCompare(b.id))
  assert.equal(admitted.length, 2)
  await permissions.send({action: 'permissions', version: before.permissions.selected.version, permissions: desired}, signal())
  await assert.rejects(permissions.send({action: 'permissions', version: before.permissions.selected.version, permissions: []}, signal()), /version conflict/)
  const livePreparation = await owner.machine.prepare(bundles[0]!, ['first.read'])
  await owner.host.close()
  const authorized = await Array.fromAsync(store.read())
  await owner.machine.close()
  store = new MemoryStore(authorized)
  owner = await open()
  assert.ok((await owner.host.permissions(owner.machine)).includes('first.read'))
  assert.equal(await owner.machine.prepare(bundles[0]!, ['first.read']), livePreparation, 'Reopening preserves the preparation already admitted under the live grant')
  const roots: string[] = []
  for (const [index, name] of ['reader', 'auditor'].entries()) {
    const root = await owner.machine.prepare(bundles[index]!, ['first.read'])
    await owner.machine.selectInstallation(name, 0, root)
    roots.push(root)
    const execution = await owner.machine.invoke(root, name, {}, {calls: 4, steps: 12, concurrency: 1, deadline: Date.now() + 10000})
    assert.match(JSON.stringify(await owner.machine.run(execution)), /original/)
  }
  assert.notEqual(roots[0], roots[1], 'Independent agents use the same authorized component')
  const resources = owner.host.channels(owner.machine).filter(item => item.name.startsWith('component-'))
  assert.equal(resources.length, 2)
  assert.ok(resources.every(item => /^[a-z][a-z0-9-]{0,63}$/.test(item.name)))
  for (const resource of resources) {
    assert.equal(resource.open, undefined, 'Observation does not own service acquisition')
    const deadline = performance.now() + 10000
    let observed: {id: string; services: {service: string | null; observation: {state: string} | null}[]}
    do {
      assert.ok(performance.now() < deadline, 'The owned service must become ready')
      observed = await resource.read(signal()) as typeof observed
      if (observed.services[0]!.observation?.state !== 'running') await setTimeout(10)
    } while (observed.services[0]!.observation?.state !== 'running')
    assert.ok(observed.services[0]!.service, JSON.stringify(observed))
    assert.equal(observed.services[0]!.observation!.state, 'running')
  }
  const hostView = await owner.host.channels(owner.machine).find(item => item.name === 'components')!.read(signal())
  assert.match(JSON.stringify(hostView), /first:worker/)
  assert.match(JSON.stringify(hostView), /second:worker/)
  const restored = (await owner.machine.state!.get('machine.services', 'entries')).value as {id: string; binding: string}[]
  assert.deepEqual(restored.map(({id, binding}) => ({id, binding})).sort((a, b) => a.id.localeCompare(b.id)), admitted,
    'Reopening after a grant change must reuse both original service identities and their narrower driver authority')
})

test('component selection preserves removals and exact revisions across distribution changes with CAS', async t => {
  const machine = await compose(new MemoryStore(), [], 1)
  t.after(() => machine.close())
  const first = {id: 'device', revision: '1', dependencies: [], capabilities: ['use_device']}
  const second = {...first, revision: '2'}
  const manager = new ComponentManager(machine.state!, [first, second])
  await manager.initialize([{id: first.id, selection: {package: first.id, revision: first.revision, enabled: true}}])
  const original = await manager.read('device')
  await manager.initialize([{id: second.id, selection: {package: second.id, revision: second.revision, enabled: true}}])
  assert.deepEqual(await manager.read('device'), original)
  const updated = await manager.select('device', original.version, {package: 'device', revision: '2', enabled: true})
  await assert.rejects(manager.select('device', original.version, null), /version conflict/)
  const missing = new ComponentManager(machine.state!, [first])
  assert.match((await missing.plan()).get('device')!.reason!, /revision is unavailable/)
  await manager.select('device', updated.version, null)
  await manager.initialize([{id: second.id, selection: {package: second.id, revision: second.revision, enabled: true}}])
  assert.equal((await manager.read('device')).selection, null)
  assert.equal((await manager.plan()).get('device')!.available, false)
})

test('removed preinstalled components never activate on reopening and independent accepted agents still work', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-installed-components-'))
  const workspace = join(directory, 'workspace')
  await mkdir(workspace)
  t.after(() => rm(directory, {recursive: true, force: true}))
  const declaration = join(directory, 'assembly.yaml')
  await writeFile(declaration, stringify({capabilities: ["computer.exec", "computer.write_stdin", "machine.service.start", 'use_device'],
    packages: {"berry/local-computer": {version: "2"}, "berry/openrouter": {version: "2"}, "device": {version: "1"},'example/text-report':{version:'1',source:resolve('examples/text-report/package.yaml')}},
    entry: 'example/text-report', permissions: [],
    limits: {calls: 4, steps: 8, concurrency: 1, timeout: 10000}}))
  const bytes = await buildAssembly(declaration)
  let opens = 0, closes = 0
  let store = new MemoryStore()
  const open = async () => {
    const host = await new HostComponents({workspace, state: join(directory, 'state.sqlite'), environment: {}}, undefined, assemblyConfiguration(bytes), [
      {targets: ['use_device'], component: new TestComponent('device', [], () => {
        opens++
        return {value: {bindings: [{id: 'use_device', version: '1', tool: {
          definition: {name: 'use_device', description: 'Controlled device'}, execute: async () => ({isError: false, content: 'ready'}),
        }}]}, close: async () => {closes++}}
      })},
    ]).open()
    const result = await openAssembly(store, bytes, host, {}, network, host.code)
    return {host, ...result}
  }
  let owner = await open()
  t.after(async () => {await owner.host.close(); await owner.machine.close()})
  assert.equal(opens, 1, 'No speculative machine activates a component')
  const resource = owner.host.channels(owner.machine).find(resource => resource.name === 'components')!
  const manager = new ComponentManager(owner.machine.state!, [])
  for (const id of ['device', 'computer', 'openrouter']) {
    const selected = await manager.read(id)
    assert.equal(selected.selection!.enabled, true)
    const receipt = await resource.send({id, version: selected.version, selection: null}, signal())
    assert.match(JSON.stringify(receipt), /next-host-open/)
  }
  assert.ok(owner.machine.targets.some(item => item.id === 'use_device'), 'Accepted live bindings are not silently replaced')
  const records = await Array.fromAsync(store.read())
  await owner.host.close(); await owner.machine.close()
  store = new MemoryStore(records)
  owner = await open()
  assert.equal(opens, 1)
  assert.equal(closes, 1)
  assert.ok(!(await owner.host.inspect()).host.some(item => ['computer', 'computer-driver', 'commands', 'device'].includes(item.id)))
  assert.ok(!owner.machine.targets.some(item => ["computer.exec", "computer.write_stdin", "machine.service.start", 'use_device'].includes(item.id)))
  assert.ok(!owner.host.activeProviders(owner.machine).some(provider => provider.id === 'openrouter'))
  const call = await owner.machine.start(owner.assembly.entry!.target, 'Still useful', owner.assembly.entry!.permissions, {calls: 4, steps: 8, concurrency: 1, deadline: Date.now() + 10000})
  assert.deepEqual(await owner.machine.run(call), {status: 'completed', content: 'Words: 2'})
})

test('dependency disablement blocks only dependent installations and keeps its retained selection', async t => {
  const machine = await compose(new MemoryStore(), [], 1)
  t.after(() => machine.close())
  const packages = [
    {id: 'computer', revision: '1', dependencies: [], capabilities: ["computer.exec"]},
    {id: 'local-inference', revision: '1', dependencies: ['computer'], capabilities: ['transcribe']},
    {id: 'remote-inference', revision: '1', dependencies: [], capabilities: ['generate']},
  ]
  const manager = new ComponentManager(machine.state!, packages)
  await manager.initialize(packages.map(item => ({id: item.id, selection: {package: item.id, revision: item.revision, enabled: true}})))
  const computer = await manager.read('computer')
  await manager.select('computer', computer.version, {package: 'computer', revision: '1', enabled: false})
  const plan = await manager.plan()
  assert.match(plan.get('local-inference')!.reason!, /Required component.*computer/)
  assert.equal(plan.get('remote-inference')!.available, true)
  assert.equal(plan.get('local-inference')!.record.selection!.enabled, true)
})
