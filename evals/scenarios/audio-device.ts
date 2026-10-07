import assert from 'node:assert/strict'
import {isDeepStrictEqual} from 'node:util'
import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'
import type {Execution} from '../../clients/shared/api.ts'
import type {DeviceReference} from '../../machine/device.ts'
import type {AudioCaptureResult} from '../../machine/audio.ts'
import {History} from '../../machine/history/history.ts'
import {BundleStore} from '../../adapters/stores/bundle.ts'
import {readEvent} from '../../machine/control/events.ts'
import {isObject} from '../../utils/object.ts'

// Explicit hardware input is mandatory. No model keys, OS privacy changes,
// global device disabling or implicit default microphone selection participate.
export default scenario({id: 'audio-device', version: '1', boundary: 'desktop', modelMode: 'none',
  description: 'Selected physical Windows microphone: finite capture, contention, cancellation and isolated backend loss.',
  timeoutMs: 180000, evidenceBytes: 33554432,
  async run(context) {
    assert.equal(typeof context.input.endpoint, 'string', 'Supply the explicitly authorized native microphone endpoint')
    const desktop = await DesktopDriver.open(context, {credentials: []})
    await desktop.run('evals/journeys/audio-device.ts', {endpoint: context.input.endpoint})
  },
  graders: [{id: 'physical-audio', version: '1', required: true, async assess(evidence, signal) {
    const names = ['complete', 'concurrent', 'contention', 'cancelled', 'after-cancel', 'before-loss', 'after-loss', 'restored', 'stale', 'fresh'] as const
    const observations = Object.fromEntries(await Promise.all(names.map(async name => [name, await evidence.json<Execution>('desktop/' + name)]))) as Record<typeof names[number], Execution>
    const selection = await evidence.json<{endpoint: string; reference: DeviceReference}>('desktop/selection')
    const bytes = await evidence.bytes('desktop/microphone.pcm')
    const native = await evidence.json<{pid: number; started: string}>('desktop/native-owner-before')
    const ended = await evidence.json<{pid: number; originalStart: string; currentStart: string}>('desktop/native-owner-after')
    const validCapture = (view: Execution, samples: number) => {
      const value = view.outcome?.content as AudioCaptureResult | undefined, segment = value?.segment
      if (view.outcome?.status !== 'completed' || value?.status !== 'complete' || value.stop !== 'confirmed' || value.drain !== 'confirmed'
        || !segment || segment.samples !== samples || Buffer.from(segment.pcm16, 'base64').length !== samples * 2
        || segment.format.encoding !== 'pcm_s16le' || segment.format.sampleRate !== 16000 || segment.format.channels !== 1
        || segment.device.id !== selection.reference.id || segment.device.identity !== selection.reference.identity) return false
      let offset = 0
      for (const packet of segment.packets) {
        if (packet.offset !== offset || packet.samples <= 0 || typeof packet.discontinuity !== 'boolean' || typeof packet.timestampValid !== 'boolean') return false
        offset += packet.samples
      }
      const call = view.calls.find(call => call.target?.id === 'windows-audio.capture')
      return offset === samples && call?.id === segment.use && isDeepStrictEqual(call.outcome?.content, value)
    }
    const entry = evidence.index.entries.find(item => item.name === 'desktop/history.bundle')!
    const history = await History.open(await BundleStore.open(evidence.stream(entry.name, signal), {bytes: entry.bytes, values: 200000}, signal),
      () => {throw new Error('Missing retained machine identity')})
    let cancellation: AudioCaptureResult | undefined
    const dispatches = new Map<string, number>()
    const cancelledCall = observations.cancelled.calls.find(call => call.target?.id === 'windows-audio.capture')!
    const lostCall = observations['before-loss'].calls.find(call => call.target?.id === 'windows-audio.capture')!
    try {
      for (const commit of history.commits) for (const value of commit.events) {
        if (!isObject(value) || typeof value.type !== 'string' || !/^(execution|call|port)\./.test(value.type)) continue
        const event = await readEvent(value, ref => history.value(ref))
        if (event.type === 'call.dispatched') dispatches.set(event.callId, (dispatches.get(event.callId) ?? 0) + 1)
        if (event.type === 'call.observed' && event.callId === cancelledCall.id) cancellation = event.outcome.content as AudioCaptureResult
      }
    } finally {await history.close()}
    const complete = observations.complete.outcome!.content as AudioCaptureResult
    const refused = (view: Execution) => {const value = view.outcome?.content as AudioCaptureResult | undefined
      return value?.status === 'refused' && value.stop === 'not-started' && value.drain === 'not-started' && value.segment === null}
    const afterLoss = observations['after-loss'].calls.find(call => call.id === lostCall.id)
    const passed = validCapture(observations.complete, 32000) && validCapture(observations.concurrent, 32000)
      && validCapture(observations['after-cancel'], 8000) && validCapture(observations.fresh, 8000)
      && Buffer.from(complete.segment!.pcm16, 'base64').equals(bytes)
      && refused(observations.contention) && refused(observations.stale)
      && observations.cancelled.outcome?.status === 'cancelled' && cancellation?.status === 'partial'
      && cancellation.stop === 'confirmed' && cancellation.drain === 'confirmed'
      && !!cancellation.segment && cancellation.segment.samples > 0 && cancellation.segment.samples < 240000
      && isDeepStrictEqual(cancellation.segment.device, selection.reference)
      && isDeepStrictEqual(observations.complete, observations.restored)
      && dispatches.get(lostCall.id) === 1 && afterLoss?.outcome?.status === 'unknown'
      && native.pid === ended.pid && native.started === ended.originalStart && ended.currentStart !== native.started
      && /^\d+$/.test(native.started) && (ended.currentStart === 'absent' || /^\d+$/.test(ended.currentStart))
      && [...dispatches.values()].every(count => count === 1)
    return {status: passed ? 'pass' : 'fail',
      explanation: 'Requires actual PCM and packet coverage, one owner per selected device, late native stop/drain after cancellation, unchanged retained completion, stale-reference refusal, original native process exit and uncertain host loss without redispatch. Process exit does not prove tail retention. No physical unplug, privacy revocation, acoustic accuracy, Linux hardware, macOS, ASR or continuous capture is certified.',
      evidence: ['desktop/selection', 'desktop/microphone.pcm', 'desktop/history.bundle', 'desktop/native-owner-before', 'desktop/native-owner-after', ...names.map(name => 'desktop/' + name)],
      metrics: {samples: complete.segment?.samples ?? 0, cancelledSamples: cancellation?.segment?.samples ?? 0,
        reportedGaps: complete.segment?.packets.filter(packet => packet.discontinuity).length ?? 0, lostDispatches: dispatches.get(lostCall.id) ?? 0}}
  }}],
})
