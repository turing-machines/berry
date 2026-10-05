import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DockerClient, DockerFailure} from '../adapters/docker/client.ts'
import {ContainerServiceDriver} from '../components/container/driver.ts'
import {ComponentAccess} from '../composition/component-access.ts'
import {compose} from '../composition/compose.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {SecretVault} from './fixtures/secrets.ts'
import {Services, ServiceUncertain} from '../machine/services.ts'
import {address, type Json} from '../machine/memory/value.ts'
import {Resource} from '../machine/resource.ts'
import {Component} from '../machine/component.ts'

class ControlledDocker extends DockerClient {
  created = 0
  started = 0
  pulled = 0
  removed = 0
  inspected = 0
  service = ''
  configuration = ''
  readonly container = 'c'.repeat(64)
  missingStartReply = true
  missingRemoveReply = false
  objectAbsent = false
  constructor(environment: Readonly<Record<string, string>> = {}) {super(environment)}
  override async local() {}
  override async run(args: readonly string[], signal?: AbortSignal): Promise<string> {
    if (args[0] === 'info') return JSON.stringify({OSType: 'linux', MemoryLimit: true, PidsLimit: true, CpuCfsQuota: true})
    if (args[0] === 'image' && args[1] === 'inspect') {
      if (!this.pulled) throw new DockerFailure('image', '1', 'No such image: fixture')
      return '"sha256:' + 'a'.repeat(64) + '"'
    }
    if (args[0] === 'image' && args[1] === 'pull') {this.pulled++; return ''}
    if (args[1] === 'create') {
      this.created++
      this.service = args.find(arg => arg.startsWith('berry.service='))!.slice('berry.service='.length)
      this.configuration = args.find(arg => arg.startsWith('berry.configuration='))!.slice('berry.configuration='.length)
      return this.container
    }
    if (args[1] === 'start') {this.started++; if (this.missingStartReply) throw new DockerFailure('start', '1', 'Lost acknowledgement'); return ''}
    if (args[1] === 'inspect') {
      this.inspected++
      assert.equal(args[2], this.container, 'Observation uses the recorded ID, not the name')
      if (this.removed || this.objectAbsent) throw new DockerFailure('inspect', '1', 'No such container: fixture')
      return JSON.stringify({id: this.container, image: 'sha256:' + 'a'.repeat(64), state: 'running', running: true, exitCode: 0,
        service: this.service, configuration: this.configuration})
    }
    if (args[1] === 'wait') return new Promise((_, reject) => {
      if (signal?.aborted) reject(signal.reason)
      else signal?.addEventListener('abort', () => reject(signal.reason), {once: true})
    })
    if (args[1] === 'rm') {assert.equal(args[3], this.container); this.removed++; if (this.missingRemoveReply) throw new DockerFailure('rm', '1', 'Lost acknowledgement'); return ''}
    throw new Error('Unexpected Docker operation: ' + args.join(' '))
  }
}

test('container recovery retains exact ownership after a missing start acknowledgement and never recreates it', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-container-contract-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const docker = new ControlledDocker(), vault = new SecretVault(join(directory, 'custody')), clock = new SystemClock()
  const storage = new MemoryStore(), machine = await compose(storage, [], 1)
  const driver = new ContainerServiceDriver('container', docker, new ComponentAccess(machine, clock, 'container').state, vault, machine.id)
  const services = new Services(machine.state!, [driver])
  const config = {image: 'example.com/stack@sha256:' + 'a'.repeat(64)}
  await assert.rejects(driver.validate({image: 'image:latest'}), /immutable/)
  const receipt = await services.start('stack', 'container', config, true, 'exact-start')
  assert.equal(receipt.status, 'unknown')
  assert.equal(docker.created, 1)
  assert.equal(docker.started, 1)
  assert.equal(docker.pulled, 1)
  const records = await Array.fromAsync(storage.read())
  await machine.close()
  const reopened = await compose(new MemoryStore(records), [], 1)
  t.after(() => reopened.close())
  const recoveredDriver = new ContainerServiceDriver('container', docker, new ComponentAccess(reopened, clock, 'container').state, vault, reopened.id)
  const restored = new Services(reopened.state!, [recoveredDriver])
  t.after(() => restored.close())
  await restored.open()
  assert.equal((await restored.read(receipt.id) as {running: boolean}).running, true)
  assert.equal(docker.created, 1)
  assert.equal(docker.started, 1)
  docker.configuration = 'replaced'
  await assert.rejects(recoveredDriver.inspect(receipt.id, config), ServiceUncertain)
  assert.equal(docker.removed, 0)
  const ownership = await new ComponentAccess(reopened, clock, 'container').state.get('containers', receipt.id)
  docker.configuration = (ownership.value as {configuration: string}).configuration
  await restored.stop(receipt.id)
  assert.equal(docker.removed, 1)
  assert.equal((await restored.list() as {desired: string; status: string}[])[0]!.status, 'stopped')
})

