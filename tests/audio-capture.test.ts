import {test} from 'node:test'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {mkdtemp, writeFile, copyFile, rm, chmod} from 'node:fs/promises'
import {existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join, win32} from 'node:path'
import {execFileSync} from 'node:child_process'
import {AudioCaptureTool, captureFormat, audioCaptureInterface, type AudioCapture, type AudioCaptureResult} from '../machine/audio.ts'
import {Device, DeviceDiscoveryTool, type DeviceInventory, type DeviceDiscovery} from '../machine/device.ts'
import {NativeAudioComponent, type AudioConfiguration} from '../components/audio/native-component.ts'
import {AudioHelper} from '../components/audio/helper.ts'
import {WindowsAudioComponent} from '../components/audio/component.ts'
import {AlsaAudioComponent} from '../components/audio/alsa-component.ts'
import {Resource} from '../machine/resource.ts'
import {Component} from '../machine/component.ts'
import {address, type Json} from '../machine/memory/value.ts'
import {limits, TestClock} from './helpers.ts'
import {ModelServerClient} from '../components/model-server/client.ts'
import {ModelServerTranscription} from '../components/model-server/transcription.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {History} from '../machine/history/history.ts'
import {State} from '../machine/history/state.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {Usage} from '../machine/usage.ts'
import {Control} from '../machine/control/control.ts'
import {Bindings} from '../machine/control/bindings.ts'
import type {ComponentContribution} from '../components/contracts.ts'

const configuration = {endpoints: [], maxSamples: 240000}
const environment = {PATH: process.env.PATH ?? ''}
const fixture = fileURLToPath(new URL('./fixtures/audio-helper.mjs', import.meta.url))
async function native(mode = 'complete', scope = 'controlled-host', selected: AudioConfiguration = configuration,
  options: {id?: string; state?: string; helper?: string} = {}) {
  const helper = options.helper ?? fixture
  const owner = new NativeAudioComponent(options.id ?? 'audio', selected, new AudioHelper({command: process.execPath,
    args: [helper, mode, scope], files: [helper], platform: process.platform, description: 'Controlled native helper', sharing: 'shared'},
    {...environment, ...(options.state ? {BERRY_AUDIO_FIXTURE_STATE: options.state} : {})}))
  await owner.start()
  await owner.discover(AbortSignal.timeout(10000))
  return owner
}
const call = (id = 'capture', signal = AbortSignal.timeout(10000)) => ({id, signal})

class IndependentDevice extends Device implements AudioCapture {
  readonly interfaces = [audioCaptureInterface]
  readonly sharing = {device: 'single-call', environment: 'unspecified'} as const
  constructor() {super({component: 'independent', id: 'microphone', identity: 'controlled-independent-scope', instance: 'first'},
    {kind: 'client', identity: 'controlled-client', description: 'Independent generated input'},
    {at: 1, name: 'Independent input', presence: 'present', permission: 'unknown', continuity: 'logical-endpoint', detail: 'Controlled source'})}
  async capture(samples: number, context: ReturnType<typeof call>): Promise<AudioCaptureResult> {
    context.signal.throwIfAborted()
    if (this.withdrawn || this.observation.presence !== 'present') return {status: 'refused', reason: 'Selected audio source is unavailable; no capture started', stop: 'not-started', drain: 'not-started', discardedTailSamples: 0, segment: null}
    return {status: 'complete', reason: 'Independent finite source', stop: 'confirmed', drain: 'confirmed', discardedTailSamples: 0,
      segment: {device: this.reference, name: this.observation.name, use: context.id, samples, pcm16: Buffer.alloc(samples * 2, 1).toString('base64'),
        format: captureFormat, packets: [{offset: 0, samples, position: '0', timestamp: '0', discontinuity: false, silent: false, timestampValid: true}], conversion: 'Independent generated PCM16',
        clocks: {offset: 'Retained sample at 16000 Hz', position: 'Controlled sample counter', timestamp: 'Controlled clock at 100-nanosecond units'}, bufferSamples: samples}}
  }
}
class IndependentAudio extends Component<ComponentContribution> implements DeviceDiscovery {
  readonly devices = [new IndependentDevice()]
  readonly bindings = [new DeviceDiscoveryTool(this), new AudioCaptureTool(this)].map(tool => ({id: tool.definition.name, version: 'controlled-v2', tool}))
  constructor() {super('independent')}
  async start() {return {resources: this.devices, bindings: this.bindings}}
  async discover(): Promise<DeviceInventory> {return {component: this.id, at: 1, complete: true, refresh: 'explicit', devices: this.devices.map(device => device.description), detail: 'Controlled observation'}}
  override async close() {this.devices[0]!.withdraw(2, 'Supplier closed')}
}

