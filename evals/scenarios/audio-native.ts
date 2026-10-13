import assert from 'node:assert/strict'
import {readFile, writeFile, realpath} from 'node:fs/promises'
import {join, resolve, relative} from 'node:path'
import {fileURLToPath} from 'node:url'
import {isDeepStrictEqual} from 'node:util'
import {createServer} from 'node:net'
import {createHash, randomUUID} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {scenario} from '../scenario.ts'
import {ProcessDriver} from '../drivers/process.ts'
import {FileStore} from '../../adapters/stores/file.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {JavaScript} from '../../adapters/code/javascript.ts'
import {History} from '../../machine/history/history.ts'
import {State} from '../../machine/history/state.ts'
import {Control} from '../../machine/control/control.ts'
import {Bindings} from '../../machine/control/bindings.ts'
import {Installations} from '../../machine/installations.ts'
import {Machine} from '../../machine/machine.ts'
import {Usage} from '../../machine/usage.ts'
import {ModelCatalog} from '../../machine/models/catalog.ts'
import {AlsaAudioComponent} from '../../components/audio/alsa-component.ts'
import {ModelServerClient} from '../../components/model-server/client.ts'
import {ModelServerTranscription} from '../../components/model-server/transcription.ts'
import {compositionLoader} from '../../composition/native.ts'
import {buildFile} from '../../composition/build.ts'
import {Communication} from '../../composition/communication.ts'
import type {AudioCaptureResult, AudioRecordingSegment} from '../../machine/audio.ts'
import type {CallDetails as Call} from '../../machine/control/call.ts'
import type {Json} from '../../machine/memory/value.ts'
import {isObject} from '../../utils/object.ts'

type Speech = {source: string; source_sha256: string; pcm_sha256: string; samples: number; reference: string; scope: string}
type Result = {execution: string; revision: string; source: Speech; exactCapture: boolean; samples: number;
  text: string; captureCalls: number; transcriptionCalls: number; elapsedMs: number; restored: boolean}
type RecordingResult = {recording: true; execution: string; revision: string; elapsedMs: number}
type RecordingOutput = {source: {sequence: number; offset: number; samples: number}; gaps: number;
  transcription: {status: string; content: {complete: boolean; text: string}}}
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

