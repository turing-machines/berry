import {test} from 'node:test'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {mkdtemp, writeFile, copyFile, rm, chmod} from 'node:fs/promises'
import {existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join, win32} from 'node:path'
import {execFileSync} from 'node:child_process'
import {audioCaptureInterface} from '../adapters/audio/microphone.ts'
import {captureFormat, type AudioCaptureResult} from '../adapters/audio/microphone-contract.ts'
import {NativeAudioInputs, type AudioConfiguration} from '../adapters/audio/inputs.ts'
import {AudioHelper} from '../adapters/audio/helper.ts'
import {platformAudio} from '../adapters/audio/platform.ts'
import {Content} from '../runtime/memory/content.ts'
import {environment, call, capture, IndependentAudio} from "./fixtures/audio-capture.ts"

const configuration = {endpoints: [], maxSamples: 240000}

const fixture = fileURLToPath(new URL('./fixtures/audio-helper.mjs', import.meta.url))

async function native(mode = 'complete', scope = 'controlled-host', selected: AudioConfiguration = configuration,
  options: {id?: string; state?: string; helper?: string} = {}) {
  const helper = options.helper ?? fixture
  const owner = new NativeAudioInputs(options.id ?? 'audio', selected, new AudioHelper({command: process.execPath,
    args: [helper, mode, scope], files: [helper], platform: process.platform, description: 'Controlled native helper', sharing: 'shared'},
    {...environment, ...(options.state ? {BERRY_AUDIO_FIXTURE_STATE: options.state} : {})}))
  await owner.start()
  await owner.discover(AbortSignal.timeout(10000))
  return owner
}

test('Device access, backing locator, installation and opened use have separate identities', async t => {
  const first = await native(), same = await native(), other = await native('complete', 'another-host'), restricted = await native('complete', 'controlled-host', {endpoints: ['fixture'], maxSamples: 320})
  t.after(async () => {await Promise.all([first, same, other, restricted].map(owner => owner.close()))})
  const device = first.devices[0]!
  assert.ok(Object.isFrozen(device) && Object.isFrozen(device.reference))
  assert.deepEqual(Object.keys(first.microphone(device.reference)!).sort(), ['capture', 'sharing'])
  assert.equal(device.reference.identity, same.devices[0]!.reference.identity)
  assert.notEqual(device.reference.instance, same.devices[0]!.reference.instance)
  assert.notEqual(device.reference.identity, other.devices[0]!.reference.identity)
  assert.notEqual(device.reference.identity, restricted.devices[0]!.reference.identity)
  assert.deepEqual(device.interfaces, [audioCaptureInterface])
  assert.equal(first.devices.length, 2)
  assert.deepEqual(restricted.devices.map(item => item.device.observation.locator), ['fixture'])
  const foreign = await capture(first, {device: other.devices[0]!.reference, samples: 4})
  assert.equal(foreign.outcome?.status, 'failed')
  assert.match(JSON.stringify(foreign.outcome?.value), /unavailable/)
  assert.equal((await restricted.microphone(restricted.devices[0]!.reference)!.capture(321, call())).stop, 'not-started')
})

test('the same admitted finite consumer supports independent implementations and source locations', async t => {
  for (const owner of [await native(), new IndependentAudio()]) {
    t.after(() => owner.close())
    const listed = await owner.discover(call().signal)
    const result = await capture(owner, {device: listed.devices[0]!.reference, samples: 320})
    assert.equal(result.outcome?.status, 'completed')
    const captured = result.outcome!.value as AudioCaptureResult
    assert.equal(captured.segment!.samples, 320)
    assert.equal(captured.segment!.pcm16, Buffer.alloc(640, 1).toString('base64'))
    assert.equal(captured.segment!.use, result.id)
    assert.deepEqual(captured.segment!.format, captureFormat)
    assert.deepEqual(captured.segment!.device, listed.devices[0]!.reference)
  }
})

