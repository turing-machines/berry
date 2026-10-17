import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {mkdtemp, mkdir, readFile, rm, writeFile, stat} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DockerSandboxComponent} from '../components/sandbox/component.ts'
import {DockerSandboxResource} from '../components/sandbox/resource.ts'
import {SandboxUncertain} from '../components/sandbox/contract.ts'
import {DockerClient} from '../adapters/docker/client.ts'
import {LocalComputerResource} from '../components/computer/resource.ts'
import {Processes} from '../components/computer/processes.ts'
import {Workspace} from '../adapters/workspace/workspace.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {SecretVault} from './fixtures/secrets.ts'
import {ComponentScope} from '../machine/component.ts'
import {TestComponent} from './fixtures/component.ts'
import {LocalComputerComponent} from '../components/computer/component.ts'
import {address} from '../machine/memory/value.ts'
import {realpath} from 'node:fs/promises'

test('sandbox configuration refuses mutable images and unsupported quotas before host effects', async () => {
  assert.throws(() => new DockerSandboxComponent({environment: {}, workspace: {root: '.'}}, {id: 'sandbox', version: 0, selection: {package: DockerSandboxComponent.package, enabled: true, dependencies: {}, configuration: {image: 'node:latest'}}}), /immutable/)
  assert.throws(() => new DockerSandboxComponent({environment: {}, workspace: {root: '.'}}, {id: 'sandbox', version: 0, selection: {package: DockerSandboxComponent.package, enabled: true, dependencies: {}, configuration: {image: 'sha256:' + 'a'.repeat(64), cpus: 0}}}), /cpus/)
})

test('sandbox identity and host admission share normalization without changing accepted identities', async t => {
  const workspace = await mkdtemp(join(tmpdir(), 'berry-sandbox-identity-'))
  t.after(() => rm(workspace, {recursive: true, force: true}))
  const input = {image: 'sha256:' + 'a'.repeat(64), cpus: 0.5}
  const expected = {image: input.image, memoryMB: 512, cpus: 0.5, pids: 64, temporaryMB: 64, fileMB: 64, processes: 4}
  const host = {clock: new SystemClock(), environment: {}, sandbox: input}
  const boundary = new DockerSandboxComponent({...host, workspace: {root: workspace}}, {id: 'sandbox', version: 1,
    selection: {package: DockerSandboxComponent.package, enabled: true, dependencies: {}, configuration: expected}})
  const identity = address({component: 'sandbox', configuration: expected, workspace: await realpath(workspace), docker: {}})
  assert.deepEqual(boundary.resource.configuration, expected)
  assert.equal(boundary.resource.identity, identity)
  assert.equal(boundary.resource.version, address({implementation: 'docker-sandbox-v3', resource: identity}))
  assert.equal(boundary.resource.predecessor, address({implementation: 'docker-sandbox-v2',
    resource: address({component: 'sandbox', configuration: expected, workspace: await realpath(workspace), environment: {}})}))
  const installation = {id: 'computer', version: 1, selection: {package: LocalComputerComponent.package, enabled: true, dependencies: {}, configuration: {}}}
  const supplier = new TestComponent('sandbox', [], () => ({value: {resources: [boundary.resource]}}))
  const dependencies = new Map([['docker-process-sandbox-v1', supplier]])
  const activate = async (selected: ConstructorParameters<typeof LocalComputerComponent>[0]) => {
    const scope = new ComponentScope([new LocalComputerComponent(selected, installation, dependencies)])
    t.after(() => scope.close())
    await scope.open()
  }
  await activate(host)
  await assert.rejects(activate({...host, sandbox: {...input, pids: 32}}), /must retain/)
  input.cpus = 1
  assert.equal(boundary.resource.configuration.cpus, 0.5, 'The accepted boundary does not alias caller-owned settings')
  await assert.rejects(activate(host), /must retain/)
})

