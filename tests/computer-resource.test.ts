import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Resource} from '../machine/resource.ts'
import {ProcessResource} from '../machine/computer.ts'
import {TestComponent} from './fixtures/component.ts'
import {Component, ComponentScope} from '../machine/component.ts'
import {LocalComputerResource} from '../components/computer/resource.ts'
import {LocalComputerComponent} from '../components/computer/component.ts'
import {DockerSandboxResource} from '../components/sandbox/resource.ts'
import {DockerSandboxComponent} from '../components/sandbox/component.ts'
import {address} from '../machine/memory/value.ts'
import {Workspace} from '../adapters/workspace/workspace.ts'
import {SystemClock} from '../adapters/clock/system.ts'

const clock = new SystemClock()

test('process execution identity remains captured when a borrower tries to replace its version', async () => {
  const computer = new LocalComputerResource('computer', {}, clock)
  const version = computer.version
  assert.equal(Reflect.set(computer, 'version', 'replacement'), false)
  assert.equal(computer.version, version)
  await computer.close()
})
const environment = Object.fromEntries(['PATH', 'SystemRoot', 'TEMP', 'TMP'].flatMap(name => process.env[name] ? [[name, process.env[name]!]] : []))

test('Windows host cleanup survives an empty or replaced child environment without lending private host variables', {skip: process.platform !== 'win32'}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-host-cleanup-'))
  const resource = new LocalComputerResource('local', {systemroot: environment.SystemRoot!, PRIVATE_HOST_VALUE: 'not-for-child'}, clock)
  t.after(async () => {await resource.close(); await rm(directory, {recursive: true, force: true})})
  for (const replacement of [undefined, 'C:\\not-the-host-root']) {
    const child = await resource.start({command: replacement ? join(environment.SystemRoot!, 'System32', 'cmd.exe') : process.execPath,
      args: replacement ? ['/d', '/c', 'echo %SystemRoot%&set /p hold=']
        : ['-e', 'process.stdout.write(JSON.stringify({root:process.env.SystemRoot??null,private:process.env.PRIVATE_HOST_VALUE??null}));process.stdin.resume()'],
      cwd: directory, timeout: 15000, bytes: 4096, inheritEnvironment: []},
    replacement ? [{name: 'SystemRoot', value: replacement}] : [])
    try {
      await child.ready
      const observation = await child.observe(0, 5000, AbortSignal.timeout(10000))
      // Node's Windows spawn supplies mandatory OS variables even for env:{}.
      if (replacement) assert.equal(observation.stdout.trim(), replacement)
      else assert.deepEqual(JSON.parse(observation.stdout), {root: environment.SystemRoot, private: null})
    } finally {await child.stop(); await child.done}
    assert.equal(child.cleanupFailure, undefined)
    assert.equal((await child.read()).state, 'exited')
  }
})

test('explicit environment selection is captured before waits and applies to direct and durable processes without changing predecessor identity', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-process-environment-'))
  const values = {...environment, BERRY_PRIVATE_SENTINEL: 'must-not-inherit', BERRY_PUBLIC_VALUE: 'selected'}
  const resource = new LocalComputerResource('local', values, clock, undefined, undefined, join(directory, 'owners'))
  t.after(async () => {await resource.close(); await rm(directory, {recursive: true, force: true})})
  assert.equal(resource.version, address({implementation: 'computer-v3', resource: address({component: 'local', environment: values,
    secrets: null, sandbox: null, owners: join(directory, 'owners'), workspace: null})}))
  for (const durable of [false, true]) {
    const names = ['BERRY_PUBLIC_VALUE']
    const launch = {command: process.execPath, args: ['-e', 'process.stdout.write(JSON.stringify({secret:!!process.env.BERRY_PRIVATE_SENTINEL,public:process.env.BERRY_PUBLIC_VALUE,added:process.env.BERRY_ADDED}))'],
      cwd: directory, timeout: 10000, bytes: 4096, inheritEnvironment: names}
    const pending = durable ? resource.own('selected', launch, [{name: 'BERRY_ADDED', value: 'explicit'}]) : resource.start(launch, [{name: 'BERRY_ADDED', value: 'explicit'}])
    names.push('BERRY_PRIVATE_SENTINEL')
    const child = await pending; await child.done
    assert.deepEqual(JSON.parse((await child.read()).stdout), {secret: false, public: 'selected', added: 'explicit'})
  }
  const predecessor = await resource.start({command: process.execPath, args: ['-e', 'process.stdout.write(String(!!process.env.BERRY_PRIVATE_SENTINEL))'], cwd: directory, timeout: 10000, bytes: 1024})
  await predecessor.done; assert.equal((await predecessor.read()).stdout, 'true')
  await assert.rejects(resource.start({command: process.execPath, cwd: directory, timeout: 1000, bytes: 1024, inheritEnvironment: ['A', 'A']}), /distinct variable/)
})