test('capture pins implementation bytes and obtains the actual name from the opened backend', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-audio-helper-')), helper = join(directory, 'helper.mjs')
  await copyFile(fixture, helper)
  t.after(() => rm(directory, {recursive: true, force: true}))
  const state = join(directory, 'state.json')
  await writeFile(state, JSON.stringify({sources: [{endpoint: 'fixture', name: 'Previous display name'}]}))
  const owner = await native('complete', 'controlled-host', configuration, {helper, state}); t.after(() => owner.close())
  const selected = owner.devices[0]!, device = owner.microphone(selected.reference)!
  assert.equal(selected.device.observation.name, 'Previous display name')
  const result = await device.capture(4, call())
  assert.equal(result.segment!.name, 'Controlled source')
  await writeFile(helper, '// changed implementation\n')
  const refused = await device.capture(4, call())
  assert.equal(refused.status, 'refused'); assert.equal(refused.stop, 'not-started'); assert.equal(refused.drain, 'not-started')
  await assert.rejects(owner.discover(call().signal), /unavailable or changed/)
  assert.equal(owner.devices[0]!.device.observation.presence, 'unknown')
})

test('disconnect retains original partial bytes and clocks; later work never rewrites them', async t => {
  const owner = await native('partial'); t.after(() => owner.close())
  const device = owner.microphone(owner.devices[0]!.reference)!, first = await device.capture(320, call('first'))
  assert.equal(first.status, 'partial'); assert.equal(first.segment!.samples, 2)
  assert.equal(first.segment!.packets[0]!.discontinuity, true)
  assert.equal(first.segment!.packets[0]!.timestamp, '9999999999999999999')
  assert.equal(first.drain, 'unknown'); assert.match(first.segment!.clocks.timestamp, /100-nanosecond/)
  const retained = new Content(first, 1048576).ref, second = await device.capture(320, call('second'))
  assert.notEqual(first.segment!.use, second.segment!.use); assert.equal(new Content(first, 1048576).ref, retained)
})

test('native invalidation fences the exact reference until discovery supplies a new instance', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-device-invalidation-')), state = join(directory, 'state.json')
  t.after(() => rm(directory, {recursive: true, force: true})); await writeFile(state, '{}')
  const owner = await native('invalidated', 'controlled-host', configuration, {state}); t.after(() => owner.close())
  const original = owner.devices[0]!, mic = owner.microphone(original.reference)!, result = await mic.capture(320, call('lost-access'))
  assert.equal(result.status, 'partial'); assert.equal(result.segment!.samples, 2)
  assert.deepEqual(result.segment!.device, original.reference)
  assert.equal(owner.microphone(original.reference), undefined); assert.equal(owner.devices[0]!.device.observation.presence, 'unknown')
  assert.equal((await mic.capture(320, call())).stop, 'not-started')
  await writeFile(state, JSON.stringify({sources: [{endpoint: 'same', name: 'One'}, {endpoint: 'same', name: 'Duplicate'}]}))
  await assert.rejects(owner.discover(call().signal), /duplicate/, 'Failed discovery preserves its original failure, not a revival error')
  await writeFile(state, JSON.stringify({sources: [], complete: false}))
  await owner.discover(call().signal)
  assert.equal(owner.devices[0]!.device.withdrawn, true)
  await writeFile(state, '{}'); await owner.discover(call().signal)
  const replacement = owner.devices[0]!
  assert.notEqual(replacement.reference.instance, original.reference.instance)
  assert.equal(replacement.reference.identity, original.reference.identity)
  assert.equal((await capture(owner, {device: original.reference, samples: 320})).outcome?.status, 'failed')
  assert.equal(result.segment!.samples, 2, 'Rediscovery preserves the original retained prefix')
})

test('per-device ownership permits independent captures; supplier shutdown joins both', async () => {
  const owner = await native('wait'), [first, second] = owner.devices.map(device => owner.microphone(device.reference)!)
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
  const {reference} = owner.devices[0]!, mic = owner.microphone(reference)!
  await writeFile(state, JSON.stringify({complete: false, sources: []}))
  assert.equal((await owner.discover(call().signal)).complete, false)
  assert.equal(owner.devices[0]!.device.withdrawn, false); assert.equal(owner.devices[0]!.device.observation.presence, 'unknown')
  assert.equal((await mic.capture(4, call())).stop, 'not-started')
  await writeFile(state, JSON.stringify({sources: []}))
  assert.equal((await owner.discover(call().signal)).devices.length, 0); assert.equal(owner.microphone(reference), undefined)
  await writeFile(state, '{}'); await owner.discover(call().signal)
  assert.notEqual(owner.devices[0]!.reference.instance, reference.instance)
  assert.equal(owner.devices[0]!.reference.identity, reference.identity, 'Logical access can return without restoring its previous live instance')
  assert.equal((await capture(owner, {device: reference, samples: 4})).outcome?.status, 'failed')
  await writeFile(state, JSON.stringify({sources: []}))
  const race = await owner.microphone(owner.devices[0]!.reference)!.capture(4, call())
  assert.equal(race.status, 'refused'); assert.equal(race.stop, 'not-started')
})

