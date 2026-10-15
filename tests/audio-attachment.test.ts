import {test} from 'node:test'
import assert from 'node:assert/strict'
import {AudioAttachment, type AudioFrame, type AudioIO} from '../machine/audio-attachment.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {audioAttachments} from '../composition/realtime-audio.ts'
import {realtimeAudioBinding, RealtimeAudioResource, type RealtimeAudioConnection} from '../machine/realtime-audio.ts'
import {targetOf} from '../machine/control/step.ts'
import type {Machine} from '../machine/machine.ts'

const scope = {invocation: 'model', sender: 'send', source: 'transport', milliseconds: 20}
const frame = (sequence: number): AudioFrame => ({track: 'audio', sequence, epoch: 0, position: sequence * 480,
  receivedAt: sequence * 10, format: {encoding: 'pcm_s16le', sampleRate: 48000, channels: 1}, samples: new Int16Array(480).fill(sequence)})
function fixture(frames = [frame(0), frame(1)]) {
  const writes: Int16Array[] = [], done = Promise.withResolvers<void>()
  let generation = 0, released = false
  const io: AudioIO = {writable: async () => {}, drain: async () => {}, done: done.promise, get generation() {return generation}, receive: async () => frames.shift(),
    write: (samples, expected) => {if (expected !== generation) return {status: 'stale', generation}; writes.push(samples); return {status: 'accepted', generation}},
    cut: async () => ({generation: ++generation})}
  const clock = {now: () => 0, wait: (ms: number, signal?: AbortSignal) => ms === 10 ? Promise.resolve() : new SystemClock().wait(ms, signal)}
  const attachment = new AudioAttachment(scope, io, clock, new AbortController().signal, () => {released = true})
  return {attachment, io, writes, done, released: () => released}
}

test('attachment retains exact frame facts, converts delivery PCM and fences its released producer', async () => {
  const f = fixture()
  const input = await f.attachment.capture()
  assert.equal(input.complete, true); assert.deepEqual(input.frames.map(frame => frame.sequence), [0, 1])
  await assert.rejects(f.attachment.capture(), /already consumed/)
  await f.attachment.play(Int16Array.from([100, 200, -200]))
  assert.deepEqual([...f.writes[0]!.slice(0, 6)], [100, 150, 200, 0, -200, -200])
  assert.ok(f.writes[0]!.slice(6).every(value => value === 0))
  assert.equal((f.attachment.observation() as any).padded_samples, 474)
  await f.attachment.close(); await f.attachment.close()
  assert.equal(f.io.generation, 1); assert.equal(f.released(), true)
  await assert.rejects(f.attachment.play(new Int16Array(240)), /closed/)
})

test('gaps, actual format changes, output fencing and source loss never trigger retries', async () => {
  for (const bad of [frame(2), {...frame(1), epoch: 1}, {...frame(1), format: {...frame(1).format, channels: 2}}]) {
    const f = fixture([frame(0), bad])
    const captured = await f.attachment.capture()
    assert.equal(captured.complete, false); assert.equal(captured.frames[1], bad)
    await f.attachment.close()
  }
  const f = fixture()
  await f.io.cut()
  await assert.rejects(f.attachment.play(new Int16Array(240)), /stale/)
  assert.equal(f.writes.length, 0)
  f.done.resolve(); await f.done.promise
  await assert.rejects(f.attachment.play(new Int16Array(240)), /ended/)
  await f.attachment.close()
})

test('streaming conversion preserves interpolation across arbitrary provider chunk boundaries', async () => {
  const samples = Int16Array.from({length: 977}, (_, i) => Math.round(10000 * Math.sin(i / 7)))
  const expected = fixture(), streamed = fixture()
  await expected.attachment.play(samples)
  streamed.attachment.startOutput(2000)
  for (let i = 0; i < samples.length; i += 73) streamed.attachment.write(samples.slice(i, i + 73))
  await streamed.attachment.finishOutput()
  assert.deepEqual(streamed.writes, expected.writes)
  assert.equal((streamed.attachment.observation() as any).output_pending_samples, 0)
  await expected.attachment.close(); await streamed.attachment.close()
})