test('Device access, backing locator, installation and opened use have separate identities', async t => {
  const first = await native(), same = await native(), other = await native('complete', 'another-host'), restricted = await native('complete', 'controlled-host', {endpoints: ['fixture'], maxSamples: 320})
  t.after(async () => {await Promise.all([first, same, other, restricted].map(owner => owner.close()))})
  const device = first.devices[0]!
  assert.ok(device instanceof Resource && device instanceof Device && !(device instanceof Component))
  assert.equal(device.identity, same.devices[0]!.identity)
  assert.notEqual(device.reference.instance, same.devices[0]!.reference.instance)
  assert.notEqual(device.identity, other.devices[0]!.identity)
  assert.notEqual(device.identity, restricted.devices[0]!.identity)
  assert.deepEqual(device.interfaces, [audioCaptureInterface])
  assert.equal(first.devices.length, 2)
  assert.deepEqual(restricted.devices.map(item => item.observation.locator), ['fixture'])
  const foreign = await new AudioCaptureTool(first).execute({device: other.devices[0]!.reference, samples: 4}, call())
  assert.equal(foreign.isError, true)
  assert.match(JSON.stringify(foreign.content), /stale, foreign/)
  assert.equal((await restricted.devices[0]!.capture(321, call())).stop, 'not-started')
})

test('the same admitted finite consumer supports independent implementations and source locations', async t => {
  for (const owner of [await native(), new IndependentAudio()]) {
    t.after(() => owner.close())
    const listed = await owner.discover(call().signal)
    const result = await new AudioCaptureTool(owner).execute({device: listed.devices[0]!.device.reference, samples: 320}, call('accepted-capture'))
    assert.equal(result.isError, false)
    const captured = result.content as AudioCaptureResult
    assert.equal(captured.segment!.samples, 320)
    assert.equal(captured.segment!.pcm16, Buffer.alloc(640, 1).toString('base64'))
    assert.equal(captured.segment!.use, 'accepted-capture')
    assert.deepEqual(captured.segment!.format, captureFormat)
    assert.deepEqual(captured.segment!.device, listed.devices[0]!.device.reference)
  }
})

test('capture pins implementation bytes and obtains the actual name from the opened backend', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-audio-helper-')), helper = join(directory, 'helper.mjs')
  await copyFile(fixture, helper)
  t.after(() => rm(directory, {recursive: true, force: true}))
  const owner = await native('complete', 'controlled-host', configuration, {helper}); t.after(() => owner.close())
  const device = owner.devices[0]!
  device.recordObservation({...device.observation, name: 'Previous display name'})
  const result = await device.capture(4, call())
  assert.equal(result.segment!.name, 'Controlled source')
  await writeFile(helper, '// changed implementation\n')
  const refused = await device.capture(4, call())
  assert.equal(refused.status, 'refused'); assert.equal(refused.stop, 'not-started'); assert.equal(refused.drain, 'not-started')
  await assert.rejects(owner.discover(call().signal), /unavailable or changed/)
  assert.equal(device.observation.presence, 'unknown')
})

test('disconnect retains original partial bytes and clocks; later work never rewrites them', async t => {
  const owner = await native('partial'); t.after(() => owner.close())
  const device = owner.devices[0]!, first = await device.capture(320, call('first'))
  assert.equal(first.status, 'partial'); assert.equal(first.segment!.samples, 2)
  assert.equal(first.segment!.packets[0]!.discontinuity, true)
  assert.equal(first.segment!.packets[0]!.timestamp, '9999999999999999999')
  assert.equal(first.drain, 'unknown'); assert.match(first.segment!.clocks.timestamp, /100-nanosecond/)
  const retained = address(first), second = await device.capture(320, call('second'))
  assert.notEqual(first.segment!.use, second.segment!.use); assert.equal(address(first), retained)
})

