import {test} from 'node:test'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {setTimeout as delay} from 'node:timers/promises'
import {compose} from '../composition/compose.ts'
import {compositionLoader} from '../composition/native.ts'
import {buildFile} from '../composition/build.ts'
import {Communication} from '../composition/communication.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import type {Binding} from '../machine/control/step.ts'
import type {Machine} from '../machine/machine.ts'
import type {AudioRecordingSegment} from '../machine/audio.ts'
import {captureFormat} from '../machine/audio.ts'

const permissions = ['microphone.record', 'audio.transcribe', "machine.call.read", "machine.call.send"]
const device = {component: 'microphone', id: 'source', identity: 'scope', instance: 'test-input'}
const manifest = fileURLToPath(new URL('../bundles/audio-recording/package.yaml', import.meta.url))
const bundle = () => buildFile(manifest, permissions)

test('recording composition overlaps capture/ASR, preserves source order and reopens without replay', async t => {
  for (const mode of ['normal', 'asr-failed', 'asr-lost', 'crash', 'gap-stop', 'gap-process', 'backlog', 'malformed', 'long']) await t.test(mode, async t => {
    const runtime = new JavaScript(), clock = new SystemClock(), store = new MemoryStore()
    let machine: Machine, root = '', captureCalls = 0, asrCalls = 0, active = 0, peak = 0, stopped = false, ended = false
    const completion: number[] = [], originals: string[] = [], count = mode === 'long' ? 40 : mode === 'backlog' ? 12 : 4
    const samples = 48000
    const source: Binding = {id: 'microphone.record', version: 'independent-recording-vendor',
      port: {input: true, output: true, limits: {messages: 128, bytes: 16777216, pending: 1}}, tool: {
        definition: {name: 'microphone.record', description: 'Controlled independent recording supplier'},
        async execute(_input, call) {
          captureCalls++; let delivered = 0
          void call.port!.receive().then(message => {assert.deepEqual(message.content, {stop: true}); stopped = true}).catch(() => {})
          for (let sequence = 0; sequence < count && !stopped; sequence++) {
            const pcm16 = Buffer.alloc(samples * 2, sequence + 1).toString('base64'); originals.push(pcm16)
            const segment: AudioRecordingSegment = {sequence, offset: sequence * samples, segment: {
              device, name: 'Independent input', use: call.id, format: captureFormat, samples, pcm16,
              packets: [{offset: 0, samples, position: String(sequence * samples), timestamp: '1',
                discontinuity: mode.startsWith('gap') && sequence === 0, silent: false, timestampValid: true}],
              conversion: 'Controlled PCM', clocks: {offset: 'PCM samples', position: 'Source frames', timestamp: 'Controlled clock'}, bufferSamples: 320,
            }}
            await call.port!.emit({id: 'segment-' + sequence, kind: 'message', content: mode === 'malformed' ? {...segment, sequence: 9} : segment})
            delivered++
            if (mode === 'malformed') {
              const deadline = Date.now() + 3000
              while (!stopped && !call.signal.aborted && Date.now() < deadline) await delay(5)
              assert.ok(stopped, 'Malformed source output must request stop before waiting for source completion')
            }
            if (mode === 'crash') await delay(60000, undefined, {signal: call.signal})
            if (!mode.startsWith('gap') && mode !== 'malformed' && mode !== 'backlog') {
              while (!stopped && !call.signal.aborted && asrCalls < (mode === 'long' ? sequence : sequence === 0 ? 1 : 0)) await delay(5)
            }
            await delay(mode === 'backlog' ? 1 : 15, undefined, {signal: call.signal})
          }
          ended = true
          return {isError: stopped, content: {status: stopped ? 'partial' : 'complete', reason: 'Controlled use', stop: 'confirmed', drain: 'confirmed',
            discardedTailSamples: 0, segments: delivered, samples: delivered * samples}}
        },
      }}
    const asr: Binding = {id: 'audio.transcribe', version: 'independent-finite-asr', tool: {
      definition: {name: 'audio.transcribe', description: 'Controlled finite ASR with reversed completion order'},
      async execute(input, call) {
        const index = asrCalls++; active++; peak = Math.max(peak, active)
        if (index === 0 && !mode.startsWith('gap') && mode !== 'backlog') assert.equal(ended, false, 'Inference starts before capture completes')
        assert.equal((input as {pcm16: string}).pcm16, originals[index])
        const owner = machine.inspect(root), recording = owner.calls.find(call => call.target?.id === 'microphone.record')!
        const retained = (await machine.read(recording.id, 0, 128)).records.filter(record => record.direction === 'output')
        assert.ok(retained.some(record => (record.content as AudioRecordingSegment).segment.pcm16 === (input as {pcm16: string}).pcm16), 'Original audio must be durably admitted before inference')
        if (mode === 'crash') await delay(60000, undefined, {signal: call.signal})
        else if (mode === 'normal' && index === 0) {
          const deadline = Date.now() + 3000
          while (!completion.includes(1) && Date.now() < deadline) await delay(5)
          assert.ok(completion.includes(1), 'The second ASR must be able to complete while the first is pending')
        } else await delay(index % 2 === 0 ? 150 : 1)
        active--; completion.push(index)
        if (index === 0 && mode === 'asr-lost') throw new Error('Controlled missing inference result')
        return {isError: index === 0 && mode === 'asr-failed', content: {text: 'segment ' + index, samples, model: 'vendor', revision: '1'}}
      },
    }}
    const open = (store: MemoryStore) => compose(store, owner => {
      const communication = new Communication(owner, clock, permissions)
      return [source, asr, ...communication.bindings]
    }, 4, {load: compositionLoader(new ModelCatalog([]), permissions, runtime), clock})
    machine = await open(store)
    t.after(async () => {await machine.close(); await runtime.close()})
    const prepared = await machine.prepare(await bundle(), permissions)
    root = await machine.invoke(prepared, 'record_transcribe', {device, seconds: count * 3, parallelism: 2,
      maxPending: mode === 'backlog' ? 1 : 32, gapPolicy: mode === 'gap-stop' ? 'stop' : 'transcribe'},
    {calls: 512, steps: 2048, concurrency: 4, deadline: Date.now() + 45000})
    if (mode === 'crash') {
      const running = machine.run(root); void running.catch(() => {})
      const deadline = Date.now() + 5000
      while (!asrCalls && Date.now() < deadline) await delay(5)
      assert.equal(asrCalls, 1, 'Crash snapshot must include dispatched ASR and retained audio')
      const snapshot = await Array.fromAsync(store.read())
      await machine.close()
      machine = await open(new MemoryStore(snapshot))
    }
    const outcome = await machine.run(root)
    if (mode === 'malformed') {assert.equal(outcome.status, 'failed'); assert.equal(asrCalls, 0); assert.equal(stopped, true); return}
    assert.equal(outcome.status, 'completed', JSON.stringify(outcome))
    const report = outcome.content as any
    assert.equal(captureCalls, 1)
    const page = await machine.read(root, 0, 128)
    const records = page.records.filter(record => (record.content as any).type === 'recording.transcription').map(record => record.content as any)
    assert.deepEqual(records.map(record => record.source.sequence), Array.from({length: records.length}, (_, index) => index))
    assert.equal(records.length, report.segments)
    assert.ok(peak <= 2)
    if (mode === 'normal' || mode === 'long') {
      assert.equal(report.complete, true); assert.equal(report.transcribed, count); assert.equal(asrCalls, count)
      if (mode === 'long') assert.ok(originals.reduce((size, pcm) => size + pcm.length, 0) > 4 * 1024 * 1024, 'Total audio exceeds one guest envelope')
      else {assert.equal(peak, 2); assert.ok(completion.indexOf(1) < completion.indexOf(0))}
    } else {
      assert.equal(report.complete, false)
      if (mode === 'gap-stop') {assert.equal(asrCalls, 0); assert.ok(report.skipped > 0)}
      if (mode === 'gap-process') {assert.equal(report.reportedGaps, 1); assert.equal(asrCalls, count)}
      if (mode.startsWith('asr-')) {assert.ok(report.failed > 0); assert.ok(asrCalls <= 2); assert.equal(report.stop.reason, 'transcription-failure')}
      if (mode === 'crash') {
        assert.equal(captureCalls, 1); assert.equal(asrCalls, 1)
        assert.equal(report.sourceOutcome.status, 'unknown'); assert.equal(report.failed, 1)
        assert.equal(report.transcribed, 0)
        return
      }
      if (mode === 'backlog') assert.equal(report.stop.reason, 'retained-backlog')
    }
    const saved = await Array.fromAsync(store.read()), before = {captureCalls, asrCalls}
    await machine.close(); machine = await open(new MemoryStore(saved))
    assert.deepEqual(await machine.run(root), outcome)
    assert.deepEqual(await machine.read(root, 0, 128), page)
    assert.deepEqual({captureCalls, asrCalls}, before)
  })
})
