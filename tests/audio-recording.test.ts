import {test} from 'node:test'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {setTimeout as delay} from 'node:timers/promises'
import {NativeAudioInputs} from '../adapters/audio/inputs.ts'
import {AudioHelper} from '../adapters/audio/helper.ts'
import {audioFacilities} from '../adapters/audio/facilities.ts'
import {Microphone, audioRecordingInterface} from '../adapters/audio/microphone.ts'
import {captureFormat, type AudioRecording, type AudioRecordingResult, type AudioRecordingSegment} from '../adapters/audio/microphone-contract.ts'
import type {Value} from '../runtime/memory/value.ts'
import {audioCall} from './fixtures/audio-capture.ts'

const fixture = fileURLToPath(new URL('./fixtures/audio-helper.mjs', import.meta.url))
async function supplier(mode = 'complete') {
  const owner = new NativeAudioInputs('audio', {endpoints: [], maxSamples: 240000, recording: {maxSeconds: 60, segmentSamples: 16000}},
    new AudioHelper({command: process.execPath, args: [fixture, mode], files: [fixture], platform: process.platform,
      description: 'Controlled recording source', sharing: 'shared'}, {PATH: process.env.PATH ?? ''}))
  const {facilities} = await owner.start()
  await owner.discover(AbortSignal.timeout(10000))
  return {owner, facilities}
}
const call = (write: (value: Value) => Promise<void>): Parameters<AudioRecording['record']>[1] =>
  ({id: 'recording-use', signal: AbortSignal.timeout(10000), io: {read: () => new Promise(() => {}), write}})

test('an independent vendor supplies only the recording capability through the public SDK', async () => {
  class VendorDevice extends Microphone implements AudioRecording {
    readonly operations = Object.freeze({record: this.record.bind(this)})
    constructor() {super({package: 'vendor', id: 'input', identity: 'remote-scope', instance: 'current'},
      {kind: 'remote', identity: 'controlled-remote', description: 'Independent supplier'},
      {at: 1, name: 'Vendor input', presence: 'present', permission: 'unknown', continuity: 'logical-endpoint', detail: 'Controlled access'})}
    async record(seconds: number, use: Parameters<AudioRecording['record']>[1]): Promise<AudioRecordingResult> {
      use.signal.throwIfAborted()
      const samples = seconds * 16000
      await use.io.write({sequence: 0, offset: 0, segment: {
        device: this.reference, name: this.observation.name, use: use.id, format: captureFormat, samples,
        pcm16: Buffer.alloc(samples * 2).toString('base64'), packets: [{offset: 0, samples, position: '0', timestamp: '0', discontinuity: false, silent: true, timestampValid: false}],
        conversion: 'Controlled remote PCM', clocks: {offset: 'PCM samples', position: 'Controlled counter', timestamp: 'No clock observation'}, bufferSamples: 320,
      }})
      return {status: 'complete', reason: 'Controlled original use', stop: 'confirmed', drain: 'confirmed', discardedTailSamples: 0, samples, segments: 1}
    }
  }
  const device = new VendorDevice(), records: unknown[] = []
  const facilities = audioFacilities({id: 'vendor', microphone: ref => device.matches(ref) ? device.operations : undefined, discover: async () => {throw new Error('Unexpected discovery')}},
    'selected-vendor', {seconds: 1})
  const result = await audioCall(facilities, 'vendor.record', {device: device.reference, seconds: 1},
    async attachment => {records.push((await attachment.read(AbortSignal.timeout(5000))).value)})
  assert.equal(result.outcome?.status, 'completed')
  assert.equal(records.length, 1)
  assert.equal((result.outcome!.value as AudioRecordingResult).samples, 16000)
  assert.equal(device.interfaces.length, 1, 'Finite capture is not a required superclass or prerequisite')
})