test('native invalidation fences the exact reference until discovery supplies a new instance', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-device-invalidation-')), state = join(directory, 'state.json')
  t.after(() => rm(directory, {recursive: true, force: true})); await writeFile(state, '{}')
  const owner = await native('invalidated', 'controlled-host', configuration, {state}); t.after(() => owner.close())
  const original = owner.devices[0]!, result = await original.capture(320, call('lost-access'))
  assert.equal(result.status, 'partial'); assert.equal(result.segment!.samples, 2)
  assert.deepEqual(result.segment!.device, original.reference)
  assert.equal(original.withdrawn, true); assert.equal(original.observation.presence, 'unknown')
  assert.equal((await original.capture(320, call())).stop, 'not-started')
  await writeFile(state, JSON.stringify({sources: [{endpoint: 'same', name: 'One'}, {endpoint: 'same', name: 'Duplicate'}]}))
  await assert.rejects(owner.discover(call().signal), /duplicate/, 'Failed discovery preserves its original failure, not a revival error')
  await writeFile(state, JSON.stringify({sources: [], complete: false}))
  await owner.discover(call().signal)
  assert.equal(original.withdrawn, true)
  await writeFile(state, '{}'); await owner.discover(call().signal)
  const replacement = owner.devices[0]!
  assert.notEqual(replacement.reference.instance, original.reference.instance)
  assert.equal(replacement.identity, original.identity)
  assert.equal((await new AudioCaptureTool(owner).execute({device: original.reference, samples: 320}, call())).isError, true)
  assert.equal(result.segment!.samples, 2, 'Rediscovery preserves the original retained prefix')
})

test('per-device ownership permits independent captures; supplier shutdown joins both', async () => {
  const owner = await native('wait'), [first, second] = owner.devices
  const pending = first!.capture(320, call('first')), parallel = second!.capture(320, call('parallel'))
  const busy = await first!.capture(320, call('busy'))
  assert.equal(busy.status, 'refused'); assert.equal(busy.stop, 'not-started')
  await owner.close()
  assert.equal((await pending).status, 'partial'); assert.equal((await parallel).status, 'partial')
  assert.equal((await first!.capture(320, call())).stop, 'not-started')
  await assert.rejects(owner.discover(call().signal))
})

test('incomplete discovery cannot delete a device, while observed removal invalidates its instance', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-device-discovery-')), state = join(directory, 'state.json')
  t.after(() => rm(directory, {recursive: true, force: true}))
  await writeFile(state, '{}')
  const owner = await native('complete', 'controlled-host', configuration, {state}); t.after(() => owner.close())
  const original = owner.devices[0]!, reference = original.reference
  await writeFile(state, JSON.stringify({complete: false, sources: []}))
  assert.equal((await owner.discover(call().signal)).complete, false)
  assert.equal(original.withdrawn, false); assert.equal(original.observation.presence, 'unknown')
  assert.equal((await original.capture(4, call())).stop, 'not-started')
  await writeFile(state, JSON.stringify({sources: []}))
  assert.equal((await owner.discover(call().signal)).devices.length, 0); assert.equal(original.withdrawn, true)
  await writeFile(state, '{}'); await owner.discover(call().signal)
  assert.notEqual(owner.devices[0]!.reference.instance, reference.instance)
  assert.equal(owner.devices[0]!.identity, reference.identity, 'Logical access can return without restoring its previous live instance')
  assert.equal((await new AudioCaptureTool(owner).execute({device: reference, samples: 4}, call())).isError, true)
  await writeFile(state, JSON.stringify({sources: []}))
  const race = await owner.devices[0]!.capture(4, call())
  assert.equal(race.status, 'refused'); assert.equal(race.stop, 'not-started')
})