// Contract/integration acceptance on an explicit synthetic device input. This
// never opens a microphone, downloads a model or connects to an existing server.
export default scenario({
  id: 'audio-native', version: '2', description: 'Real ALSA software capture or recording and local Parakeet through ordinary retained compositions.',
  boundary: 'contract', modelMode: 'live', timeoutMs: 300000, evidenceBytes: 67108864,
  async run(context) {
    assert.equal(process.platform, 'linux', 'This native witness requires Linux ALSA')
    assert.equal(typeof context.input.provision, 'string', 'Supply the already provisioned evaluation dependency directory')
    const provision = await realpath(resolve(context.input.provision as string))
    const dependencies = await realpath(fileURLToPath(new URL('../../node_modules', import.meta.url)))
    assert.ok(!relative(dependencies, provision).startsWith('..') && provision !== dependencies,
      'Evaluation dependencies must reside in the existing read-only dependency mount; no extra host path is exposed')
    const artifacts = JSON.parse(await readFile(join(provision, 'artifacts.json'), 'utf8'))
    const speech = JSON.parse(await readFile(join(provision, 'speech.json'), 'utf8')) as Speech
    const pcm = await readFile(join(provision, 'speech.pcm'))
    const recording = context.input.recording === true
    assert.equal(hash(pcm), speech.pcm_sha256)
    assert.equal(pcm.length, speech.samples * 2)
    assert.ok(speech.samples > 0 && speech.samples <= 240000 && speech.reference.trim())
    if (recording) assert.ok(speech.samples >= 16000 && speech.samples <= 224000 && speech.samples % 16000 === 0,
      'Recording input requires an exact whole-second segment within the supplier target bound')
    await context.evidence.json('source', speech)
    await context.evidence.json('artifacts', artifacts)
    await context.evidence.save('original.pcm', pcm, 'application/octet-stream')
    const fixture = join(context.workspace, 'speech.pcm'), alsa = join(context.workspace, 'alsa.conf')
    await writeFile(fixture, recording ? Buffer.concat([pcm, pcm]) : pcm)
    await writeFile(alsa, 'pcm.berry_speech { type file slave.pcm { type null } file "/dev/null" infile '
      + JSON.stringify(fixture) + ' format "raw" hint { show on description "Isolated known speech input" } }\n')
    const socket = createServer()
    await new Promise<void>(resolve => socket.listen(0, '127.0.0.1', resolve))
    const port = (socket.address() as {port: number}).port
    await new Promise<void>(resolve => socket.close(() => resolve()))
    const configuration = join(context.workspace, 'server.json')
    await writeFile(configuration, JSON.stringify({port, models: {models: [{id: 'speech', backend: 'parakeet', options: {
      directory: join(provision, 'models'), weights_sha256: artifacts.weights.sha256, tokenizer_sha256: artifacts.tokenizer.sha256,
      device: 'cpu', threads: 2, quantize: 'none'}, capacity: {slots: 1, batch: 1, queue: 2, gather_ms: 0}}]}}))
    await context.evidence.save('server-configuration', await readFile(configuration), 'application/json')
    const serverProcess = await ProcessDriver.start(context, 'asr', join(provision, 'venv/bin/python'),
      [fileURLToPath(new URL('../fixtures/audio-model-server.py', import.meta.url)), configuration,
        fileURLToPath(new URL('../../components/model-server/service', import.meta.url))])
    let exit: unknown
    void serverProcess.done.then(value => {exit = value})
    const client = new ModelServerClient({url: 'http://127.0.0.1:' + port, secret: 'ASR'},
      {version: 'isolated-trial', async use() {return {value: 'berry-isolated-audio-evaluation', version: 'isolated-trial'}}}, 'isolated-trial')
    context.defer('model client', async () => client.close())
    let revision: string | undefined
    while (!revision) {
      context.signal.throwIfAborted()
      assert.equal(exit, undefined, 'The isolated model server exited before readiness: ' + JSON.stringify(exit))
      const models = await client.catalog(context.signal).catch(() => undefined)
      if (models) {
        const model = models.find(item => isObject(item) && item.id === 'speech')
        assert.ok(isObject(model) && model.ready && typeof model.revision === 'string', JSON.stringify(models))
        revision = model.revision
      } else await delay(200, undefined, {signal: context.signal})
    }
    await context.evidence.save('runtime', await readFile(join(context.workspace, 'runtime.json')), 'application/json')
    const clock = new SystemClock(), supplier = new AlsaAudioComponent({clock,
      environment: {PATH: '/usr/bin:/bin', HOME: context.profile, ALSA_CONFIG_PATH: alsa}},
    {id: 'microphone', version: 1, selection: {package: AlsaAudioComponent.package, enabled: true, dependencies: {},
      configuration: {endpoints: ['berry_speech'], maxSamples: 240000,
        ...(recording ? {recording: {maxSeconds: 30, segmentSamples: speech.samples}} : {})}}})
    context.defer('capture supplier', () => supplier.close())
    await supplier.start()
    const inventory = await supplier.discover(context.signal)
    await context.evidence.json('devices', inventory)
    assert.equal(inventory.complete, true)
    assert.equal(inventory.devices.length, 1)
    const model = new ModelServerTranscription('audio', 'transcribe', client, 'speech', revision)
    const runtime = new JavaScript(), path = join(context.directory, 'machine.sqlite')
    context.defer('code runtime', () => runtime.close())
    const permissions = recording ? ['microphone.record', 'audio.transcribe', "machine.call.read", "machine.call.send"] : ['microphone.capture', 'audio.transcribe']
    const open = async () => {
      const history = await History.open(new FileStore(path), randomUUID, {log: context.log}), state = new State(history), usage = new Usage(state, history.revision, undefined, context.log)
      const catalog = new ModelCatalog([model], [], usage), bindings = new Bindings([...supplier.bindings, ...catalog.bindings])
      const installations = await Installations.open(history, bindings, state)
      const machine = new Machine(await Control.open(history, bindings, clock, recording ? 4 : 2, context.log), installations, state)
      if (recording) bindings.prepare(new Communication(machine, clock, permissions).bindings)()
      await installations.bind(compositionLoader(catalog, permissions, runtime))
      return {machine, history, usage}
    }
    let owner = await open()
    context.defer('machine', () => owner.machine.close())
    context.collect('history', async () => {
      await context.evidence.save('history.bundle', owner.history.exportStream(undefined,
        {bytes: context.evidence.remainingBytes, values: 100000}), 'application/json')
      await context.evidence.json('usage', await owner.usage.read())
    })
    const bundle = await buildFile(fileURLToPath(new URL(recording ? '../../bundles/audio-recording/package.yaml' : '../../bundles/audio-capture/package.yaml', import.meta.url)), permissions)
    await context.evidence.save('composition.bundle', bundle, 'application/json')
    const root = await owner.machine.prepare(bundle, permissions)
    if (recording) {
      const execution = await owner.machine.invoke(root, 'record_transcribe', {device: inventory.devices[0]!.device.reference,
        seconds: speech.samples * 2 / 16000, parallelism: 2, maxPending: 4, gapPolicy: 'stop'},
      {calls: 48, steps: 160, concurrency: 4, deadline: Math.min(context.deadline, Date.now() + 120000)})
      const started = performance.now(), outcome = await owner.machine.run(execution), elapsedMs = performance.now() - started
      await context.evidence.json('outcome', outcome)
      assert.equal(outcome.status, 'completed', JSON.stringify(outcome))
      assert.equal((outcome.content as {complete: boolean}).complete, true, JSON.stringify(outcome))
      const calls = (await Promise.all(owner.machine.executions.filter(item => item.rootId === execution).map(item => owner.machine.details(item.id)))).flatMap(item => item.calls)
      const captures = calls.filter(call => call.target?.id === 'microphone.record'), transcripts = calls.filter(call => call.target?.id === 'audio.transcribe')
      assert.equal(captures.length, 1); assert.equal(transcripts.length, 2)
      const source = await owner.machine.read(captures[0]!.id, 0, 8), output = await owner.machine.read(execution, 0, 8)
      await context.evidence.json('calls', calls as unknown as Json)
      await context.evidence.json('source-port', source as unknown as Json)
      await context.evidence.json('output-port', output as unknown as Json)
      await context.evidence.json('asr-inputs', await Promise.all(transcripts.map(call => owner.machine.value(call.args!))))
      const recorded = source.records.filter(record => record.direction === 'output').map(record => record.content as AudioRecordingSegment)
      await context.evidence.save('captured.pcm', Buffer.concat(recorded.map(record => Buffer.from(record.segment.pcm16, 'base64'))), 'application/octet-stream')
      await owner.machine.close(); owner = await open()
      assert.deepEqual(await owner.machine.run(execution), outcome)
      await context.evidence.json('restored-outcome', (await owner.machine.details(execution)).outcome)
      await context.evidence.json('restored-calls', (await Promise.all(owner.machine.executions.filter(item => item.rootId === execution).map(item => owner.machine.details(item.id)))).flatMap(item => item.calls) as unknown as Json)
      await context.evidence.json('restored-source-port', await owner.machine.read(captures[0]!.id, 0, 8) as unknown as Json)
      await context.evidence.json('restored-output-port', await owner.machine.read(execution, 0, 8) as unknown as Json)
      await context.evidence.json('result', {recording: true, execution, revision, elapsedMs} satisfies RecordingResult)
      return
    }
    const execution = await owner.machine.invoke(root, 'capture_transcribe', {device: inventory.devices[0]!.device.reference, samples: speech.samples},
      {calls: 8, steps: 24, concurrency: 2, deadline: Math.min(context.deadline, Date.now() + 120000)})
    const started = performance.now(), outcome = await owner.machine.run(execution), elapsedMs = performance.now() - started
    await context.evidence.json('outcome', outcome)
    assert.equal(outcome.status, 'completed', JSON.stringify(outcome))
    const value = outcome.content as {complete: boolean; capture: {content: AudioCaptureResult};
      transcription: {content: {text: string; segments: {outcome: {content: {revision: string}}}[]}}}
    assert.equal(value.complete, true, JSON.stringify(outcome))
    const captured = value.capture.content.segment!
    const captureCalls = owner.machine.inspect(execution).calls.filter(call => call.target?.id === 'microphone.capture')
    const children = owner.machine.executions.filter(item => item.rootId === execution)
    const calls = (await Promise.all(children.map(item => owner.machine.details(item.id)))).flatMap(item => item.calls)
    const transcriptionCalls = calls.filter(call => call.target?.id === 'audio.transcribe')
    await context.evidence.json('calls', calls as unknown as Json)
    assert.equal(captureCalls.length, 1)
    assert.equal(transcriptionCalls.length, 1)
    assert.deepEqual(await owner.machine.value(transcriptionCalls[0]!.args!), {pcm16: captured.pcm16})
    assert.equal(value.transcription.content.segments[0]!.outcome.content.revision, revision)
    await context.evidence.save('captured.pcm', Buffer.from(captured.pcm16, 'base64'), 'application/octet-stream')
    const exactCapture = captured.pcm16 === pcm.toString('base64')
    assert.equal(exactCapture, true, 'The real ALSA path must retain exactly the known source bytes')
    await owner.machine.close(); owner = await open()
    assert.deepEqual((await owner.machine.details(execution)).outcome, outcome)
    await context.evidence.json('restored-outcome', (await owner.machine.details(execution)).outcome)
    await context.evidence.json('restored-calls', (await Promise.all(owner.machine.executions.filter(item => item.rootId === execution).map(item => owner.machine.details(item.id)))).flatMap(item => item.calls) as unknown as Json)
    const result: Result = {execution, revision, source: speech, exactCapture, samples: captured.samples,
      text: value.transcription.content.text, captureCalls: captureCalls.length, transcriptionCalls: transcriptionCalls.length,
      elapsedMs, restored: true}
    await context.evidence.json('result', result)
  },
  graders: [{id: 'native-audio-asr', version: '2', required: true, async assess(evidence) {
    const result = await evidence.json<Result | RecordingResult>('result')
    const source = await evidence.json<Speech>('source')
    const original = await evidence.bytes('original.pcm'), captured = await evidence.bytes('captured.pcm')
    const calls = await evidence.json<Call[]>('calls')
    const restored = isDeepStrictEqual(await evidence.json('restored-outcome'), await evidence.json('outcome'))
      && isDeepStrictEqual(await evidence.json('restored-calls'), calls)
    if ('recording' in result) {
      const sourcePort = await evidence.json<{records: {direction: string; content: AudioRecordingSegment}[]}>('source-port')
      const outputPort = await evidence.json<{records: {content: RecordingOutput & {type: string}}[]}>('output-port')
      const audio = sourcePort.records.filter(record => record.direction === 'output').map(record => record.content)
      const output = outputPort.records.filter(record => record.content.type === 'recording.transcription').map(record => record.content)
      const captures = calls.filter(call => call.target?.id === 'microphone.record'), transcripts = calls.filter(call => call.target?.id === 'audio.transcribe')
      const recognition = transcripts.map(call => call.outcome?.content as {text: string; samples: number; revision: string})
      const inputs = await evidence.json<{pcm16: string}[]>('asr-inputs')
      const outcome = await evidence.json<{status: string; content: {complete: boolean; sourceOutcome: unknown}}>('outcome')
      const receipt = captures[0]?.outcome?.content as {status: string; samples: number; segments: number; stop: string; drain: string} | undefined
      const wers = recognition.map(value => wordErrorRate(source.reference, value.text))
      const exact = hash(original) === source.pcm_sha256 && Buffer.concat([original, original]).equals(captured)
        && audio.length === 2 && audio.every((value, index) => value.sequence === index && value.offset === index * source.samples
          && value.segment.samples === source.samples && value.segment.pcm16 === Buffer.from(original).toString('base64')
          && value.segment.packets.length > 0 && value.segment.packets.every(packet => packet.discontinuity === false)
          && inputs[index]?.pcm16 === value.segment.pcm16)
      const portsRestored = isDeepStrictEqual(await evidence.json('restored-source-port'), sourcePort)
        && isDeepStrictEqual(await evidence.json('restored-output-port'), outputPort)
      const ok = exact && restored && portsRestored && captures.length === 1 && transcripts.length === 2
        && outcome.status === 'completed' && outcome.content.complete === true
        && isDeepStrictEqual(outcome.content.sourceOutcome, captures[0]!.outcome)
        && captures[0]!.outcome?.status === 'completed' && receipt?.status === 'complete'
        && receipt.stop === 'confirmed' && receipt.drain === 'confirmed' && receipt.samples === source.samples * 2 && receipt.segments === 2
        && transcripts.every(call => call.outcome?.status === 'completed')
        && recognition.every(value => value.samples === source.samples && value.revision === result.revision)
        && wers.length === 2 && wers.every(value => value <= 0.15)
        && output.length === 2 && output.every((value, index) => value.source.sequence === index && value.source.offset === index * source.samples
          && value.source.samples === source.samples && value.gaps === 0 && value.transcription.status === 'completed'
          && value.transcription.content.complete && value.transcription.content.text === recognition[index]?.text)
      return {status: ok ? 'pass' : 'fail', explanation: 'One real ALSA software-input recording must retain two exact copies of the known excerpt, feed two finite local Parakeet calls and publish their original text in source order. All observations survive reopening. WER <= 0.15 is per supplied excerpt; the null-backed input does not prove real-time capture, physical microphones, cut-boundary recognition quality or stateful streaming ASR.',
        evidence: ['result', 'source', 'original.pcm', 'captured.pcm', 'calls', 'asr-inputs', 'source-port', 'output-port', 'restored-calls', 'restored-source-port', 'restored-output-port', 'outcome', 'restored-outcome', 'history.bundle', 'artifacts', 'runtime'],
        metrics: {maxWer: Math.max(...wers), segments: audio.length, exactCapture: Number(exact), elapsedMs: result.elapsedMs}}
    }
    const captures = calls.filter(call => call.target?.id === 'microphone.capture')
    const transcripts = calls.filter(call => call.target?.id === 'audio.transcribe')
    const capture = captures[0]?.outcome, transcript = transcripts[0]?.outcome
    const audio = capture?.content as AudioCaptureResult | undefined
    const recognition = transcript?.content as {text?: string; samples?: number; revision?: string} | undefined
    const referenceWords = (source.reference.toLowerCase().match(/[a-z0-9]+/g) ?? []).length
    const wer = wordErrorRate(source.reference, recognition?.text ?? ''), edits = Math.round(wer * referenceWords)
    const exactCapture = hash(original) === source.pcm_sha256 && Buffer.from(original).equals(captured)
      && captured.length === source.samples * 2 && audio?.segment?.pcm16 === Buffer.from(captured).toString('base64')
    const ok = exactCapture && restored && captures.length === 1 && transcripts.length === 1
      && capture?.status === 'completed' && audio?.status === 'complete' && audio.stop === 'confirmed' && audio.drain === 'confirmed'
      && audio.segment?.samples === source.samples && audio.segment.packets.length > 0
      && audio.segment.packets.every(packet => packet.discontinuity === false)
      && transcript?.status === 'completed' && recognition?.samples === source.samples && recognition.revision === result.revision
      && referenceWords > 0 && wer <= 0.15
    return {status: ok ? 'pass' : 'fail', explanation: 'Requires exact retained source/capture bytes, one completed capture with observed stop/drain and no reported gap, and one completed local Parakeet call. WER <= 0.15 applies only to this supplied English excerpt; no microphone, hardware fault, streaming or cross-platform quality is certified.',
      evidence: ['result', 'source', 'original.pcm', 'captured.pcm', 'calls', 'restored-calls', 'outcome', 'restored-outcome', 'history.bundle', 'artifacts', 'runtime'],
      metrics: {wer, edits, referenceWords, samples: captured.length / 2, exactCapture: Number(exactCapture), elapsedMs: result.elapsedMs}}
  }}],
})

function wordErrorRate(reference: string, actual: string): number {
  const words = (text: string) => text.toLowerCase().match(/[a-z0-9]+/g) ?? []
  const expected = words(reference), observed = words(actual)
  let row = [0, ...observed.map((_, index) => index + 1)]
  for (let i = 0; i < expected.length; i++) {
    const next = [i + 1]
    for (let j = 0; j < observed.length; j++) next.push(Math.min(next[j]! + 1, row[j + 1]! + 1, row[j]! + Number(expected[i] !== observed[j])))
    row = next
  }
  return expected.length ? row[observed.length]! / expected.length : Infinity
}