test('one task-scoped recording publishes ordered original segments and excludes other use of that device', async t => {
  const {owner, facilities} = await supplier('record-gap'); t.after(() => owner.close())
  const {reference, interfaces} = owner.devices[0]!, device = owner.microphone(reference)!, segments: AudioRecordingSegment[] = []
  assert.ok(interfaces.some(item => item.name === audioRecordingInterface.name && item.version === audioRecordingInterface.version))
  const use = call(async value => {segments.push(value as AudioRecordingSegment)})
  const recording = device.record!(3, use)
  assert.equal((await device.capture(320, use)).status, 'refused')
  assert.equal((await device.record!(1, use)).status, 'refused')
  const result = await recording
  assert.deepEqual([result.status, result.samples, result.segments, result.stop, result.drain], ['complete', 48000, 3, 'confirmed', 'confirmed'])
  assert.deepEqual(segments.map(value => [value.sequence, value.offset]), [[0, 0], [1, 16000], [2, 32000]])
  for (const {segment} of segments) {
    assert.deepEqual(segment.device, reference); assert.equal(segment.use, 'recording-use')
    assert.equal(segment.packets[0]!.discontinuity, true, 'Never erase original gaps to certify recording quality')
    assert.equal(Buffer.from(segment.pcm16, 'base64').length, segment.samples * 2)
  }
  assert.equal((await device.capture(320, use)).status, 'complete')
  const stale = {...reference, instance: 'another-instance'}
  const refused = await audioCall(facilities, 'audio.record', {device: stale, seconds: 1})
  assert.equal((refused.outcome!.value as AudioRecordingResult).stop, 'not-started')
})

test('stop reaches the original native helper and preserves its admitted prefix and confirmed drain', async t => {
  const {owner, facilities} = await supplier('record-hold')
  t.after(() => owner.close())
  const result = await audioCall(facilities, 'audio.record', {device: owner.devices[0]!.reference, seconds: 60}, async attachment => {
    const prefix = (await attachment.read(t.signal)).value as AudioRecordingSegment
    assert.equal(prefix.segment.use, attachment.view.thread.call.id)
    assert.deepEqual([prefix.sequence, prefix.offset, prefix.segment.samples], [0, 0, 16000])
    const stop = await attachment.send({stop: true}, 'stop-once')
    assert.deepEqual(await attachment.send({stop: true}, 'stop-once'), stop)
    assert.equal((await attachment.read(t.signal)).done, true)
  })
  assert.equal(result.outcome?.status, 'failed')
  const final = result.outcome!.value as AudioRecordingResult
  assert.deepEqual([final.status, final.stop, final.drain, final.samples, final.segments], ['partial', 'confirmed', 'confirmed', 16000, 1])
})

test('lost terminal and changed sequence never turn the retained prefix into successful recording', async t => {
  for (const mode of ['record-lost', 'record-sequence', 'record-kind']) {
    const {owner} = await supplier(mode); t.after(() => owner.close())
    const segments: unknown[] = []
    const use = call(async value => {segments.push(value)})
    await assert.rejects(owner.microphone(owner.devices[0]!.reference)!.record!(3, use), /terminal|sequence/)
    assert.equal(segments.length, 1)
    assert.equal((segments[0] as AudioRecordingSegment).offset, 0)
  }
})

test('slow or failed admission stops bounded native delivery and releases the device', async t => {
  for (const mode of ['record-flood', 'complete']) {
    const {owner} = await supplier(mode); t.after(() => owner.close())
    let calls = 0
    const use = call(async () => {
      calls++; if (mode === 'complete') throw new Error('Controlled storage rejection')
      await delay(200)
    })
    await assert.rejects(owner.microphone(owner.devices[0]!.reference)!.record!(30, use), /queue|storage/)
    assert.ok(calls <= 2, 'No unbounded admission chain or replay after a failed publish')
    assert.equal((await owner.microphone(owner.devices[0]!.reference)!.capture(320, use)).status, 'complete')
  }
})

test('a stalled output admission cannot keep the native recording alive indefinitely', async t => {
  const {owner} = await supplier('record-hold'); t.after(() => owner.close())
  const use = call(() => new Promise<void>(() => {}))
  const started = Date.now()
  await assert.rejects(owner.microphone(owner.devices[0]!.reference)!.record!(60, use), /admission deadline/)
  assert.ok(Date.now() - started < 5000)
  assert.equal((await owner.microphone(owner.devices[0]!.reference)!.capture(320, use)).status, 'complete')
})
