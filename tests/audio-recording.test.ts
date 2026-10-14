import {test} from 'node:test'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {setTimeout as delay} from 'node:timers/promises'
import {NativeAudioComponent} from '../components/audio/native-component.ts'
import {AudioHelper} from '../components/audio/helper.ts'
import {AudioRecordingTool, audioRecordingInterface, type AudioRecordingResult, type AudioRecordingSegment} from '../machine/audio.ts'
import type {Port, Message} from '../machine/ports/port.ts'
import type {Binding} from '../machine/control/step.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {limits, setup} from './helpers.ts'
import {Device, AudioRecordingTool as PublishedRecordingTool, captureFormat, type AudioRecording} from '../components/sdk.ts'

const fixture = fileURLToPath(new URL('./fixtures/audio-helper.mjs', import.meta.url))
async function supplier(mode = 'complete') {
  const component = new NativeAudioComponent('audio', {endpoints: [], maxSamples: 240000, recording: {maxSeconds: 60, segmentSamples: 16000}},
    new AudioHelper({command: process.execPath, args: [fixture, mode], files: [fixture], platform: process.platform,
      description: 'Controlled recording source', sharing: 'shared'}, {PATH: process.env.PATH ?? ''}))
  await component.start(); await component.discover(AbortSignal.timeout(10000)); return component
}
const pendingInput = () => new Promise<Message>(() => {})
const call = (port: Port) => ({id: 'recording-use', signal: new AbortController().signal, port})
const wait = async (ready: () => boolean | Promise<boolean>) => {
  const deadline = Date.now() + 5000
  while (!await ready()) {if (Date.now() > deadline) throw new Error('Recording observation timed out'); await delay(10)}
}

test('an independent vendor supplies only the recording capability through the public SDK', async () => {
  class VendorDevice extends Device implements AudioRecording {
    readonly interfaces = [audioRecordingInterface]
    constructor() {super({component: 'vendor', id: 'input', identity: 'remote-scope', instance: 'current'},
      {kind: 'remote', identity: 'controlled-remote', description: 'Independent supplier'},
      {at: 1, name: 'Vendor input', presence: 'present', permission: 'unknown', continuity: 'logical-endpoint', detail: 'Controlled access'})}
    async record(seconds: number, use: Parameters<AudioRecording['record']>[1]): Promise<AudioRecordingResult> {
      use.signal.throwIfAborted()
      const samples = seconds * 16000
      await use.port.emit({id: 'vendor-segment', kind: 'message', content: {sequence: 0, offset: 0, segment: {
        device: this.reference, name: this.observation.name, use: use.id, format: captureFormat, samples,
        pcm16: Buffer.alloc(samples * 2).toString('base64'), packets: [{offset: 0, samples, position: '0', timestamp: '0', discontinuity: false, silent: true, timestampValid: false}],
        conversion: 'Controlled remote PCM', clocks: {offset: 'PCM samples', position: 'Controlled counter', timestamp: 'No clock observation'}, bufferSamples: 320,
      }}})
      return {status: 'complete', reason: 'Controlled original use', stop: 'confirmed', drain: 'confirmed', discardedTailSamples: 0, samples, segments: 1}
    }
  }
  const device = new VendorDevice(), records: unknown[] = []
  const tool = new PublishedRecordingTool({id: 'vendor', devices: [device], discover: async () => {throw new Error('Operation must not rediscover or substitute')}}, 1)
  const result = await tool.execute({device: device.reference, seconds: 1}, call({receive: pendingInput, emitBatch: async () => [], emit: async value => {records.push(value); return 1}}))
  assert.equal(result.isError, false); assert.equal(records.length, 1)
  assert.equal((result.content as AudioRecordingResult).samples, 16000)
  assert.equal(device.interfaces.length, 1, 'Finite capture is not a required superclass or prerequisite')
})

test('one task-scoped recording publishes ordered original segments and excludes other use of that device', async t => {
  const owner = await supplier('record-gap'); t.after(() => owner.close())
  const device = owner.devices[0]!, segments: AudioRecordingSegment[] = []
  assert.ok(device.interfaces.includes(audioRecordingInterface))
  const port: Port = {receive: pendingInput, emitBatch: async () => {throw new Error('Unexpected batch')},
    emit: async message => {segments.push(message.content as AudioRecordingSegment); return segments.length}}
  const recording = device.record(3, call(port))
  assert.equal((await device.capture(320, call(port))).status, 'refused')
  assert.equal((await device.record(1, call(port))).status, 'refused')
  const result = await recording
  assert.deepEqual([result.status, result.samples, result.segments, result.stop, result.drain], ['complete', 48000, 3, 'confirmed', 'confirmed'])
  assert.deepEqual(segments.map(value => [value.sequence, value.offset]), [[0, 0], [1, 16000], [2, 32000]])
  for (const {segment} of segments) {
    assert.deepEqual(segment.device, device.reference); assert.equal(segment.use, 'recording-use')
    assert.equal(segment.packets[0]!.discontinuity, true, 'Never erase original gaps to certify recording quality')
    assert.equal(Buffer.from(segment.pcm16, 'base64').length, segment.samples * 2)
  }
  assert.equal((await device.capture(320, call(port))).status, 'complete')
  const stale = {...device.reference, instance: 'another-instance'}
  const refused = await new AudioRecordingTool(owner, 60).execute({device: stale, seconds: 1}, call(port))
  assert.equal((refused.content as AudioRecordingResult).stop, 'not-started')
})