test('output waits for transport credits and final local release without a second pacing clock', async () => {
  const f = fixture(), credit = Promise.withResolvers<void>(), drained = Promise.withResolvers<void>()
  let credits = 0, finished = false, draining = false
  f.io.writable = async () => {if (++credits === 2) await credit.promise}
  f.io.drain = async () => {draining = true; await drained.promise}
  const playing = f.attachment.play(new Int16Array(480).fill(123)).then(() => {finished = true})
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.writes.length, 1); assert.equal(finished, false); assert.equal(draining, false)
  credit.resolve()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.writes.length, 2); assert.equal(draining, true); assert.equal(finished, false)
  drained.resolve(); await playing
  assert.equal(finished, true)
  await f.attachment.close()
})

test('interruption while waiting for output credit cannot submit discarded samples under the new generation', async () => {
  const f = fixture(), waiting = Promise.withResolvers<void>(), ready = Promise.withResolvers<void>()
  let first = true
  f.io.writable = async () => {if (first) {first = false; ready.resolve(); await waiting.promise}}
  f.attachment.startOutput(2400)
  f.attachment.write(new Int16Array(960).fill(111))
  await ready.promise
  await f.attachment.interruptOutput()
  f.attachment.write(new Int16Array(240).fill(222))
  waiting.resolve()
  await f.attachment.finishOutput()
  assert.equal(f.writes.length, 1)
  assert.ok(f.writes[0]!.every(sample => sample === 222))
  assert.equal((f.attachment.observation() as any).output_discarded_samples, 960)
  await f.attachment.close()
})

test('streaming output pressure is terminal and close wakes an idle renderer', async () => {
  const f = fixture()
  f.attachment.startOutput(480)
  f.attachment.write(new Int16Array(481))
  await f.attachment.outputFailed
  await assert.rejects(f.attachment.finishOutput(), /buffer exhausted/)
  assert.equal(f.writes.length, 0)
  await f.attachment.close()
  const idle = fixture()
  idle.attachment.startOutput(480)
  await idle.attachment.close()
  assert.equal(idle.released(), true)
})

test('a complete bounded speech burst may exceed five seconds while transport readiness is pending', async () => {
  const f = fixture(), ready = Promise.withResolvers<void>()
  f.io.writable = () => ready.promise
  f.attachment.startOutput(1048576)
  // Eight seconds arrives before the output owner releases any credit.
  const source = new Int16Array(192000).fill(123)
  for (let offset = 0; offset < source.length; offset += 24000) f.attachment.write(source.slice(offset, offset + 24000))
  assert.equal((f.attachment.observation() as any).output_error, null)
  assert.equal((f.attachment.observation() as any).output_pending_samples, source.length)
  ready.resolve()
  await f.attachment.finishOutput()
  assert.equal(f.writes.length, 800)
  assert.ok(f.writes.every(frame => frame.every(sample => sample === 123)))
  await f.attachment.close()
  const bounded = fixture()
  assert.throws(() => bounded.attachment.startOutput(1048577), /allowance/)
  await bounded.attachment.close()
})

test('turn boundaries flush their own tails and interruption fences queued audio without ending input', async () => {
  const f = fixture()
  f.attachment.startOutput(4800)
  f.attachment.write(Int16Array.from([100, 200, 300])); f.attachment.flushOutput()
  f.attachment.write(Int16Array.from([-100, -200, -300])); f.attachment.flushOutput()
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
  assert.deepEqual([...f.writes[0]!.slice(0, 6)], [100, 150, 200, 250, 300, 300])
  assert.deepEqual([...f.writes[1]!.slice(0, 6)], [-100, -150, -200, -250, -300, -300])
  f.attachment.write(new Int16Array(2400).fill(111))
  const observation = await f.attachment.interruptOutput() as any
  assert.ok(observation.output_discarded_samples > 0)
  assert.equal(observation.output_generation, 1)
  assert.equal((await f.attachment.capture()).complete, true)
  f.attachment.write(new Int16Array(240).fill(222))
  await f.attachment.finishOutput()
  assert.equal(f.writes.at(-1)![0], 222)
  await f.attachment.close()
})