test('supplier metadata retains failed initial discovery and periodic refresh updates the same inventory', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-device-observation-')), state = join(directory, 'state.json')
  t.after(() => rm(directory, {recursive: true, force: true}))
  await writeFile(state, JSON.stringify({sources: [{endpoint: ''}]}))
  t.mock.timers.enable({apis: ['setInterval']})
  const owner = new NativeAudioComponent('audio', configuration, new AudioHelper({command: process.execPath,
    args: [fixture, 'complete', 'controlled-host'], files: [fixture], platform: process.platform, description: 'Controlled helper', sharing: 'shared'},
    {...environment, BERRY_AUDIO_FIXTURE_STATE: state}))
  t.after(() => owner.close())
  const supplied = await owner.start()
  assert.equal(supplied.resourceObservation!.status, 'unobserved', 'Publication does not wait for discovery')
  await assert.rejects(supplied.refreshResources!(call().signal), /Invalid|duplicate/)
  const failed = supplied.resourceObservation!
  assert.deepEqual(supplied.resources, [])
  assert.equal(failed.status, 'failed')
  assert.equal(failed.complete, false)
  await writeFile(state, '{}')
  t.mock.timers.tick(60000)
  await owner.discover(call().signal)
  assert.equal(supplied.resources!.length, 2)
  assert.equal(supplied.resourceObservation!.complete, true)
  assert.equal(failed.complete, false, 'A successful scan never rewrites the failed observation')
  await writeFile(state, JSON.stringify({sources: [], complete: false}))
  t.mock.timers.tick(60000)
  await owner.discover(call().signal)
  assert.equal(supplied.resources!.length, 2)
  assert.equal(supplied.resourceObservation!.complete, false)
  await owner.close()
  t.mock.timers.tick(60000)
  assert.equal(supplied.resources!.length, 0, 'Shutdown cancels periodic discovery')
})

test('native audio publishes its unchanged callable contract before discovery and joins the owned observation on close', {timeout: 10000}, async t => {
  const helper = new AudioHelper({command: process.execPath, args: [fixture, 'complete'], files: [fixture],
    platform: process.platform, description: 'Controlled pending discovery', sharing: 'shared'}, environment)
  const owner = new NativeAudioComponent('audio', configuration, helper)
  t.after(() => owner.close())
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  let published = false, publishedBeforeDiscovery = false, observations = 0, terminated = false
  t.mock.method(helper, 'invoke', async (_value: unknown, signal: AbortSignal) => {
    observations++; publishedBeforeDiscovery = published; entered.resolve()
    const cancelled = Promise.withResolvers<never>()
    const abort = () => cancelled.reject(signal.reason)
    signal.throwIfAborted(); signal.addEventListener('abort', abort, {once: true})
    try {
      await Promise.race([release.promise, cancelled.promise])
      return {scope: helper.scope, sources: [], complete: true}
    } finally {signal.removeEventListener('abort', abort); terminated = true}
  })
  const supplied = await owner.start()
  published = true
  const bindings = supplied.bindings!.map(binding => ({id: binding.id, version: binding.version}))
  assert.equal(supplied.resourceObservation!.status, 'unobserved')
  await entered.promise
  assert.equal(publishedBeforeDiscovery, true, 'The optional helper cannot hold component admission')
  const explicit = owner.discover(t.signal)
  const refused = assert.rejects(explicit)
  await owner.close(); await refused
  assert.equal(terminated, true)
  assert.equal(observations, 1, 'Explicit discovery shares the owned in-flight observation')
  release.resolve(); await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(supplied.bindings!.map(binding => ({id: binding.id, version: binding.version})), bindings)
  assert.equal(supplied.resources!.length, 0)
})

test('malformed inventories and lost or oversized capture replies never create replacement work', async t => {
  for (const mode of ['lost', 'overflow', 'bad-source', 'not-started-with-samples', 'drained-without-stop']) {
    const owner = await native(mode); t.after(() => owner.close())
    await assert.rejects(owner.devices[0]!.capture(320, call()), /uncertain|completely/)
  }
  const directory = await mkdtemp(join(tmpdir(), 'berry-device-duplicate-')), state = join(directory, 'state.json')
  t.after(() => rm(directory, {recursive: true, force: true})); await writeFile(state, '{}')
  const owner = await native('complete', 'controlled-host', configuration, {state}); t.after(() => owner.close())
  const before = owner.devices[0]!
  await writeFile(state, JSON.stringify({sources: [{endpoint: 'fixture', name: 'First'}, {endpoint: 'fixture', name: 'Duplicate'}]}))
  await assert.rejects(owner.discover(call().signal), /duplicate/)
  assert.equal(owner.devices[0], before); assert.equal(before.observation.name, 'Controlled source')
})

