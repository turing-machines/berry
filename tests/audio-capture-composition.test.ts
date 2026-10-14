import {test} from 'node:test'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {compose} from '../composition/compose.ts'
import {compositionLoader} from '../composition/native.ts'
import {buildFile} from '../composition/build.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import {NativeAudioComponent} from '../components/audio/native-component.ts'
import {AudioHelper} from '../components/audio/helper.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import type {AudioCaptureResult} from '../machine/audio.ts'
import type {Json} from '../machine/memory/value.ts'

test('capture composition retains original outcomes, reuses the finite library and never transcribes rejected coverage', async t => {
  const permissions = ['microphone.capture', 'audio.transcribe']
  const bundle = await buildFile(fileURLToPath(new URL('../bundles/audio-capture/package.yaml', import.meta.url)), permissions)
  for (const mode of ['complete', 'partial', 'lost', 'gap', 'asr-failed']) await t.test(mode, async t => {
    const helper = fileURLToPath(new URL('./fixtures/audio-helper.mjs', import.meta.url))
    const supplier = new NativeAudioComponent('microphone', {endpoints: [], maxSamples: 240000},
      new AudioHelper({command: process.execPath, args: [helper, mode === 'asr-failed' ? 'complete' : mode], files: [helper], platform: process.platform,
        description: 'Controlled capture supplier', sharing: 'shared'}, {PATH: process.env.PATH ?? ''}))
    await supplier.start()
    await supplier.discover(AbortSignal.timeout(10000))
    const runtime = new JavaScript(), store = new MemoryStore()
    let root = '', requests = 0
    const bindings = [...supplier.bindings, {id: 'audio.transcribe', version: 'controlled', tool: {
      definition: {name: 'audio.transcribe', description: 'Controlled finite ASR witness'},
      async execute(input: unknown) {
        requests++
        const capture = (await machine.details(root)).calls.find(call => call.target?.id === 'microphone.capture')!
        assert.equal(capture.outcome?.status, 'completed', 'Capture must be in History before ASR dispatch')
        const segment = (capture.outcome!.content as AudioCaptureResult).segment!
        assert.deepEqual(input, {pcm16: segment.pcm16})
        if (mode === 'asr-failed') return {isError: true, content: {reason: 'Controlled ASR failure', original: input}}
        return {isError: false, content: {samples: segment.samples, text: 'Observed finite speech', model: 'controlled', revision: 'one'}}
      },
    }}]
    let machine = await compose(store, bindings, 2, {load: compositionLoader(new ModelCatalog([]), permissions, runtime)})
    t.after(async () => {await supplier.close(); await machine.close(); await runtime.close()})
    const prepared = await machine.prepare(bundle, permissions), input = {device: supplier.devices[0]!.reference, samples: 320}
    root = await machine.invoke(prepared, 'capture_transcribe', input, {calls: 8, steps: 24, concurrency: 2, deadline: Date.now() + 10000})
    const outcome = await machine.run(root)
    assert.equal(outcome.status, 'completed', JSON.stringify(outcome))
    const result = outcome.content as {capture: {status: string; content: Json}; transcription: Json | null; complete: boolean; reason: string}
    const capture = machine.inspect(root).calls.find(call => call.target?.id === 'microphone.capture')!
    assert.deepEqual(result.capture, await machine.outcome(capture.outcome!))
    assert.equal(result.complete, mode === 'complete')
    const expectedRequests = mode === 'complete' || mode === 'asr-failed' ? 1 : 0
    assert.equal(requests, expectedRequests)
    assert.equal(machine.inspect(root).calls.filter(call => call.target?.id === 'microphone.capture').length, 1)
    if (mode === 'complete') assert.match(JSON.stringify(result.transcription), /Observed finite speech/)
    else if (mode === 'asr-failed') {
      const transcript = result.transcription as {content: {text: Json; complete: boolean; segments: {outcome: Json}[]}}
      assert.equal(transcript.content.complete, false)
      assert.equal(transcript.content.text, null)
      const original = machine.executions.flatMap(item => machine.inspect(item.id).calls)
        .find(call => call.target?.id === 'audio.transcribe')!.outcome
      assert.deepEqual(transcript.content.segments[0]!.outcome, await machine.outcome(original!))
    } else assert.equal(result.transcription, null)
    if (mode === 'gap') assert.match(result.reason, /discontinuity/)
    if (mode === 'partial') assert.equal((result.capture.content as AudioCaptureResult).segment!.samples, 2)
    const saved = await Array.fromAsync(store.read())
    await machine.close()
    machine = await compose(new MemoryStore(saved), bindings, 2, {load: compositionLoader(new ModelCatalog([]), permissions, runtime)})
    assert.deepEqual(await machine.outcome(machine.inspect(root).outcome!), outcome)
    assert.deepEqual(await machine.value(machine.inspect(root).input!), input)
    assert.equal(requests, expectedRequests, 'Reopening never repeats capture or ASR')
  })
})