test('sandbox normalization preserves accepted identity and the computer host ceiling', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-sandbox-contract-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const image = 'sha256:' + 'a'.repeat(64)
  const configuration = {memoryMB: 512, cpus: 1, pids: 64, temporaryMB: 64, fileMB: 64, processes: 4, image}
  const sandbox = new DockerSandboxComponent({environment: {}, workspace: {root: directory}},
    {id: 'sandbox', version: 1, selection: {package: DockerSandboxComponent.package, enabled: true, dependencies: {}, configuration: {image}}})
  const supplier = new TestComponent('sandbox', [], () => ({value: {resources: [sandbox.resource]}}))
  const dependencies = new Map([['docker-process-sandbox-v1', supplier]])
  const resource = sandbox.resource
  assert.deepEqual(resource.configuration, configuration)
  assert.equal(resource.identity, address({component: 'sandbox', configuration, workspace: directory, environment: {}}))
  assert.equal(resource.version, address({implementation: 'docker-sandbox-v2', resource: resource.identity}))
  const installed = {id: 'computer', version: 0, selection: null}
  const activate = async (required: typeof configuration | {image: string}, selected = dependencies) => {
    const scope = new ComponentScope([new LocalComputerComponent({environment: {}, clock, sandbox: required}, installed, selected)])
    t.after(() => scope.close())
    await scope.open()
  }
  for (const required of [{image}, configuration]) await activate(required)
  await assert.rejects(activate({...configuration, processes: 1}), /retain the sandbox constraints/)
  await assert.rejects(activate({image}, new Map()), /retain the sandbox constraints/)
})

test('computer resources pin the supplying installation, execution environment, workspace and durable owner scope', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-computer-resource-'))
  await mkdir(join(directory, 'other'))
  const workspace = new Workspace(directory), other = new Workspace(join(directory, 'other')), source = {...environment}
  const owner = join(directory, 'owners')
  const resource = new LocalComputerResource('local', source, clock, undefined, undefined, owner, workspace)
  t.after(async () => {await resource.close(); await workspace.close(); await other.close(); await rm(directory, {recursive: true, force: true})})
  assert.ok(resource instanceof Resource && resource instanceof ProcessResource)
  assert.ok(!(resource instanceof Component))
  assert.equal(resource.component, 'local'); assert.equal(resource.id, 'computer')
  assert.equal(await resource.directory('.'), workspace.root)
  await assert.rejects(resource.directory('..'), /workspace|outside/i)
  assert.deepEqual(resource.interfaces.map(item => item.name), ['berry.process', 'berry.process.environment', 'berry.process.ordered-output', 'berry.durable-local-process', 'berry.workspace', 'berry.workspace.text', 'berry.workspace.select'])
  assert.ok(Object.isFrozen(resource.interfaces) && resource.interfaces.every(Object.isFrozen))
  source.CHANGED_AFTER_CONSTRUCTION = 'ignored'
  const same = new LocalComputerResource('local', environment, clock, undefined, undefined, owner, workspace)
  assert.equal(same.identity, resource.identity); assert.equal(same.version, resource.version)
  await same.close()
  for (const replacement of [
    new LocalComputerResource('other-installation', environment, clock, undefined, undefined, owner, workspace),
    new LocalComputerResource('local', source, clock, undefined, undefined, owner, workspace),
    new LocalComputerResource('local', environment, clock, undefined, undefined, join(directory, 'other-owners'), workspace),
    new LocalComputerResource('local', environment, clock, undefined, undefined, owner, other),
  ]) {
    assert.notEqual(replacement.identity, resource.identity)
    assert.notEqual(replacement.version, resource.version)
    await replacement.close()
  }
  const transient = new LocalComputerResource('transient', environment, clock)
  assert.deepEqual(transient.interfaces, [{name: 'berry.process', version: 1}, {name: 'berry.process.environment', version: 1}, {name:'berry.process.ordered-output',version:1}])
  await assert.rejects(transient.start({command:process.execPath,cwd:directory,timeout:1000,bytes:4096,terminal:{cols:80,rows:24},orderedOutput:true}),/requires pipes/)
  await assert.rejects(transient.directory('.'), /no supplied workspace directory policy/)
  await transient.close()
})