// Explicit local infrastructure witness, never downloads images or changes an
// existing machine. The ordinary suite does not require a Docker daemon.
test('Docker enforces isolation, shared files, quotas, secret custody and owned-container cleanup', {skip: !process.env.BERRY_TEST_SANDBOX_IMAGE, timeout: 120000}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-sandbox-')), path = join(root, 'workspace')
  await mkdir(path)
  await writeFile(join(root, 'host-private'), 'host-only')
  const environment = Object.fromEntries(['PATH', 'HOME', 'DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG', 'SystemRoot', 'USERPROFILE']
    .flatMap(name => process.env[name] ? [[name, process.env[name]!]] : []))
  const component = new DockerSandboxComponent({environment, workspace: {root: path}}, {id: 'sandbox', version: 0, selection: {package: DockerSandboxComponent.package, enabled: true, dependencies: {}, configuration: {image: process.env.BERRY_TEST_SANDBOX_IMAGE!, memoryMB: 128, cpus: 0.5, pids: 32, temporaryMB: 8, fileMB: 2, processes: 1}}})
  await component.start()
  const sandbox = component.resource
  const names: string[] = [], prepare = sandbox.prepare.bind(sandbox)
  sandbox.prepare = async (...args) => {const result = await prepare(...args); names.push(result.launch.args.at(-1)!); return result}
  const vault = new SecretVault(join(root, 'custody'))
  await vault.set('FIXTURE', 'private-sandbox-fixture', ['process'])
  const clock = new SystemClock(), workspace = new Workspace(path), computer = new LocalComputerResource('computer', {}, clock, vault, sandbox)
  const processes = new Processes(workspace, clock, computer)
  t.after(async () => {await processes.close(); await workspace.close(); await rm(root, {recursive: true, force: true})})
  const call = {id: 'isolated-command', signal: new AbortController().signal}
  const result = await processes.exec({command: 'node', args: ['-e', `
    const fs=require('fs'); const os=require('os');
    let readonly=false; try {fs.writeFileSync('/root-file','blocked')} catch {readonly=true}
    fs.writeFileSync('shared','written inside sandbox');
    console.log(JSON.stringify({private:fs.existsSync(${JSON.stringify(join(root, 'host-private'))}), readonly,
      interfaces:Object.keys(os.networkInterfaces()), memory:fs.readFileSync('/sys/fs/cgroup/memory.max','utf8').trim(),
      pids:fs.readFileSync('/sys/fs/cgroup/pids.max','utf8').trim(), cpu:fs.readFileSync('/sys/fs/cgroup/cpu.max','utf8').trim(),
      token:process.env.TOKEN, dockerHost:process.env.DOCKER_HOST}));
  `], environment: [{name: 'TOKEN', secret: 'FIXTURE'}, {name: 'DOCKER_HOST', value: 'must-not-configure-the-host-client'}]}, call)
  assert.equal(result.isError, false)
  const output = result.content as {stdout: string; stderr: string; exitCode: number}
  assert.equal(output.exitCode, 0, output.stderr)
  const observed = JSON.parse(output.stdout)
  assert.equal(observed.private, false)
  assert.equal(observed.readonly, true)
  assert.deepEqual(observed.interfaces, ['lo'])
  assert.equal(observed.memory, String(128 * 1048576))
  assert.equal(observed.pids, '32')
  const [quota, period] = observed.cpu.split(' ').map(Number)
  assert.equal(quota / period, 0.5)
  assert.equal(observed.token, '[secret withheld]')
  assert.equal(observed.dockerHost, 'must-not-configure-the-host-client')
  assert.equal(await readFile(join(path, 'shared'), 'utf8'), 'written inside sandbox')
  const large = await processes.exec({command: 'node', args: ['-e', 'require("fs").writeFileSync("too-large",Buffer.alloc(3*1048576))']}, {...call, id: 'file-quota'})
  assert.notEqual((large.content as {exitCode: number}).exitCode, 0)
  assert.ok((await stat(join(path, 'too-large'))).size <= 2 * 1048576)
  const waiting = await processes.exec({command: 'node', args: ['-e', 'setInterval(()=>{},1000)'], timeout: 1000, yield_time_ms: 0}, {...call, id: 'deadline'})
  assert.equal(waiting.isError, false)
  const denied = await processes.exec({command: 'node', args: ['-e', 'process.exit(0)']}, {...call, id: 'capacity'})
  assert.equal(denied.isError, true)
  await processes.close()
  const run = promisify(execFile)
  for (const name of names) await assert.rejects(run('docker', ['container', 'inspect', name], {env: environment, timeout: 10000}), /No such/)
})


