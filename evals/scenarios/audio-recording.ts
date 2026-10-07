import assert from 'node:assert/strict'
import {isDeepStrictEqual} from 'node:util'
import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'
import type {Execution, Page} from '../../clients/shared/api.ts'
import type {AudioRecordingResult, AudioRecordingSegment} from '../../machine/audio.ts'
import type {DeviceReference} from '../../machine/device.ts'
import {History} from '../../machine/history/history.ts'
import {BundleStore} from '../../adapters/stores/bundle.ts'
import {readEvent} from '../../machine/control/events.ts'
import {isObject} from '../../utils/object.ts'

export default scenario({id: 'audio-recording', version: '1', boundary: 'desktop', modelMode: 'none',
  description: 'Twenty-second single-owner Windows recording with retained segments, explicit stop and host loss.',
  timeoutMs: 180000, evidenceBytes: 33554432,
  async run(context) {
    assert.equal(typeof context.input.endpoint, 'string', 'Supply the explicitly authorized microphone endpoint')
    const desktop = await DesktopDriver.open(context, {credentials: []})
    await desktop.run('evals/journeys/audio-recording.ts', {endpoint: context.input.endpoint})
  },
  graders: [{id: 'continuous-use', version: '1', required: true, async assess(evidence, signal) {
    const selection = await evidence.json<{device: DeviceReference}>('desktop/selection')
    const complete = await evidence.json<Execution>('desktop/complete'), stopped = await evidence.json<Execution>('desktop/stopped')
    const lost = await evidence.json<Execution>('desktop/lost'), before = await evidence.json<Execution>('desktop/lost-before')
    const pages = await Promise.all(['complete-first', 'complete-output', 'stopped-first', 'stopped-output', 'lost-first', 'lost-output', 'restored-output'].map(name => evidence.json<Page>('desktop/' + name)))
    const [early, full, stopEarly, stopFull, lostEarly, lostFull, restored] = pages as [Page, Page, Page, Page, Page, Page, Page]
    const originalOwner = await evidence.json<{pid: number; started: string}[]>('desktop/native-first')
    const sameOwner = await evidence.json('desktop/native-later')
    const end = complete.outcome?.content as AudioRecordingResult, stop = stopped.outcome?.content as AudioRecordingResult
    const use = (view: Execution) => view.calls.find(call => call.target?.id === 'windows-audio.record')!
    let gaps = 0
    const coverage = (page: Page, id: string) => {
      let sequence = 0, offset = 0
      for (const record of page.records.filter(record => record.direction === 'output')) {
        const value = record.content as AudioRecordingSegment, segment = value.segment
        assert.equal(value.sequence, sequence++); assert.equal(value.offset, offset)
        assert.deepEqual(segment.device, selection.device); assert.equal(segment.use, id)
        assert.equal(segment.format.encoding, 'pcm_s16le'); assert.equal(segment.format.sampleRate, 16000); assert.equal(segment.format.channels, 1)
        assert.equal(Buffer.from(segment.pcm16, 'base64').length, segment.samples * 2)
        let packetOffset = 0
        for (const packet of segment.packets) {assert.equal(packet.offset, packetOffset); packetOffset += packet.samples; if (packet.discontinuity) gaps++}
        assert.equal(packetOffset, segment.samples); offset += segment.samples
      }
      return {samples: offset, segments: sequence}
    }
    const totals = coverage(full, use(complete).id), stopTotals = coverage(stopFull, use(stopped).id)
    const retained = coverage(lostFull, use(lost).id)
    const entry = evidence.index.entries.find(value => value.name === 'desktop/history.bundle')!
    const history = await History.open(await BundleStore.open(evidence.stream(entry.name, signal), {bytes: entry.bytes, values: 200000}, signal), () => {throw new Error('Missing machine identity')})
    const dispatches = new Map<string, number>(), outputs = new Map<string, unknown[]>()
    try {
      for (const commit of history.commits) for (const value of commit.events) {
        if (!isObject(value) || typeof value.type !== 'string' || !/^(execution|call|port)\./.test(value.type)) continue
        const event = await readEvent(value, ref => history.value(ref))
        if (event.type === 'call.dispatched') dispatches.set(event.callId, (dispatches.get(event.callId) ?? 0) + 1)
        if (event.type === 'port.message' && event.message.direction === 'output') {
          const values = outputs.get(event.portId) ?? []; values.push(await history.value(event.message.content)); outputs.set(event.portId, values)
        }
      }
    } finally {await history.close()}
    const prefix = (a: Page, b: Page) => a.outcome === null && a.records.length > 0 && isDeepStrictEqual(a.records, b.records.slice(0, a.records.length))
    const passed = end?.status === 'complete' && end.samples === 320000 && end.stop === 'confirmed' && end.drain === 'confirmed'
      && totals.samples === end.samples && totals.segments === end.segments && end.segments > 1
      && stop?.status === 'partial' && stop.stop === 'confirmed' && stop.drain === 'confirmed'
      && stopTotals.samples === stop.samples && stop.samples > 0 && stop.samples < 320000
      && prefix(early, full) && prefix(stopEarly, stopFull) && prefix(lostEarly, lostFull)
      && before.outcome === null && use(lost).outcome?.status === 'unknown' && retained.samples > 0
      && isDeepStrictEqual(full, restored) && isDeepStrictEqual(complete, await evidence.json('desktop/restored-complete'))
      && originalOwner.length === 1 && Number.isSafeInteger(originalOwner[0]!.pid) && /^\d+$/.test(originalOwner[0]!.started) && isDeepStrictEqual(originalOwner, sameOwner)
      && [complete, stopped, lost].every(view => dispatches.get(use(view).id) === 1)
      && [[complete, full], [stopped, stopFull], [lost, lostFull]].every(([view, page]) => isDeepStrictEqual(outputs.get(use(view as Execution).id), (page as Page).records.filter(record => record.direction === 'output').map(record => record.content)))
    return {status: passed ? 'pass' : 'fail', explanation: 'Requires retained intermediate PCM before completion, one native process across segment boundaries, ordered coverage, stop/drain, unchanged prior results and unknown interrupted work with one dispatch. Original gaps remain; this does not certify gap-free audio, ASR, physical unplug, Linux hardware, macOS, synchronized tracks or unattended service lifetime.',
      evidence: ['desktop/history.bundle', 'desktop/complete-output', 'desktop/stopped-output', 'desktop/lost-output', 'desktop/native-first', 'desktop/native-later'],
      metrics: {samples: totals.samples, segments: totals.segments, stoppedSamples: stopTotals.samples, lostRetainedSamples: retained.samples, reportedGaps: gaps}}
  }}],
})