test('a component publishes its actual computer and closing it releases commands without closing the shared workspace', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-computer-component-')), workspace = new Workspace(directory)
  const component = new LocalComputerComponent({workspace, state: join(directory, 'state'), environment, clock},
    {id: 'local', version: 1, selection: {package: LocalComputerComponent.package, enabled: true, dependencies: {}, configuration: {}}})
  const scope = new ComponentScope([component])
  t.after(async () => {await scope.close(); await workspace.close(); await rm(directory, {recursive: true, force: true})})
  await scope.open()
  const contribution = scope.get(component), resource = contribution.resources![0] as LocalComputerResource
  assert.ok(resource instanceof LocalComputerResource)
  const binding = contribution.bindings!.find(binding => binding.id === 'local.exec')!
  assert.ok(contribution.bindings!.every(binding => binding.id.startsWith('local.')), 'The installation owns every public name')
  assert.ok('tool' in binding)
  const tool = binding.tool
  const result = await tool.execute({command: process.execPath, args: ['-e', "process.stdout.write('OWNED'); process.stdin.on('data', () => process.exit(0))"], yield_time_ms: 100, timeout: 10000},
    {id: 'resource-command', signal: AbortSignal.timeout(15000)})
  assert.equal(result.isError, false, JSON.stringify(result.content))
  const receipt = result.content as {session_id: string}
  const observed = await resource.commands!.write({session_id: receipt.session_id, chars: 'finish', yield_time_ms: 1000}, {id: 'resource-input', signal: AbortSignal.timeout(10000)})
  assert.equal(observed.isError, false, JSON.stringify(observed.content))
  assert.match(JSON.stringify(observed.content), /OWNED/)
  await scope.close()
  await assert.rejects(resource.start({command: process.execPath, cwd: directory, timeout: 1000, bytes: 1024}), /closed/)
  await assert.rejects(resource.directory('.'), /closed/)
  assert.equal(await workspace.directory('.'), workspace.root, 'The host workspace is borrowed by the installed computer')
})

test('sandbox resources capture one daemon scope and keep capacity with the concrete owner', async t => {
  const workspace = await mkdtemp(join(tmpdir(), 'berry-sandbox-resource-'))
  t.after(() => rm(workspace, {recursive: true, force: true}))
  const configuration = {image: 'sha256:' + 'a'.repeat(64), processes: 1}, source = {PATH: '/usr/bin', DOCKER_CONTEXT: 'local'}
  const resource = new DockerSandboxResource('isolation', configuration, {workspace, environment: source})
  assert.ok(resource instanceof Resource && !(resource instanceof Component))
  assert.deepEqual(resource.interfaces, [{name: 'berry.local-process-sandbox', version: 1}])
  source.DOCKER_CONTEXT = 'replacement'; configuration.processes = 8
  assert.equal(resource.configuration.processes, 1)
  const same = new DockerSandboxResource('isolation', {...configuration, processes: 1}, {workspace, environment: {...source, DOCKER_CONTEXT: 'local'}})
  assert.equal(same.identity, resource.identity); assert.equal(same.version, resource.version)
  const replacement = new DockerSandboxResource('isolation', resource.configuration, {workspace, environment: source})
  assert.notEqual(replacement.identity, resource.identity); assert.notEqual(replacement.version, resource.version)
  const release = resource.reserve()
  assert.throws(() => resource.reserve(), /capacity/)
  release(); release()
  resource.inherit(1)
  assert.throws(() => resource.reserve(), /capacity/)
  resource.inherit(0)
  resource.reserve()()
  assert.throws(() => resource.inherit(-1), /Invalid/)
})


test('computer releases sandbox capacity only after proving admission created no owner', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-computer-admission-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const sandbox = new DockerSandboxResource('sandbox', {image: 'sha256:' + 'a'.repeat(64), processes: 1}, {workspace: directory, environment: {}})
  const computer = new LocalComputerResource('computer', environment, clock,
    {version: 'unavailable-custody', use: async () => {throw new Error('Controlled missing credential')}}, sandbox, join(directory, 'owners'))
  t.after(() => computer.close())
  await assert.rejects(computer.own('refused-owner', {command: 'node', cwd: directory, timeout: 1000, bytes: 1024},
    [{name: 'TOKEN', secret: 'MISSING'}]), /Controlled missing credential/)
  const release = sandbox.reserve()
  assert.throws(() => sandbox.reserve(), /capacity/)
  release()
})