test('one Control composition retains capture before separately granted catalog ASR and Usage', async t => {
  const owner = new IndependentAudio(), device = owner.devices[0]!, history = await History.open(new MemoryStore(), () => 'audio-machine')
  const usage = new Usage(new State(history), history.revision)
  let received: Json | undefined, machine: Control, id = '', dispatched = 0
  const vault = {version: 'controlled-custody', use: async () => ({value: 'controlled-key', version: 'controlled-revision'})}
  const client = new ModelServerClient({url: 'http://127.0.0.1:9901', secret: 'ASR'}, vault, 'controlled-revision', async (url, options) => {
    if (String(url).endsWith('/v1/models')) return Response.json({models: [{id: 'speech', revision: 'v1', ready: true, operations: [{name: 'transcription'}]}]})
    const saved = (await machine.details(id)).calls.find(item => item.target?.id === 'independent.capture')!.outcome!
    assert.equal(saved.status, 'completed', 'Capture acknowledgement precedes ASR dispatch')
    assert.deepEqual(await machine.value(address(saved)), saved, 'Exact capture evidence precedes ASR')
    dispatched++; received = JSON.parse(String(options?.body))
    return Response.json({model: 'speech', revision: 'v1', operation: 'transcription', output: {samples: 320, text: 'Controlled audio transcript'}, usage: {audioSeconds: 0.02}})
  })
  const model = new ModelServerTranscription('asr', 'speech', client, 'speech', 'v1'), catalog = new ModelCatalog([model], [], usage)
  machine = await Control.open(history, new Bindings([...owner.bindings, ...catalog.bindings, {id: 'main', version: '1',
    definition: {name: 'main', description: 'Controlled finite audio consumer'}, step: ({state, input, results}) => {
      const result = results[0], consume = results.map(item => item.id)
      if (state === null) return input === 'status'
        ? {state: 'done', calls: [], consume, result: {status: 'completed', content: 'Other agent work remains available'}}
        : {state: 'capture', calls: [{target: 'independent.capture', args: {device: device.reference, samples: 320}}], consume}
      if (!result) return {state, calls: [], consume}
      if (result.outcome.status !== 'completed' || state === 'transcribe') return {state: 'done', calls: [], consume, result: result.outcome}
      const capture = result.outcome.content as AudioCaptureResult
      return {state: 'transcribe', calls: [{target: model.id, args: {pcm16: capture.segment!.pcm16}}], consume}
    },
  }]), new TestClock(), 4)
  t.after(async () => {await machine.close(); await owner.close(); client.close()})
  id = await machine.start('main', undefined, ['independent.capture', model.id], limits)
  const outcome = await machine.run(id)
  assert.equal(outcome.status, 'completed', JSON.stringify(outcome))
  const retained = (await machine.details(id)).calls.find(item => item.target?.id === 'independent.capture')!.outcome!.content as AudioCaptureResult
  assert.match(JSON.stringify(outcome), /Controlled audio transcript/)
  assert.deepEqual(received, {model: 'speech', revision: 'v1', operation: 'transcription', input: {pcm16: retained.segment!.pcm16}})
  assert.equal((await usage.read() as {completed: number}).completed, 1)
  assert.equal(machine.view(id).calls.filter(item => item.target?.id === model.id).length, 1)
  const denied = await machine.start('main', undefined, ['independent.capture'], limits)
  assert.notEqual((await machine.run(denied)).status, 'completed'); assert.equal(dispatched, 1)
  device.recordObservation({...device.observation, at: 2, presence: 'absent'})
  const absent = await machine.start('main', undefined, ['independent.capture', model.id], limits)
  assert.match(JSON.stringify(await machine.run(absent)), /source is unavailable/)
  const unrelated = await machine.start('main', 'status', ['independent.capture', model.id], limits)
  assert.equal((await machine.run(unrelated)).status, 'completed'); assert.equal(dispatched, 1)
  assert.equal((await usage.read() as {completed: number}).completed, 1)
  await assert.rejects(new AudioCaptureTool(owner).execute({device: device.reference, samples: 240001}, call()), /240000/)
})