test('attachment admission uses exact frozen child Targets, not root membership or a service identifier', async () => {
  const f = fixture()
  let claimed = 0
  class Resource extends RealtimeAudioResource {
    readonly name = 'rtc'; readonly version = '1'
    constructor() {super('rtc', 'audio', 'controlled-transport')}
    async validate() {}
    async start(): Promise<RealtimeAudioConnection> {throw new Error('Unused')}
    connection(id: string) {return id === 'transport' ? {attach: () => {claimed++; return f.attachment}} as unknown as RealtimeAudioConnection : undefined}
  }
  const resource = new Resource(), original = targetOf(realtimeAudioBinding(resource))
  const view = {id: 'owner', rootId: 'shared-root', calls: [
    {id: 'transport', target: original, outcome: null}, {id: 'model', target: {id: 'model'}, outcome: null}]}
  let sender: any = view
  const machine = {queries: {atCall: async (id: string) => id === 'send' ? sender : view}} as unknown as Machine
  const resolve = audioAttachments(machine, [resource]), signal = new AbortController().signal
  sender = {...view, id: 'sibling'}
  await assert.rejects(resolve(scope, signal), /consumer owned by its admitted sender/)
  sender = {...view, calls: [{...view.calls[0], target: {...original, version: 'predecessor'}}, view.calls[1]]}
  await assert.rejects(resolve(scope, signal), /original audio Target/)
  sender = {...view, calls: [{...view.calls[0], outcome: {status: 'completed'}}, view.calls[1]]}
  await assert.rejects(resolve(scope, signal), /neither an owned live child/)
  sender = view
  await assert.rejects(resolve({...scope, source: 'service:transport'}, signal), /neither an owned live child/)
  assert.equal(claimed, 0)
  assert.equal(await resolve(scope, signal), f.attachment)
  assert.equal(claimed, 1)
  const child = {id: 'voice', rootId: 'shared-root', parentCallId: 'voice-call', input: 'original-input', calls: [view.calls[1]]}
  let loan: any = {audio: {call: 'transport', milliseconds: scope.milliseconds}}
  const borrowing = audioAttachments({queries: {atCall: async (id: string) => id === 'voice-call' ? view : child},
    value: async () => loan} as unknown as Machine, [resource])
  assert.equal(await borrowing(scope, signal), f.attachment)
  loan = {audio: {call: 'transport', milliseconds: scope.milliseconds - 10}}
  await assert.rejects(borrowing(scope, signal), /neither an owned live child/)
  loan = {audio: {call: 'sibling', milliseconds: scope.milliseconds}}
  await assert.rejects(borrowing(scope, signal), /neither an owned live child/)
  loan = null
  await assert.rejects(borrowing(scope, signal), /neither an owned live child/)
  await f.attachment.close()
})

test('audio attachment joins release reentered from its cancellation signal', async () => {
  let cuts = 0, releases = 0, reentrant: Promise<void> | undefined
  const done = Promise.withResolvers<void>()
  const io: AudioIO = {done: done.promise, generation: 0, receive: async () => undefined,
    writable: async () => {}, drain: async () => {}, write: () => ({status: 'accepted', generation: 0}),
    cut: async () => ({generation: ++cuts})}
  const attachment = new AudioAttachment({invocation: 'model', sender: 'send', source: 'transport', milliseconds: 20},
    io, new SystemClock(), new AbortController().signal, () => {releases++})
  attachment.signal.addEventListener('abort', () => {reentrant = attachment.close()}, {once: true})
  const original = attachment.close()
  await original
  await reentrant
  done.resolve()
  assert.equal(cuts, 1, 'One admitted attachment owns one output cut')
  assert.equal(releases, 1, 'A repeated release cannot relinquish a later attachment')
  assert.equal(original, reentrant)
})