test('sandbox cleanup uses the acknowledged object ID and retains an uncertain reservation', async t => {
  const workspace = await mkdtemp(join(tmpdir(), 'berry-sandbox-cleanup-'))
  t.after(() => rm(workspace, {recursive: true, force: true}))
  const id = 'b'.repeat(64), calls: string[][] = []
  t.mock.method(DockerClient.prototype, 'run', async (args: readonly string[]) => {
    calls.push([...args])
    if (args[0] === 'create') return id + '\n'
    if (args[0] === 'container' && args[1] === 'rm') {
      assert.equal(args.at(-1), id)
      throw new Error('Controlled missing cleanup acknowledgement')
    }
    throw new Error('Unexpected Docker operation')
  })
  const resource = new DockerSandboxResource('sandbox', {image: 'sha256:' + 'a'.repeat(64), processes: 1}, {workspace, environment: {}, endpoint: 'unix:///controlled.sock'})
  const prepared = await resource.prepare({command: 'node', cwd: workspace, timeout: 1000, bytes: 1024}, {})
  assert.equal(prepared.launch.args.at(-1), id, 'Start cannot adopt a reused container name')
  let failure: unknown
  await assert.rejects(prepared.close(), error => {failure = error; return error instanceof SandboxUncertain})
  await assert.rejects(prepared.close(), error => error === failure)
  assert.equal(calls.filter(args => args[1] === 'rm').length, 1, 'Close retains its original unconfirmed result')
  assert.throws(() => resource.reserve(), /capacity/)
})

test('missing sandbox creation identity never becomes a name-based cleanup or free capacity', async t => {
  const workspace = await mkdtemp(join(tmpdir(), 'berry-sandbox-create-'))
  t.after(() => rm(workspace, {recursive: true, force: true}))
  const calls: string[][] = []
  t.mock.method(DockerClient.prototype, 'run', async (args: readonly string[]) => {
    calls.push([...args])
    if (args[0] === 'create') return 'missing exact identity'
    assert.fail('An uncertain creation cannot be adopted, started or removed by name')
  })
  const resource = new DockerSandboxResource('sandbox', {image: 'sha256:' + 'a'.repeat(64), processes: 1}, {workspace, environment: {}, endpoint: 'unix:///controlled.sock'})
  await assert.rejects(resource.prepare({command: 'node', cwd: workspace, timeout: 1000, bytes: 1024}, {}), SandboxUncertain)
  assert.equal(calls.length, 1)
  assert.throws(() => resource.reserve(), /capacity/)
})

test('confirmed sandbox cleanup releases its reservation once for concurrent closers', async t => {
  const workspace = await mkdtemp(join(tmpdir(), 'berry-sandbox-release-'))
  t.after(() => rm(workspace, {recursive: true, force: true}))
  let removals = 0
  t.mock.method(DockerClient.prototype, 'run', async (args: readonly string[]) => {
    if (args[0] === 'create') return 'c'.repeat(64)
    if (args[0] === 'container' && args[1] === 'rm') {removals++; return ''}
    throw new Error('Unexpected Docker operation')
  })
  const resource = new DockerSandboxResource('sandbox', {image: 'sha256:' + 'a'.repeat(64), processes: 1}, {workspace, environment: {}, endpoint: 'unix:///controlled.sock'})
  const prepared = await resource.prepare({command: 'node', cwd: workspace, timeout: 1000, bytes: 1024}, {})
  await Promise.all([prepared.close(), prepared.close()])
  assert.equal(removals, 1)
  const release = resource.reserve()
  assert.throws(() => resource.reserve(), /capacity/)
  release()
})
