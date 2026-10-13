import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {mkdtemp, writeFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {stringify} from 'yaml'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {buildFile} from '../composition/build.ts'
import {buildAssembly, assemblyConfiguration, openAssembly} from '../composition/assembly.ts'
import {HostComponents} from '../composition/components.ts'
import {TestComponent} from './fixtures/component.ts'
import type {ComponentContribution} from '../components/contracts.ts'
import {ModelServerClient} from '../components/model-server/client.ts'
import {ModelServerTranscription} from '../components/model-server/transcription.ts'
import {TranscriptionResource} from '../machine/models/resource.ts'
import {ModelConstraintError} from '../machine/models/constraints.ts'
import type {TranscriptionInput} from '../machine/models/transcription.ts'
import type {Json} from '../machine/memory/value.ts'
import {buildComposition} from '../native/build.ts'
import {packageBundle} from '../machine/package.ts'

// This independent implementation shares only the published resource contract.
// It has no ModelServer client, network protocol, credential or inference retry.
class IndependentAudio extends TranscriptionResource {
  requests: TranscriptionInput[] = []
  wrongSampleCount: number | undefined
  readonly definition = {name: 'audio.transcribe', description: 'Controlled independent finite transcription',
    input: {type: 'object' as const, properties: {pcm16: {type: 'string' as const}}, required: ['pcm16'], additionalProperties: false}}
  constructor() {
    super({connection: 'audio.transcribe', provider: 'audio', id: 'independent-speech', version: 'two', operation: 'transcription',
      input_modalities: ['audio'], output_modalities: ['text'], interaction: 'request',
      audio: {encoding: 'pcm_s16le', sample_rate: 16000, channels: 1, max_samples: 240000},
      settings: {type: 'object', properties: {}, additionalProperties: false}, defaults: {}, pricing: null,
      source: 'Independent controlled local implementation', observed_at: '2026-10-05'}, {identity: 'independent-audio-implementation'})
  }
  prepare(input: TranscriptionInput) {
    const bytes = Buffer.from(input.pcm16, 'base64')
    if (bytes.toString('base64') !== input.pcm16 || !bytes.length || bytes.length % 2 || bytes.length > 480000)
      throw new ModelConstraintError({error: {type: 'invalid_audio', message: 'Supply canonical finite mono PCM16'}})
    return input
  }
  async execute(input: unknown) {
    const request = this.prepare(input as TranscriptionInput), bytes = Buffer.from(request.pcm16, 'base64'), samples = bytes.length / 2
    this.requests.push(request)
    const sequence = bytes[0]! - 1
    return {isError: false, content: {model: this.descriptor.id, revision: this.descriptor.version,
      samples: sequence === this.wrongSampleCount ? samples + 1 : samples, text: 'Independent segment ' + sequence, usage: {audioSeconds: samples / 16000}}}
  }
}

type Transcript = {source: Json; complete: boolean; text: string | null; segments: {
  sequence: number; startSample: number; samples: number; outcome: {status: string; content: Json}
}[]}

test('two agents reuse finite audio composition with bounded overlap, ordered partial results and explicit implementation replacement', {timeout: 30000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-audio-composition-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const input = {source: {id: 'controlled-recording', encoding: 'pcm_s16le', sampleRate: 16000, channels: 1, samples: 960},
    segments: [0, 1, 2].map(sequence => ({sequence, startSample: sequence * 320, samples: 320, pcm16: Buffer.alloc(640, sequence + 1).toString('base64')}))}
  const batch = (failed: number | null) => ({failed, active: 0, peak: 0, starts: [] as number[], ends: [] as number[],
    gates: [0, 1, 2].map(() => Promise.withResolvers<void>()), entered: [0, 1, 2].map(() => Promise.withResolvers<void>()),
    finished: [0, 1, 2].map(() => Promise.withResolvers<void>())})
  let current = batch(null), posts = 0
  const failures: unknown[] = []
  const server = createServer((request, response) => {
    void (async () => {
      assert.equal(request.headers.authorization, 'Bearer controlled-audio-key')
      response.setHeader('content-type', 'application/json')
      if (request.url === '/v1/models') {
        response.end(JSON.stringify({models: [{id: 'local-speech', revision: 'one', ready: true, operations: [{name: 'transcription'}]}]})); return
      }
      assert.equal(request.url, '/v1/infer')
      const chunks = []; for await (const chunk of request) chunks.push(chunk)
      const body = JSON.parse(Buffer.concat(chunks).toString()), sequence = Buffer.from(body.input.pcm16, 'base64')[0]! - 1, held = current
      assert.deepEqual(body, {model: 'local-speech', revision: 'one', operation: 'transcription', input: {pcm16: input.segments[sequence]!.pcm16}})
      posts++; held.starts.push(sequence); held.active++; held.peak = Math.max(held.peak, held.active); held.entered[sequence]!.resolve()
      await held.gates[sequence]!.promise
      held.active--; held.ends.push(sequence)
      if (held.failed === sequence) {response.statusCode = 400; response.end(JSON.stringify({error: 'Controlled refusal before computation'}))}
      else response.end(JSON.stringify({model: 'local-speech', revision: 'one', operation: 'transcription',
        output: {samples: 320, text: 'Local segment ' + sequence}, usage: {audioSeconds: 0.02}}))
      held.finished[sequence]!.resolve()
    })().catch(error => {failures.push(error); response.statusCode = 500; response.end('{}')})
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => {
    current.gates.forEach(gate => gate.resolve()); server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
  })
  const url = 'http://127.0.0.1:' + (server.address() as {port: number}).port
  let supplied: TranscriptionResource = new ModelServerTranscription('audio', 'transcribe', new ModelServerClient({url, secret: 'MODEL'},
    {version: 'controlled-custody', async use() {return {value: 'controlled-audio-key', version: 'one'}}}, 'one'), 'local-speech', 'one')
  const declaration = join(directory, 'assembly.yaml'), limits = {calls: 12, steps: 32, concurrency: 2, timeout: 10000}
  await writeFile(declaration, stringify({packages: {"audio": {version: "1"}}, entry: null, permissions: ['audio.transcribe'], limits}))
  const bytes = await buildAssembly(declaration), library = await buildFile(fileURLToPath(new URL('../bundles/audio/package.yaml', import.meta.url)), ['audio.transcribe'])
  let storage = new MemoryStore()
  const open = async () => {
    const resource = supplied
    const component = new TestComponent<ComponentContribution, []>('audio', [], () => ({value: {resources: [resource]},
      close: async () => {if (resource instanceof ModelServerTranscription) resource.close()}}))
    const host = await new HostComponents(undefined, undefined, assemblyConfiguration(bytes), [{component, targets: ['audio.transcribe']}]).open()
    return {host, ...await openAssembly(storage, bytes, host, {}, async () => {throw new Error('Unexpected text provider request')}, host.code)}
  }
  let owner = await open()
  t.after(async () => {current.gates.forEach(gate => gate.resolve()); await owner.host.close(); await owner.machine.close()})
  const libraryRoot = await owner.machine.prepare(library, ['audio.transcribe'])
  const exported = owner.machine.installations.find(item => item.root === libraryRoot)!.installation.exports.find(item => item.name === 'transcribe_segments')!
  const agents = ['meeting', 'reviewer'].map(name => ({name, bytes: packageBundle(buildComposition([{path: name + '.md',
    content: `---\nname: ${name}\ndescription: Reuse finite audio processing\nlanguage: javascript\ntools: [process_audio]\n---\nexport default async (input, tools) => tools.process_audio(input)`}], name, [], [],
    [{name: 'process_audio', bundle: library, export: 'transcribe_segments'}]), {name: 'test/audio-' + name, version: 'one'},
    {[name]: {title: name, description: 'Controlled finite audio consumer', entry: name}})}))
  const roots: string[] = [], executions: string[] = []
  const snapshots: {id: string; input: string | null; outcome: Json; calls: Json}[] = []
  for (const [index, agent] of agents.entries()) {
    const root = await owner.machine.prepare(agent.bytes, ['audio.transcribe']); roots.push(root)
    await owner.machine.selectInstallation(agent.name, 0, root)
    current = batch(index === 0 ? 1 : null)
    const id = await owner.machine.invoke(root, agent.name, input, {...limits, deadline: Date.now() + limits.timeout}); executions.push(id)
    const running = owner.machine.run(id)
    const reached = async (event: Promise<unknown>) => Promise.race([event,
      running.then(outcome => {throw new Error('Composition finished before the controlled overlap: ' + JSON.stringify(outcome))})])
    await reached(Promise.all([current.entered[0]!.promise, current.entered[1]!.promise]))
    assert.deepEqual([...current.starts].sort(), [0, 1]); assert.equal(current.active, 2)
    current.gates[1]!.resolve()
    await reached(current.entered[2]!.promise)
    assert.equal(current.peak, 2, 'All branches share the root concurrency bound; a waiting branch creates no private scheduler')
    current.gates[2]!.resolve(); await reached(current.finished[2]!.promise)
    current.gates[0]!.resolve()
    const outcome = await running
    assert.equal(outcome.status, 'completed', JSON.stringify(outcome))
    const result = outcome.content as Transcript
    assert.deepEqual(current.ends, [1, 2, 0])
    assert.deepEqual(result.segments.map(segment => segment.sequence), [0, 1, 2])
    assert.deepEqual(result.segments.map(segment => segment.startSample), [0, 320, 640])
    assert.deepEqual(result.source, input.source)
    assert.equal(result.complete, index !== 0)
    assert.equal(result.text, index === 0 ? null : 'Local segment 0\nLocal segment 1\nLocal segment 2')
    if (index === 0) {
      assert.equal(result.segments[1]!.outcome.status, 'failed')
      assert.match(JSON.stringify(result.segments[1]!.outcome.content), /HTTP 400/)
      assert.match(JSON.stringify(result.segments[0]!.outcome.content), /Local segment 0/)
      assert.match(JSON.stringify(result.segments[2]!.outcome.content), /Local segment 2/)
    }
    const view = owner.machine.inspect(id)
    assert.equal(view.calls[0]!.target!.id, exported.target, 'Both public agents use the same reusable library target')
    assert.deepEqual(await owner.machine.value(view.input!), input)
    const child = owner.machine.executions.find(item => item.rootId === id && item.target.definition.name === 'transcribe_segments')!
    const detail = await owner.machine.details(child.id)
    assert.equal(detail.calls.length, 3, 'A refused branch is not retried and completed siblings are not repeated')
    assert.deepEqual(await Promise.all(detail.calls.map(call => owner.machine.value(call.args!))), input.segments.map(segment => ({pcm16: segment.pcm16})))
    for (const [sequence, call] of detail.calls.entries()) assert.deepEqual(call.outcome, result.segments[sequence]!.outcome)
    snapshots.push({id, input: view.input, outcome: outcome as Json, calls: detail.calls as unknown as Json})
  }
  assert.equal(posts, 6); assert.deepEqual(failures, [])
  for (const incompatible of [{...input, source: {...input.source, sampleRate: 8000}},
    {...input, segments: input.segments.map((segment, index) => index === 1 ? {...segment, startSample: 321} : segment)},
    {source: {...input.source, samples: 319}, segments: [{...input.segments[0]!, samples: 319}]}]) {
    const rejected = await owner.machine.invoke(roots[0]!, 'meeting', incompatible, {...limits, deadline: Date.now() + limits.timeout})
    assert.equal((await owner.machine.run(rejected)).status, 'failed')
    assert.deepEqual(await owner.machine.value(owner.machine.inspect(rejected).input!), incompatible)
  }
  assert.equal(posts, 6, 'Incompatible format, noncontiguous provenance and mismatched PCM extent refuse before any transcription request')
  assert.equal(owner.machine.state!.keys('model-usage').filter(key => key !== 'total').length, 6)
  const originalIdentity = owner.machine.id, records = await Array.fromAsync(storage.read())
  await owner.host.close(); await owner.machine.close()
  const independent = new IndependentAudio(); supplied = independent; storage = new MemoryStore(records); owner = await open()
  assert.equal(owner.machine.id, originalIdentity)
  for (const root of roots) {
    const preparation = owner.machine.installations.find(item => item.root === root)!
    assert.equal(preparation.available, false, 'Changed implementation cannot satisfy an old accepted model binding without explicit preparation')
    assert.match(preparation.reason!, /unavailable or changed/)
  }
  for (const snapshot of snapshots) {
    const retained = await owner.machine.details(snapshot.id)
    assert.equal(retained.input, snapshot.input); assert.deepEqual(await owner.machine.value(retained.input!), input)
    assert.deepEqual(retained.outcome, snapshot.outcome)
    const child = owner.machine.executions.find(item => item.rootId === snapshot.id && item.target.definition.name === 'transcribe_segments')!
    assert.deepEqual((await owner.machine.details(child.id)).calls, snapshot.calls)
  }
  assert.equal(independent.requests.length, 0); assert.equal(posts, 6, 'Reopening and inspection never replay the completed or refused work')
  const replacement = await owner.machine.prepare(agents[0]!.bytes, ['audio.transcribe'])
  assert.notEqual(replacement, roots[0])
  const selection = owner.machine.selections.find(item => item.id === 'meeting')!
  await owner.machine.selectInstallation('meeting', selection.version, replacement)
  const resumed = await owner.machine.invoke(replacement, 'meeting', input, {...limits, deadline: Date.now() + limits.timeout})
  const result = await owner.machine.run(resumed)
  assert.equal(result.status, 'completed', JSON.stringify(result))
  assert.equal((result.content as Transcript).text, 'Independent segment 0\nIndependent segment 1\nIndependent segment 2')
  assert.deepEqual(independent.requests, input.segments.map(segment => ({pcm16: segment.pcm16})))
  assert.equal(owner.machine.state!.keys('model-usage').filter(key => key !== 'total').length, 9)
  independent.wrongSampleCount = 1
  const malformed = await owner.machine.invoke(replacement, 'meeting', input, {...limits, deadline: Date.now() + limits.timeout})
  const observed = await owner.machine.run(malformed)
  assert.equal(observed.status, 'completed', JSON.stringify(observed))
  const partial = observed.content as Transcript
  assert.equal(partial.complete, false); assert.equal(partial.text, null)
  assert.deepEqual(partial.segments.map(segment => segment.outcome.status), ['completed', 'failed', 'completed'])
  const invalid = partial.segments[1]!.outcome.content as {error: {type: string; expectedSamples: number}; result: Json}
  assert.equal(invalid.error.type, 'invalid_result'); assert.equal(invalid.error.expectedSamples, 320)
  const child = owner.machine.executions.find(item => item.rootId === malformed && item.target.definition.name === 'transcribe_segments')!
  const call = (await owner.machine.details(child.id)).calls[1]!
  assert.equal(call.outcome!.status, 'completed', 'The original operation outcome is not rewritten by the composition compatibility assessment')
  assert.deepEqual(invalid.result, call.outcome!.content)
  assert.deepEqual(invalid.result, {model: 'independent-speech', revision: 'two', samples: 321, text: 'Independent segment 1', usage: {audioSeconds: 0.02}})
  assert.equal(independent.requests.length, 6)
  assert.equal(owner.machine.state!.keys('model-usage').filter(key => key !== 'total').length, 12)
  assert.deepEqual(await Promise.all(executions.map(id => owner.machine.outcome(owner.machine.inspect(id).outcome!))), snapshots.map(item => item.outcome))
})