test('supplier metadata retains failed initial discovery and periodic refresh updates the same inventory', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-device-observation-')), state = join(directory, 'state.json')
  t.after(() => rm(directory, {recursive: true, force: true}))
  await writeFile(state, JSON.stringify({sources: [{endpoint: ''}]}))
  t.mock.timers.enable({apis: ['setInterval']})
  const owner = new NativeAudioInputs('audio', configuration, new AudioHelper({command: process.execPath,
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
  const owner = new NativeAudioInputs('audio', configuration, helper)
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
  const bindings = [...supplied.facilities.values()].map(binding => ({id: binding.id, body: binding.body}))
  assert.equal(supplied.resourceObservation!.status, 'unobserved')
  await entered.promise
  assert.equal(publishedBeforeDiscovery, true, 'The optional helper cannot hold package admission')
  const explicit = owner.discover(t.signal)
  const refused = assert.rejects(explicit)
  await owner.close(); await refused
  assert.equal(terminated, true)
  assert.equal(observations, 1, 'Explicit discovery shares the owned in-flight observation')
  release.resolve(); await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual([...supplied.facilities.values()].map(binding => ({id: binding.id, body: binding.body})), bindings)
  assert.equal(supplied.resources!.length, 0)
})

test('malformed inventories and lost or oversized capture replies never create replacement work', async t => {
  for (const mode of ['lost', 'overflow', 'bad-source', 'not-started-with-samples', 'drained-without-stop', 'coerced-status']) {
    const owner = await native(mode); t.after(() => owner.close())
    await assert.rejects(owner.microphone(owner.devices[0]!.reference)!.capture(320, call()), /uncertain|completely/)
  }
  const directory = await mkdtemp(join(tmpdir(), 'berry-device-duplicate-')), state = join(directory, 'state.json')
  t.after(() => rm(directory, {recursive: true, force: true})); await writeFile(state, '{}')
  const owner = await native('complete', 'controlled-host', configuration, {state}); t.after(() => owner.close())
  const before = owner.devices[0]!
  await writeFile(state, JSON.stringify({sources: [{endpoint: 'fixture', name: 'First'}, {endpoint: 'fixture', name: 'Duplicate'}]}))
  await assert.rejects(owner.discover(call().signal), /duplicate/)
  assert.deepEqual(owner.devices[0]!.reference, before.reference); assert.equal(before.device.observation.name, 'Controlled source')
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
    '/out:' + windows(executable), windows(fileURLToPath(new URL('../adapters/audio/wasapi.cs', import.meta.url))),
    windows(fileURLToPath(new URL('./fixtures/wasapi-lifecycle.cs', import.meta.url)))], {timeout: 30000})
  if (process.platform !== 'win32') await chmod(executable, 0o700)
  const results = JSON.parse(execFileSync(executable, [], {encoding: 'utf8', timeout: 10000})) as {mode: string}[]
  assert.deepEqual(results.map(item => item.mode), ['complete', 'denied', 'inactive', 'start', 'invalidated', 'release', 'stop', 'oversized', 'tail-size', 'tail-bound', 'flags', 'record', 'record-overflow', 'record-output-bound'])
})

test('unsupported host activation fails only the selected native audio package', {skip: process.platform === 'win32'}, async () => {
  const pkg = platformAudio({...environment, BERRY_MICROPHONE: 'windows-audio'}, configuration)!
  await assert.rejects(pkg.start(), /unavailable on this host platform/); await pkg.close()
})