test('stop uses the admitted input Port while prior output and final facts survive reopening', async t => {
  const owner = await supplier(); t.after(() => owner.close())
  const program: Binding = {id: 'record', version: '1', definition: {name: 'record', description: 'Controlled recording'},
    step: ({state, results}) => state === null ? {state: true, consume: [], calls: [{target: 'audio.record', args: {device: owner.devices[0]!.reference, seconds: 60}}]}
      : {state, calls: [], consume: results.map(value => value.id), result: results[0]!.outcome}}
  const first = await setup([program, ...owner.bindings]); t.after(() => first.control.close())
  const id = await first.control.start('record', null, ['audio.record'], limits)
  await first.control.pump()
  const use = first.control.view(id).calls[0]!.id
  await wait(async () => (await first.control.read(use)).records.some(record => record.direction === 'output'))
  assert.equal(first.control.view(id).outcome, null, 'Output is retained before recording completes')
  await first.control.send(use, {id: 'stop-once', content: {stop: true}})
  const outcome = await first.control.run(id)
  const result = outcome.content as AudioRecordingResult
  assert.equal(result.status, 'partial'); assert.equal(result.stop, 'confirmed'); assert.equal(result.drain, 'confirmed')
  assert.ok(result.samples >= 16000 && result.samples < 960000)
  const page = await first.control.read(use)
  const records = await Array.fromAsync(first.store.read())
  await first.control.close()
  const restored = await setup([program, ...owner.bindings], new MemoryStore(records)); t.after(() => restored.control.close())
  assert.deepEqual(await restored.control.read(use), page)
  assert.deepEqual(await restored.control.run(id), outcome)
})

test('lost terminal and changed sequence never turn the retained prefix into successful recording', async t => {
  for (const mode of ['record-lost', 'record-sequence']) {
    const owner = await supplier(mode); t.after(() => owner.close())
    const segments: unknown[] = []
    const port: Port = {receive: pendingInput, emitBatch: async () => [], emit: async message => {segments.push(message.content); return segments.length}}
    await assert.rejects(owner.devices[0]!.record(3, call(port)), /terminal|sequence/)
    assert.equal(segments.length, 1)
    assert.equal((segments[0] as AudioRecordingSegment).offset, 0)
  }
})

test('host loss retains admitted recording output without repeating the original native interval', async t => {
  const owner = await supplier(); t.after(() => owner.close())
  const program: Binding = {id: 'record', version: '1', definition: {name: 'record', description: 'Controlled lost recording'},
    step: ({state, results}) => state === null ? {state: true, consume: [], calls: [{target: 'audio.record', args: {device: owner.devices[0]!.reference, seconds: 60}}]}
      : {state, calls: [], consume: results.map(value => value.id), result: results[0]!.outcome}}
  const first = await setup([program, ...owner.bindings]); t.after(() => first.control.close())
  const id = await first.control.start('record', null, ['audio.record'], limits)
  await first.control.pump()
  const use = first.control.view(id).calls[0]!.id
  await wait(async () => (await first.control.read(use)).records.length > 0)
  const prefix = (await first.control.read(use)).records
  const records = await Array.fromAsync(first.store.read())
  await first.control.close()
  const bindings = owner.bindings.map(binding => 'tool' in binding ? {...binding,
    tool: {...binding.tool, execute: async () => {throw new Error('Must not replay recording')}}} : binding)
  const restored = await setup([program, ...bindings], new MemoryStore(records)); t.after(() => restored.control.close())
  const outcome = await restored.control.run(id)
  assert.equal(outcome.status, 'unknown')
  assert.deepEqual((await restored.control.read(use)).records, prefix)
  assert.equal(restored.control.view(id).calls.length, 1)
})

test('slow or failed admission stops bounded native delivery and releases the device', async t => {
  for (const mode of ['record-flood', 'complete']) {
    const owner = await supplier(mode); t.after(() => owner.close())
    let calls = 0
    const port: Port = {receive: pendingInput, emitBatch: async () => [], emit: async () => {
      calls++; if (mode === 'complete') throw new Error('Controlled storage rejection')
      await delay(200); return calls
    }}
    await assert.rejects(owner.devices[0]!.record(30, call(port)), /queue|storage/)
    assert.ok(calls <= 2, 'No unbounded admission chain or replay after a failed publish')
    assert.equal((await owner.devices[0]!.capture(320, call(port))).status, 'complete')
  }
})

test('a stalled output admission cannot keep the native recording alive indefinitely', async t => {
  const owner = await supplier('record-hold'); t.after(() => owner.close())
  const port: Port = {receive: pendingInput, emitBatch: async () => [], emit: () => new Promise<number>(() => {})}
  const started = Date.now()
  await assert.rejects(owner.devices[0]!.record(60, call(port)), /admission deadline/)
  assert.ok(Date.now() - started < 5000)
  assert.equal((await owner.devices[0]!.capture(320, call(port))).status, 'complete')
})
