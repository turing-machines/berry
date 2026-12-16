import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Resource} from '../adapters/resource.ts'
import {Computer} from '../adapters/computer/computer.ts'
import {Extension} from '../adapters/extension.ts'
import {LocalComputerResource} from '../adapters/computer/resource.ts'
import {DockerSandboxResource} from '../adapters/sandbox/resource.ts'
import {Content} from '../runtime/memory/content.ts'
import {Workspace} from '../adapters/workspace/workspace.ts'
import {SystemClock} from '../adapters/clock/system.ts'

const clock = new SystemClock()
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

test('explicit environment selection is captured before waits and applies to direct and durable processes without changing resource identity', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-process-environment-'))
  const values = {...environment, BERRY_PRIVATE_SENTINEL: 'must-not-inherit', BERRY_PUBLIC_VALUE: 'selected'}
  const resource = new LocalComputerResource('local', values, clock, undefined, undefined, join(directory, 'owners'))
  const transient = new LocalComputerResource('transient', values, clock)
  t.after(async () => {await resource.close(); await transient.close(); await rm(directory, {recursive: true, force: true})})
  assert.equal(resource.version, new Content({implementation: 'computer-v1', resource: new Content({component: 'local',
    secrets: null, sandbox: null, owners: join(directory, 'owners'), workspace: null}, 4096).ref}, 8192).ref)
  // The launch environment is not the binding: a changed search path keeps it.
  assert.equal(new LocalComputerResource('local', {...values, PATH: '/elsewhere'}, clock, undefined, undefined, join(directory, 'owners')).version, resource.version)
  for (const method of ['start', 'own', 'transient']) {
    const names = ['BERRY_PUBLIC_VALUE']
    const launch = {command: process.execPath, args: ['-e', 'process.stdout.write(JSON.stringify({secret:!!process.env.BERRY_PRIVATE_SENTINEL,public:process.env.BERRY_PUBLIC_VALUE,added:process.env.BERRY_ADDED,special:process.env.__proto__}))'],
      cwd: directory, timeout: 10000, bytes: 4096, inheritEnvironment: names}
    const added = [{name: 'BERRY_ADDED', value: 'explicit'}, {name: '__proto__', value: 'ordinary-name'}]
    const pending = method === 'start' ? resource.start(launch, added) : (method === 'own' ? resource : transient).own('selected', launch, added)
    names.push('BERRY_PRIVATE_SENTINEL')
    added[0]!.value = 'changed-after-admission'
    const child = await pending; await child.done
    const observation = await child.read()
    assert.equal(observation.exitCode, 0, JSON.stringify({method, ...observation}))
    assert.deepEqual(JSON.parse(observation.stdout), {secret: false, public: 'selected', added: 'explicit', special: 'ordinary-name'})
  }
  const predecessor = await resource.start({command: process.execPath, args: ['-e', 'process.stdout.write(String(!!process.env.BERRY_PRIVATE_SENTINEL))'], cwd: directory, timeout: 10000, bytes: 1024})
  await predecessor.done; assert.equal((await predecessor.read()).stdout, 'true')
  await assert.rejects(resource.start({command: process.execPath, cwd: directory, timeout: 1000, bytes: 1024, inheritEnvironment: ['A', 'A']}), /distinct variable/)
})

for (const platform of ['linux', 'win32']) test(`the selected Computer's ${platform} environment owns inherited variable identity`, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-environment-scope-'))
  const resource = new LocalComputerResource('selected', {...environment, BERRY_SCOPE_VALUE: 'selected'}, clock)
  t.after(async () => {await resource.close(); await rm(directory, {recursive: true, force: true})})
  // Admission follows the selected scope; the controlled child still runs on this host.
  t.mock.getter(resource, 'platform', () => platform)
  const launch = {command: process.execPath, args: ['-e', "process.stdout.write(process.env.BERRY_SCOPE_VALUE ?? 'missing')"],
    cwd: directory, timeout: 10000, bytes: 1024, inheritEnvironment: [platform === 'win32' ? 'berry_scope_value' : 'BERRY_SCOPE_VALUE']}
  const child = await resource.start(launch)
  await child.done
  assert.equal((await child.read()).stdout, 'selected')
  const overridden = await resource.start(launch, [{name: 'berry_scope_value', value: 'override'}])
  await overridden.done
  assert.equal((await overridden.read()).stdout, platform === 'win32' ? 'override' : 'selected',
    'An explicit value replaces the selected OS variable, not a case-sensitive spelling beside it')
  const aliases = {...launch, inheritEnvironment: ['BERRY_SCOPE_VALUE', 'berry_scope_value']}
  if (platform === 'win32') await assert.rejects(resource.own('duplicate', aliases), /distinct variable/)
  else {
    const distinct = await resource.own('distinct', aliases)
    await distinct.done
    assert.equal((await distinct.read()).stdout, 'selected')
  }
})