test('ALSA stop and drain follow observed native state, including incomplete native requests', {skip: process.platform !== 'linux'}, () => {
  execFileSync('/usr/bin/python3', [fileURLToPath(new URL('./fixtures/alsa-lifecycle.py', import.meta.url))],
    {env: {...environment, PYTHONDONTWRITEBYTECODE: '1'}, timeout: 10000, stdio: 'pipe'})
})

const windowsCompiler = process.platform === 'win32'
  ? win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
  : '/mnt/c/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe'
test('WASAPI native algorithm retains failed uses and releases bounded packet leases', {skip: !existsSync(windowsCompiler)}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-wasapi-lifecycle-')), executable = join(directory, 'lifecycle.exe')
  t.after(() => rm(directory, {recursive: true, force: true}))
  const windows = (path: string) => process.platform === 'win32' ? path : execFileSync('wslpath', ['-w', path], {encoding: 'utf8'}).trim()
  execFileSync(windowsCompiler, ['/nologo', '/optimize+', '/target:exe', '/main:AudioLifecycleTest', '/reference:System.Web.Extensions.dll',
    '/out:' + windows(executable), windows(fileURLToPath(new URL('../components/audio/wasapi.cs', import.meta.url))),
    windows(fileURLToPath(new URL('./fixtures/wasapi-lifecycle.cs', import.meta.url)))], {timeout: 30000})
  if (process.platform !== 'win32') await chmod(executable, 0o700)
  const results = JSON.parse(execFileSync(executable, [], {encoding: 'utf8', timeout: 10000})) as {mode: string}[]
  assert.deepEqual(results.map(item => item.mode), ['complete', 'denied', 'inactive', 'start', 'invalidated', 'release', 'stop', 'oversized', 'tail-size', 'tail-bound', 'flags', 'record', 'record-overflow', 'record-output-bound'])
})

test('native ALSA captures only a private synthetic endpoint through the same Device contract', {skip: process.platform !== 'linux'}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-alsa-device-')), config = join(directory, 'asound.conf')
  t.after(() => rm(directory, {recursive: true, force: true}))
  await writeFile(config, 'pcm.berry_test { type null hint { show on description "Isolated synthetic Berry input" } }\n')
  const owner = new AlsaAudioComponent({clock: new SystemClock(), environment: {...environment, ALSA_CONFIG_PATH: config}},
    {id: 'isolated-alsa', version: 1, selection: {package: AlsaAudioComponent.package, configuration, dependencies: {}, enabled: true}})
  t.after(() => owner.close()); await owner.start()
  const listed = await owner.discover(call().signal)
  assert.equal(listed.devices.length, 1); assert.equal(listed.devices[0]!.device.observation.locator, 'berry_test')
  const result = await new AudioCaptureTool(owner).execute({device: listed.devices[0]!.device.reference, samples: 320}, call())
  assert.equal(result.isError, false)
  const capture = result.content as AudioCaptureResult
  assert.equal(capture.segment!.samples, 320); assert.equal(capture.segment!.pcm16, Buffer.alloc(640).toString('base64'))
  assert.equal(capture.segment!.packets[0]!.timestampValid, false)
  assert.match(capture.segment!.clocks.timestamp, /not a sample clock/)
  await writeFile(config, 'pcm.replacement { type null hint { show on description "Changed scope" } }\n')
  await assert.rejects(owner.devices[0]!.capture(320, call()), /uncertain/)
})

test('unsupported host activation fails only the selected native audio package', {skip: process.platform === 'win32'}, async () => {
  const component = new WindowsAudioComponent({clock: new SystemClock(), environment}, {id: 'windows-audio', version: 1,
    selection: {package: WindowsAudioComponent.package, configuration, dependencies: {}, enabled: true}})
  await assert.rejects(component.start(), /unavailable on this host platform/); await component.close()
})
