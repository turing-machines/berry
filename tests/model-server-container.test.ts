import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, readFile, writeFile, rm} from 'node:fs/promises'
import {createServer} from 'node:net'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {stringify} from 'yaml'
import {DockerClient} from '../adapters/docker/client.ts'
import {SecretVault} from './fixtures/secrets.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {ComponentAccess} from '../composition/component-access.ts'
import {HostComponents} from '../composition/components.ts'
import {buildAssembly, openAssembly} from '../composition/assembly.ts'
import {compose} from '../composition/compose.ts'
import {ContainerServiceDriver} from '../components/container/driver.ts'
import {Services} from '../machine/services.ts'
import {modelServerPackage} from '../components/model-server/package.ts'
import {ModelServerClient} from '../components/model-server/client.ts'
import type {ComponentSnapshot} from '../machine/components.ts'
import {buildComposition} from '../native/build.ts'

// Explicit local infrastructure witness. Silence proves finite computation and
// package wiring, not speech recognition quality or arbitrary host compatibility.
test('a self-contained model image installs through the common package and executes an accepted agent', {
  skip: !process.env.BERRY_TEST_MODEL_SERVER_IMAGE || !process.env.BERRY_TEST_MODEL_TOKENIZER_SHA256, timeout: 180000,
}, async t => {
  const image = process.env.BERRY_TEST_MODEL_SERVER_IMAGE!, signal = AbortSignal.timeout(170000)
  const directory = await mkdtemp(join(tmpdir(), 'berry-model-container-')), workspace = join(directory, 'workspace')
  await mkdir(workspace)
  const cleanup: (() => Promise<void>)[] = [() => rm(directory, {recursive: true, force: true})]
  t.after(async () => {
    const errors: unknown[] = []
    for (const close of cleanup.reverse()) try {await close()} catch (error) {errors.push(error)}
    if (errors.length) throw new AggregateError(errors, 'Isolated model stack cleanup failed')
  })
  const socket = createServer()
  await new Promise<void>(resolve => socket.listen(0, '127.0.0.1', resolve))
  const endpoint = socket.address()
  assert.ok(endpoint && typeof endpoint !== 'string')
  const port = endpoint.port, url = 'http://127.0.0.1:' + port
  await new Promise<void>(resolve => socket.close(() => resolve()))
  const artifact = JSON.parse(await readFile(new URL('../components/model-server/service/models.json', import.meta.url), 'utf8'))
  const config = {models: [{id: 'speech', backend: 'parakeet', options: {directory: '/models',
    weights_sha256: artifact['parakeet.nemo'].sha256, tokenizer_sha256: process.env.BERRY_TEST_MODEL_TOKENIZER_SHA256!,
    device: 'cpu', threads: 2, quantize: 'none'}, capacity: {slots: 1, batch: 1, queue: 2, gather_ms: 0}}]}
  const settings = {ports: [{host: port, container: 8000}], memoryMB: 8192, cpus: 2,
    environment: [{name: 'INFERENCE_CONFIG', value: JSON.stringify(config)}, {name: 'INFERENCE_KEY', secret: 'MODEL'}]}
  const state = join(directory, 'state.sqlite'), vault = new SecretVault(state + '.secrets')
  await vault.set('MODEL', 'isolated-model-container-fixture', ['container', url])
  const environment = Object.fromEntries(['PATH', 'HOME', 'DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG', 'SystemRoot', 'USERPROFILE']
    .flatMap(name => process.env[name] ? [[name, process.env[name]!]] : []))
  const probe = await compose(new MemoryStore(), [], 1), clock = new SystemClock()
  cleanup.push(() => probe.close())
  const services = new Services(probe.state!, [new ContainerServiceDriver('container', new DockerClient(environment), new ComponentAccess(probe, clock, 'container').state, vault, probe.id)])
  cleanup.push(() => services.close())
  const started = await services.start('catalog probe', 'container', {image, ...settings}, false, 'catalog-probe', signal)
  assert.equal(started.status, 'running', JSON.stringify(started))
  const client = new ModelServerClient({url, secret: 'MODEL'}, vault, (await vault.use('MODEL', url)).version)
  const ready = async (observe?: () => Promise<unknown>) => {
    for (;;) {
      signal.throwIfAborted()
      if (observe) assert.doesNotMatch(JSON.stringify(await observe()), /"status":"(?:failed|unknown|completed)"/, 'The service ended before model readiness')
      const models = await client.catalog(signal).catch(() => undefined)
      if (models) {
        const model = models[0] as {ready: boolean; revision: string}
        assert.equal(model.ready, true, JSON.stringify(models))
        return model.revision
      }
      await delay(250, undefined, {signal})
    }
  }
  const revision = await ready(() => services.list())
  await services.stop(started.id)
  const bytes = modelServerPackage({kind: 'container', image}, [{capability: 'transcribe', model: 'speech', revision}])
  const source = join(directory, 'model.bundle'), manifest = join(directory, 'assembly.yaml')
  await writeFile(source, bytes)
  await writeFile(manifest, stringify({capabilities: [], entry: null, permissions: [], limits: {calls: 4, steps: 12, concurrency: 1, timeout: 60000}}))
  const assembly = await buildAssembly(manifest)
  let store = new MemoryStore()
  const open = async () => {
    const host = new HostComponents({workspace, state, environment}, undefined, {packages: [], capabilities: []})
    await host.open()
    const {machine} = await openAssembly(store, assembly, host, {}, async () => {throw new Error('Unexpected external model')}, host.code)
    return {host, machine}
  }
  let owner = await open()
  cleanup.push(async () => {try {await owner.host.close()} finally {await owner.machine.close()}})
  const admin = owner.host.channels(owner.machine).find(resource => resource.name === 'components')!
  const acquired = await admin.send({action: 'acquire', source, integrity: 'sha256:' + createHash('sha256').update(bytes).digest('hex')}, signal) as {package: {id: string; revision: string}}
  await admin.send({id: 'speech', version: 0, selection: {package: acquired.package.id, revision: acquired.package.revision, enabled: true,
    configuration: {services: {server: settings}, connections: {server: {url, secret: 'MODEL'}}}}}, signal)
  const snapshot = await admin.read(signal) as ComponentSnapshot
  await admin.send({action: 'permissions', version: snapshot.permissions.selected.version, permissions: ['speech.transcribe']}, signal)
  const saved = await Array.fromAsync(store.read())
  await owner.host.close(); await owner.machine.close()
  store = new MemoryStore(saved); owner = await open()
  const resource = owner.host.channels(owner.machine).find(resource => resource.name.startsWith('component-'))!
  await resource.open!()
  assert.equal(await ready(), revision)
  const bundle = buildComposition([{path: 'transcribe.md', content: '---\nname: transcribe\ndescription: Transcribe an original finite segment\nlanguage: javascript\ntools: [speech.transcribe]\n---\nexport default (input, tools) => tools["speech.transcribe"](input)'}], 'transcribe', [], ['speech.transcribe'])
  const prepared = await owner.machine.prepare(bundle, ['speech.transcribe'])
  const call = await owner.machine.invoke(prepared, 'transcribe', {pcm16: Buffer.alloc(32000).toString('base64')}, {calls: 4, steps: 12, concurrency: 1, deadline: Date.now() + 60000})
  const result = await owner.machine.run(call)
  assert.equal(result.status, 'completed', JSON.stringify(result))
  assert.ok('content' in result)
  const transcript = result.content as {samples: number; revision: string; text: string}
  assert.equal(transcript.samples, 16000)
  assert.equal(transcript.revision, revision)
  assert.equal(typeof transcript.text, 'string')
  console.log(JSON.stringify({image, revision, samples: transcript.samples, boundary: 'local package, accepted agent, real CPU computation on silence'}))
})