test('container resources pin their supplying component and refuse changed or historical unscoped service bindings', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-container-scope-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const machine = await compose(new MemoryStore(), [], 1), docker = new ControlledDocker(), clock = new SystemClock()
  t.after(() => machine.close())
  const vault = new SecretVault(join(directory, 'custody'))
  const state = new ComponentAccess(machine, clock, 'container').state
  const resource = new ContainerServiceDriver('container', docker, state, vault, machine.id)
  const repeated = new ContainerServiceDriver('container', docker, state, vault, machine.id)
  const changed = new ContainerServiceDriver('another', docker, new ComponentAccess(machine, clock, 'another').state, vault, machine.id)
  assert.ok(resource instanceof Resource)
  assert.equal(resource instanceof Component, false)
  assert.deepEqual(resource.interfaces, [{name: 'berry.service-driver', version: 1}])
  assert.ok(Object.isFrozen(resource.interfaces) && Object.isFrozen(resource.interfaces[0]))
  assert.equal(repeated.identity, resource.identity)
  assert.notEqual(changed.identity, resource.identity)
  const services = new Services(machine.state!, [resource])
  const configuration = {image: 'example.com/stack@sha256:' + 'a'.repeat(64)}
  const receipt = await services.start('scoped', 'container', configuration, true, 'scoped-start')
  assert.equal(receipt.status, 'unknown')
  const replacement = new Services(machine.state!, [changed])
  await replacement.open()
  const replaced = (await replacement.list())[0] as {status: string; reason: string; binding: string}
  assert.equal(replaced.status, 'unknown')
  assert.equal(replaced.binding, resource.version)
  assert.match(replaced.reason, /unavailable or changed/)
  assert.equal(await replacement.read(receipt.id), undefined)
  const unscopedVersion = address({implementation: 'docker-container-v1', custody: vault.version, docker: docker.version, owner: machine.id})
  assert.notEqual(resource.version, unscopedVersion)
  const legacy = new Services(machine.state!, [{name: 'container', version: unscopedVersion, recoverable: false,
    validate: async () => {}, start: async () => {throw new ServiceUncertain('Controlled missing acknowledgement')}}])
  const prior = await legacy.start('historical', 'container', configuration, true, 'historical-start')
  const restored = new Services(machine.state!, [repeated])
  await restored.open()
  assert.equal(await restored.read(prior.id), undefined)
  const historical = (await restored.list()).find(entry => (entry as {id: string}).id === prior.id) as {binding: string; reason: string}
  assert.equal(historical.binding, unscopedVersion)
  assert.match(historical.reason, /unavailable or changed/)
  assert.equal(docker.created, 1)
  assert.equal(docker.started, 1)
  assert.equal(docker.removed, 0, 'Unavailable bindings retain external objects and uncertain receipts')
  await replacement.close(); await legacy.close(); await restored.close(); await services.close()
})

test('container stop recovery confirms an absent exact object after a missing removal acknowledgement', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-container-stop-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const machine = await compose(new MemoryStore(), [], 1)
  t.after(() => machine.close())
  const docker = new ControlledDocker(), clock = new SystemClock(), vault = new SecretVault(join(directory, 'custody'))
  docker.missingStartReply = false
  docker.missingRemoveReply = true
  const driver = new ContainerServiceDriver('container', docker, new ComponentAccess(machine, clock, 'container').state, vault, machine.id)
  const configuration = {image: 'example.com/stack@sha256:' + 'a'.repeat(64)}
  const handle = await driver.start('exact-stop', configuration, new AbortController().signal)
  await assert.rejects(handle.close(), /Docker/)
  const recovered = await driver.recover('exact-stop', configuration, new AbortController().signal, 'stopped')
  await recovered.close()
  assert.deepEqual(await recovered.read(), {id: docker.container, state: 'absent'})
  assert.equal(docker.created, 1)
  assert.equal(docker.removed, 1, 'Observed absence needs no second removal or replacement')
})