test('computer resources pin the supplying installation, workspace and durable owner scope, never their launch environment', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-computer-resource-'))
  await mkdir(join(directory, 'other'))
  const workspace = new Workspace(directory), other = new Workspace(join(directory, 'other')), source = {...environment}
  const owner = join(directory, 'owners')
  const resource = new LocalComputerResource('local', source, clock, undefined, undefined, owner, workspace)
  t.after(async () => {await resource.close(); await workspace.close(); await other.close(); await rm(directory, {recursive: true, force: true})})
  assert.ok(resource instanceof Resource && resource instanceof Computer)
  assert.ok(!(resource instanceof Extension))
  assert.equal(resource.package, 'local'); assert.equal(resource.id, 'computer')
  assert.equal(await resource.directory('.'), workspace.root)
  await assert.rejects(resource.directory('..'), /workspace|outside/i)
  assert.ok(Object.isFrozen(resource.interfaces) && resource.interfaces.every(Object.isFrozen))
  source.CHANGED_AFTER_CONSTRUCTION = 'ignored'
  const same = new LocalComputerResource('local', environment, clock, undefined, undefined, owner, workspace)
  assert.equal(same.identity, resource.identity); assert.equal(same.version, resource.version)
  await same.close()
  const relaunched = new LocalComputerResource('local', source, clock, undefined, undefined, owner, workspace)
  assert.equal(relaunched.identity, resource.identity); assert.equal(relaunched.version, resource.version)
  await relaunched.close()
  for (const replacement of [
    new LocalComputerResource('other-installation', environment, clock, undefined, undefined, owner, workspace),
    new LocalComputerResource('local', environment, clock, undefined, undefined, join(directory, 'other-owners'), workspace),
    new LocalComputerResource('local', environment, clock, undefined, undefined, owner, other),
  ]) {
    assert.notEqual(replacement.identity, resource.identity)
    assert.notEqual(replacement.version, resource.version)
    await replacement.close()
  }
  const transient = new LocalComputerResource('transient', environment, clock)
  await assert.rejects(transient.start({command:process.execPath,cwd:directory,timeout:1000,bytes:4096,terminal:{cols:80,rows:24},orderedOutput:true}),/requires pipes/)
  await assert.rejects(transient.directory('.'), /no supplied workspace directory policy/)
  await transient.close()
})

test('closing a computer withdraws its operations while the host retains its workspace', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-computer-workspace-')), workspace = new Workspace(directory)
  const computer = new LocalComputerResource('local', environment, clock, undefined, undefined, undefined, workspace)
  t.after(async () => {await computer.close(); await workspace.close(); await rm(directory, {recursive: true, force: true})})
  assert.equal(computer.workspaceAccess, computer)
  assert.deepEqual(computer.describe().reference, computer.reference)
  await computer.close()
  await assert.rejects(computer.start({command: process.execPath, cwd: directory, timeout: 1000, bytes: 1024}), /closed/)
  await assert.rejects(computer.directory('.'), /closed/)
  assert.equal(await workspace.directory('.'), workspace.root)
})

test('sandbox resources capture one daemon and image configuration', async t => {
  const workspace = await mkdtemp(join(tmpdir(), 'berry-sandbox-resource-'))
  t.after(() => rm(workspace, {recursive: true, force: true}))
  const configuration = {image: 'sha256:' + 'a'.repeat(64), pids: 32}, source = {PATH: '/usr/bin', DOCKER_CONTEXT: 'local'}
  const resource = new DockerSandboxResource('isolation', configuration, {workspace, environment: source})
  assert.ok(resource instanceof Resource && !(resource instanceof Extension))
  assert.deepEqual(resource.interfaces, [{name: 'berry.local-process-sandbox', version: 1}])
  source.DOCKER_CONTEXT = 'replacement'; configuration.pids = 64
  assert.equal(resource.configuration.pids, 32)
  const same = new DockerSandboxResource('isolation', {...configuration, pids: 32}, {workspace, environment: {...source, DOCKER_CONTEXT: 'local'}})
  assert.equal(same.identity, resource.identity); assert.equal(same.version, resource.version)
  const replacement = new DockerSandboxResource('isolation', resource.configuration, {workspace, environment: source})
  assert.notEqual(replacement.identity, resource.identity); assert.notEqual(replacement.version, resource.version)
})