test('container recovery separates changed runtime access from an absent object behind the same configured scope', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-container-runtime-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const machine = await compose(new MemoryStore(), [], 1), clock = new SystemClock()
  t.after(() => machine.close())
  const vault = new SecretVault(join(directory, 'custody')), docker = new ControlledDocker({DOCKER_CONTEXT: 'selected'})
  const state = new ComponentAccess(machine, clock, 'container').state
  const original = new ContainerServiceDriver('container', docker, state, vault, machine.id)
  const services = new Services(machine.state!, [original])
  const configuration = {image: 'example.com/stack@sha256:' + 'a'.repeat(64)}
  const receipt = await services.start('runtime-scope', 'container', configuration, true, 'runtime-scope')
  assert.equal(receipt.status, 'unknown')
  await services.close()
  const ownership = await state.get('containers', receipt.id)

  const changedDocker = new ControlledDocker({DOCKER_CONTEXT: 'another'})
  const changed = new ContainerServiceDriver('container', changedDocker, state, vault, machine.id)
  assert.notEqual(changed.identity, original.identity)
  const redirected = new Services(machine.state!, [changed])
  await redirected.open()
  assert.match(((await redirected.list())[0] as {reason: string}).reason, /unavailable or changed/)
  assert.equal(changedDocker.inspected, 0, 'Changed access is refused before contacting a replacement daemon')
  await redirected.close()

  // Reusing a context name is not daemon or object continuity. Recovery must
  // observe the retained exact object and cannot provision a replacement.
  const reusedDocker = new ControlledDocker({DOCKER_CONTEXT: 'selected'})
  reusedDocker.objectAbsent = true
  const reused = new ContainerServiceDriver('container', reusedDocker, state, vault, machine.id)
  assert.equal(reused.identity, original.identity)
  const reopened = new Services(machine.state!, [reused])
  await reopened.open()
  const observed = (await reopened.list())[0] as {status: string; reason: string; binding: string}
  assert.equal(observed.status, 'unknown')
  assert.match(observed.reason, /Docker/)
  assert.equal(observed.binding, original.version)
  assert.ok(reusedDocker.inspected > 0)
  assert.equal(reusedDocker.created, 0)
  assert.equal(reusedDocker.started, 0)
  assert.equal(reusedDocker.removed, 0)
  assert.deepEqual(await state.get('containers', receipt.id), ownership)
  assert.equal(docker.removed, 0, 'The original external object remains untouched')
  await reopened.close()
})

test('a real container uses Services, exact image identity, scoped credentials and confirmed cleanup', {skip: !process.env.BERRY_TEST_CONTAINER_IMAGE, timeout: 60000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-container-live-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const machine = await compose(new MemoryStore(), [], 1), clock = new SystemClock(), vault = new SecretVault(join(directory, 'custody'))
  t.after(() => machine.close())
  await vault.set('TOKEN', 'controlled-container-token', ['container'])
  const environment = Object.fromEntries(['PATH', 'HOME', 'DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG', 'SystemRoot', 'USERPROFILE']
    .flatMap(name => process.env[name] ? [[name, process.env[name]!]] : []))
  const docker = new DockerClient(environment)
  const driver = new ContainerServiceDriver('container', docker, new ComponentAccess(machine, clock, 'container').state, vault, machine.id)
  const services = new Services(machine.state!, [driver])
  t.after(() => services.close())
  const configuration: Json = {image: process.env.BERRY_TEST_CONTAINER_IMAGE!, command: ['node', '-e', 'if(!process.env.TOKEN)process.exit(3);setInterval(()=>{},1000)'],
    environment: [{name: 'TOKEN', secret: 'TOKEN'}], memoryMB: 128, cpus: 1}
  const receipt = await services.start('controlled-container', 'container', configuration, false, 'controlled-live')
  assert.equal(receipt.status, 'running', JSON.stringify(receipt))
  const observed = await services.read(receipt.id) as {id: string; image: string; running: boolean}
  assert.equal(observed.running, true)
  assert.equal(observed.image, process.env.BERRY_TEST_CONTAINER_IMAGE)
  assert.doesNotMatch(JSON.stringify(await services.list()), /controlled-container-token/)
  await services.stop(receipt.id)
  await assert.rejects(docker.run(['container', 'inspect', observed.id]), error => error instanceof DockerFailure && error.absent)
})
