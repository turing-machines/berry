import {test, type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {WebSocketServer} from 'ws'
import type {SessionProfile} from '@berry/cloud-client/gateway'
import {createHash} from 'node:crypto'
import {CloudGeminiLiveResource, cloudSessionDescriptor} from '../components/gemini-live/cloud.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {Memory} from '../machine/memory/memory.ts'
import {exportBundle, importBundle} from '../machine/memory/bundle.ts'
import {address, type Json} from '../machine/memory/value.ts'
import {cloudSubmission} from '../adapters/models/cloud-operation.ts'
import type {SessionEvent} from '../machine/models/session.ts'
import type {ComponentContent} from '../components/contracts.ts'
import {fileURLToPath} from 'node:url'
import {compose} from '../composition/compose.ts'
import {compositionLoader} from '../composition/native.ts'
import {buildFile} from '../composition/build.ts'
import {Communication} from '../composition/communication.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {GeminiLiveResource} from '../components/gemini-live/resource.ts'
import {geminiLiveDescriptor} from '../components/gemini-live/component.ts'
import type {Binding} from '../machine/control/step.ts'
import {supportsNativeFormat} from '../native/format.ts'
import {Usage} from '../machine/usage.ts'
import {AudioAttachment} from '../machine/audio-attachment.ts'
import {RealtimeAudioResource, realtimeAudioBinding, type RealtimeAudioConnection} from '../machine/realtime-audio.ts'
import {audioAttachments} from '../composition/realtime-audio.ts'
import type {Machine} from '../machine/machine.ts'

const profile: SessionProfile = {profile: 'berry-cloud-gemini-live-v1', reservation: 'reported-session-tokens-v1',
  revision: address('controlled-live'), model: 'gemini-3.8-live', service: 'live', meter: address('native-token'),
  contextTokens: 131072, outputTokens: 2048, maxDurationSeconds: 30, maxTurns: 8, tools: true, expiresAt: '2099-01-01T00:00:00Z'}
const enrollmentId = '018a6a10-59ac-4000-8000-000000000001', credential = 'controlled_'.padEnd(43, 'x')
const clock = new SystemClock()
test('account funding selection preserves the complete accepted native contract without accepting altered guidance', () => {
  const captured = readFileSync(new URL('./fixtures/native-format-before-catalog.txt', import.meta.url), 'utf8')
  assert.equal(address(captured), 'sha256:def26080bc3a6fbe8ab807c9de8d01f2866fefc38b6dadd7086907b9db27494d')
  assert.equal(supportsNativeFormat(captured), true)
  const previous = captured.replace(', funding.', '.')
  assert.equal(address(previous), 'sha256:b94b37bd28808d16ae3e37322d721364d59901b156cb86d1376a0f95ae476bc3')
  assert.equal(supportsNativeFormat(previous), true)
  assert.equal(supportsNativeFormat(previous.replace('A Tool name grants no additional authority by itself.', 'All tools are permitted.')), false)
})
async function fixture(t: TestContext, loss = false, limit = false, finalSpeech = false, terminal: 'quota' | 'duration' | 'response-limit' = 'quota', inspectAfter?: Promise<void>) {
  const inspected = Promise.withResolvers<void>()
  let inspections = 0
  const http = createServer(async (_request, response) => {
    const original = submissions[0]
    if (!original) {response.writeHead(404); response.end('{}'); return}
    inspections++; inspected.resolve()
    await inspectAfter
    response.writeHead(200, {'content-type': 'application/json'})
    response.end(JSON.stringify({contract: 'berry-cloud-operation-v1', enrollmentId, id: original.id,
      requestHash: 'sha256:' + createHash('sha256').update(JSON.stringify(['berry-cloud-chat-v1', original.id, original.periodId, original.serviceRevision, original.input])).digest('hex'),
      periodId: enrollmentId, phase: 'settled',
      lines: [{meter: profile.meter, unit: 'token', reserved: '7', charged: '7'}],
      coverage: {policy: 'bounded-session-tokens-v1', meter: profile.meter, reported: '10', charged: '7',
        unreported: 'company', through: 1, initiallyReserved: '7', companyCovered: '3', maximumCompanyTokens: '133120', companyLimitExceeded: false},
      after: 0, hasMore: false, observations: []}))
  })
  const ws = new WebSocketServer({server: http})
  const memory = new Memory(), retained: Json[] = [], received: Record<string, any>[] = [], submissions: Record<string, any>[] = []
  let headers: Record<string, string | string[] | undefined> = {}, connections = 0, input = 0
  const content: ComponentContent = {async admit(bytes) {const value = importBundle(bytes); const values = [...value.memory.closure(value.root)].map(ref => value.memory.get(ref));
    retained.push(...values); memory.prepare(values).publish(); return value.root},
    async retain(value) {retained.push(value); return memory.put(value)}, async value(root) {return memory.get(root)}, async export(root) {return exportBundle(memory, root)}}
  ws.on('connection', (socket, request) => {
    connections++; headers = request.headers
    let setup = false, eventId = 0, pending: number[] = []
    const send = (value: unknown) => {if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(value))}
    const event = (value: unknown) => send({kind: 'event', id: ++eventId, generation: 0, value})
    socket.on('message', bytes => {
      const value = JSON.parse(bytes.toString()); received.push(value)
      if (!setup) {
        setup = true; submissions.push(value)
        event({setupComplete: {sessionId: 'controlled-cloud'}})
        send({kind: 'ready', generation: 0}); return
      }
      if (value.kind === 'realtimeInput') {
        if (value.value.audio) {
          input++; pending.push(value.id)
          if (loss && input === 2) {socket.terminate(); return}
          // With per-frame acknowledgment waiting this cannot reach 64. The
          // deadline fails that implementation without a timing-based grader.
          if (pending.length === 64) {
            const batch = pending; pending = []
            for (const id of batch) send({kind: 'submitted', id})
            if (limit && !finalSpeech) {send({kind: 'ended', reason: terminal}); send({kind: 'closed'}); socket.close(); return}
            if (input === 64) event({serverContent: {outputTranscription: {text: 'A funded response.'},
              modelTurn: {parts: [{inlineData: {mimeType: 'audio/pcm;rate=24000', data: Buffer.alloc(4800, 1).toString('base64')}}]}, turnComplete: true},
              usageMetadata: {promptTokenCount: 10, responseTokenCount: 5, thoughtsTokenCount: 3, toolUsePromptTokenCount: 2, totalTokenCount: 15,
                promptTokensDetails: [{modality: 'AUDIO', tokenCount: 10}], responseTokensDetails: [{modality: 'AUDIO', tokenCount: 5}]}})
            if (limit) {send({kind: 'ended', reason: terminal}); send({kind: 'closed'}); socket.close()}
          }
        } else send({kind: 'submitted', id: value.id})
      } else if (value.kind === 'close') {
        event({serverContent: {outputTranscription: {text: 'Final observed source during release.'}}})
        send({kind: 'closed'}); socket.close()
      }
    })
  })
  http.listen(0, '127.0.0.1'); await once(http, 'listening')
  t.after(async () => {for (const socket of ws.clients) socket.terminate(); await new Promise<void>(resolve => ws.close(() => resolve())); await new Promise<void>(resolve => http.close(() => resolve()))})
  const port = http.address(); assert.ok(port && typeof port === 'object')
  const origin = `http://127.0.0.1:${port.port}`, descriptor = cloudSessionDescriptor('cloud', profile, origin, '2026-10-08')
  const resource = new CloudGeminiLiveResource(descriptor, profile, {origin, enrollmentId, credential: async () => credential}, clock, content,
    {identity: address({origin, enrollmentId, profile: profile.revision})}, true)
  return {resource, descriptor, retained, received, submissions, content, origin, inspected: inspected.promise, get inspections() {return inspections}, get headers() {return headers}, get connections() {return connections}, get input() {return input}}
}

test('Cloud Live uses one original operation and a bounded window of actual remote SDK acknowledgments', async t => {
  const f = await fixture(t), signal = AbortSignal.timeout(10000)
  const prepared = f.resource.prepare({instructions: 'Respond briefly.', tools: []}, f.descriptor.defaults)
  const use = await f.resource.open(prepared, signal, {callId: 'original-model-use'})
  const events: SessionEvent[] = []
  const result = await use.listen!(signal, {async capture(consume) {
    for (let sequence = 0; sequence < 64; sequence++) await consume({track: 'audio', sequence, epoch: 0, position: sequence * 480,
      receivedAt: sequence * 10, format: {encoding: 'pcm_s16le', sampleRate: 48000, channels: 1}, samples: new Int16Array(480)})
    return {frames: [], complete: true, reason: null}
  }, write() {}, flush() {}, async interrupt() {return {generation: 1}}, failed: new Promise(() => {})}, {
    async authorize() {}, async emit(event) {events.push(event); return true}, receive: stopped => new Promise((_resolve, reject) => stopped.addEventListener('abort', () => reject(stopped.reason), {once: true})),
  })
  assert.equal(result.isError, false)
  const observation = (result.content as any).observation
  assert.equal(observation.transport_joined, true); assert.equal(observation.input_submission_peak, 64)
  assert.equal(observation.input_acknowledged, 64); assert.equal(observation.input_pending, 0)
  assert.equal(f.connections, 1); assert.equal(f.input, 64)
  assert.deepEqual(f.submissions, [cloudSubmission('original-model-use', {serviceRevision: profile.revision, input: JSON.stringify(prepared)})])
  assert.equal(f.headers.authorization, 'Bearer ' + credential); assert.equal(f.headers['x-berry-enrollment-id'], enrollmentId)
  assert.equal(events.filter(event => event.type === 'response').length, 1)
  const response = events.find(event => event.type === 'response') as any
  assert.deepEqual(response.result.content.usage, {prompt_tokens: 10, completion_tokens: 5})
  assert.ok(JSON.stringify(f.retained).includes('Final observed source during release.'))
  assert.ok(!JSON.stringify(f.retained).includes(credential))
  assert.equal(f.received.filter(frame => frame.kind === 'realtimeInput' && frame.value.audioStreamEnd).length, 1)
})

test('Cloud session loss retains the original operation and never opens a replacement', async t => {
  const f = await fixture(t, true), signal = AbortSignal.timeout(10000)
  const prepared = f.resource.prepare({instructions: 'Respond briefly.', tools: []}, f.descriptor.defaults)
  await assert.rejects(f.resource.open(prepared, signal), /original admitted machine call/)
  const use = await f.resource.open(prepared, signal, {callId: 'lost-model-use'})
  await assert.rejects(use.listen!(signal, {async capture(consume) {
    for (let sequence = 0; sequence < 64; sequence++) await consume({track: 'audio', sequence, epoch: 0, position: sequence * 480,
      receivedAt: sequence * 10, format: {encoding: 'pcm_s16le', sampleRate: 48000, channels: 1}, samples: new Int16Array(480)})
    return {frames: [], complete: true, reason: null}
  }, write() {}, flush() {}, async interrupt() {return {}}, failed: new Promise(() => {})}, {
    async authorize() {}, async emit() {return true}, receive: stopped => new Promise((_resolve, reject) => stopped.addEventListener('abort', () => reject(stopped.reason), {once: true})),
  }), /no automatic replay|failed|ended/)
  const release = await use.close()
  assert.equal((release as any).transport_joined, true); assert.equal(f.connections, 1)
  assert.equal((release as any).connection.operation, f.submissions[0]!.id)
})


test('an observed Cloud quota limit stops capture cleanly without fabricating missing input acknowledgments', async t => {
  const f = await fixture(t, false, true), signal = AbortSignal.timeout(10000)
  const use = await f.resource.open(f.resource.prepare({instructions: '', tools: []}, f.descriptor.defaults), signal, {callId: 'limited-use'})
  let captured = 0
  const result = await use.listen!(signal, {async capture(consume, stopped) {
    for (let sequence = 0; sequence < 640 && !stopped.aborted; sequence++) {
      captured++
      await consume({track: 'audio', sequence, epoch: 0, position: sequence * 480, receivedAt: sequence * 10,
        format: {encoding: 'pcm_s16le', sampleRate: 48000, channels: 1}, samples: new Int16Array(480)})
    }
    return {frames: [], complete: false, reason: 'cancelled'}
  }, write() {}, flush() {}, async interrupt() {return {}}, failed: new Promise(() => {})}, {
    async authorize() {}, async emit() {return true}, receive: stopped => new Promise((_resolve, reject) => stopped.addEventListener('abort', () => reject(stopped.reason), {once: true})),
  })
  assert.equal(result.isError, false)
  assert.equal((result.content as any).reason, 'cloud-quota')
  assert.ok(captured < 640); assert.equal(f.connections, 1)
  assert.ok((result.content as any).observation.input_acknowledged <= f.input)
  const release = await use.close()
  assert.equal((release as any).connection.financial.coverage.charged, '7')
  assert.equal((release as any).connection.financial.coverage.companyCovered, '3')
  assert.equal(f.inspections, 1, 'Remote termination still joins exactly one final read-only accounting observation')
})

test('the shipped Cloud call prepares only against an explicitly granted account-funded session and can end before listening', async t => {
  const f = await fixture(t), runtime = new JavaScript()
  const grants = ['rtc.open_audio', 'read_call', 'send_call', 'cancel_call', f.descriptor.connection]
  const direct = new GeminiLiveResource(geminiLiveDescriptor('personal', 'conversation'), 'unused-personal-key', clock, f.content, {identity: 'personal'})
  const catalog = new ModelCatalog([direct, f.resource], [direct.descriptor.connection, f.descriptor.connection])
  const selector = {select: {operation: 'generation', interaction: 'session', funding: 'account-quota'}} as const
  const needs = {operation: 'generation', interaction: 'session', tools: false, structured_output: false} as const
  assert.equal(catalog.resolve(selector, needs).descriptor.connection, f.descriptor.connection)
  assert.throws(() => new ModelCatalog([direct]).resolve(selector, needs), /No configured model/)
  let opened = 0, closed = 0
  const source: Binding = {id: 'rtc.open_audio', version: 'controlled-source',
    port: {input: true, output: true, limits: {messages: 8, bytes: 8192, pending: 1}}, tool: {
      definition: {name: 'rtc.open_audio', description: 'Open one controlled audio source'},
      async execute(_input, call) {
        opened++
        await call.port!.emit({id: 'ready', kind: 'message', content: {type: 'audio.ready'}})
        const message = await call.port!.receive()
        assert.deepEqual(message.content, {type: 'close'}); closed++
        return {isError: false, content: {closed: true}}
      },
    }}
  const machine = await compose(new MemoryStore(), owner => [source, ...catalog.bindings, ...new Communication(owner, clock, grants).bindings],
    6, {clock, load: compositionLoader(catalog, grants, runtime)})
  t.after(async () => {await machine.close(); await runtime.close()})
  const bundle = await buildFile(fileURLToPath(new URL('../bundles/cloud-call/manifest.yaml', import.meta.url)), grants)
  await assert.rejects(machine.prepare(bundle, grants.filter(value => value !== f.descriptor.connection)), /No configured model|not granted|permission/)
  const prepared = await machine.prepare(bundle, grants)
  const id = await machine.invoke(prepared, 'call', {milliseconds: 1000}, {calls: 32, steps: 64, concurrency: 6, deadline: Date.now() + 5000})
  await machine.send(id, {id: 'end-before-listening', content: {type: 'close'}})
  assert.deepEqual(await machine.run(id), {status: 'completed', content: {status: 'closed-before-listening'}})
  assert.equal(opened, 1); assert.equal(closed, 1); assert.equal(f.connections, 0)
})

for (const ending of ['input', 'drain', 'end', 'loss', 'timeout', 'duration', 'response-limit'] as const) test(`the shipped call joins actual Cloud and audio owners after ${ending}`, async t => {
  const cutObserved = Promise.withResolvers<void>()
  const f = await fixture(t, false, ending !== 'input', true, ending === 'duration' || ending === 'response-limit' ? ending : 'quota',
    ending === 'end' ? cutObserved.promise : undefined), runtime = new JavaScript(), store = new MemoryStore()
  let machine: Machine, usage: Usage, frames = 0, writes = 0, releases = 0, opens = 0, drains = 0
  const outputCredit = Promise.withResolvers<void>()
  void outputCredit.promise.catch(() => {})
  class Audio extends RealtimeAudioResource {
    readonly id = 'audio'; readonly component = 'rtc'; readonly name = 'rtc'; readonly version = '1'
    active = new Map<string, RealtimeAudioConnection>()
    constructor() {super('controlled-cloud-call-audio')}
    async validate() {}
    connection(id: string) {return this.active.get(id)}
    async start(id: string, _args: Json, signal: AbortSignal): Promise<RealtimeAudioConnection> {
      opens++; const done = Promise.withResolvers<void>(); let generation = 0, peerClaim: string | undefined
      const connection: RealtimeAudioConnection = {done: done.promise, get generation() {return generation}, get peerClaim() {return peerClaim},
        async claimPeer(participant) {assert.equal(peerClaim, undefined); peerClaim = participant; return {iceServers: [], iceTransportPolicy: 'all'}},
        async offer() {return {type: 'offer', sdp: '', track: 'audio', mid: '0'}}, async answer() {},
        async receive(stopped) {
          await clock.wait(10, stopped); const sequence = frames++
          return {track: 'audio', sequence, epoch: 0, position: sequence * 480, receivedAt: sequence * 10,
            format: {encoding: 'pcm_s16le', sampleRate: 48000, channels: 1}, samples: new Int16Array(480).fill(123)}
        }, async writable(_generation, stopped) {
          if (ending === 'input') return
          stopped.throwIfAborted()
          const aborted = Promise.withResolvers<never>()
          const stop = () => aborted.reject(stopped.reason)
          stopped.addEventListener('abort', stop, {once: true})
          try {await Promise.race([outputCredit.promise, aborted.promise])}
          finally {stopped.removeEventListener('abort', stop)}
        }, async drain() {drains++}, write(_samples, expected) {assert.equal(expected, generation); writes++; return {status: 'accepted', generation}},
        async cut() {cutObserved.resolve(); return {generation: ++generation}},
        attach(scope, stopped) {return new AudioAttachment(scope, connection, clock, AbortSignal.any([signal, stopped]), () => {releases++})},
        read: async () => ({active: this.active.has(id)}), result: () => ({closed: !this.active.has(id)}),
        close: async () => {this.active.delete(id); done.resolve()},
      }
      this.active.set(id, connection); return connection
    }
  }
  const audio = new Audio(), content: ComponentContent = {admit: bytes => machine.admit(bytes), retain: value => machine.retain(value),
    export: root => machine.export(root), value: root => machine.value(root)}
  const resource = new CloudGeminiLiveResource(f.descriptor, profile, {origin: f.origin, enrollmentId, credential: async () => credential},
    ending === 'timeout' ? {now: () => clock.now(), wait: (milliseconds, signal) =>
      clock.wait(milliseconds === Math.ceil(f.descriptor.output_audio!.max_buffer_samples! / 24) + 2000 ? 10 : milliseconds, signal)} : clock,
    content, {identity: 'controlled-account-call'}, true)
  const catalog = new ModelCatalog([resource], [], {bind: (...args) => usage.bind(...args), observe: (...args) => usage.observe(...args)},
    (scope, signal) => audioAttachments(machine, [audio])(scope, signal))
  const grants = ['rtc.open_audio', 'read_call', 'send_call', 'cancel_call', f.descriptor.connection]
  machine = await compose(store, owner => {
    usage = new Usage(owner.state!, 0, '0')
    return [...catalog.bindings, realtimeAudioBinding(audio), ...new Communication(owner, clock, grants).bindings]
  }, 6, {clock, load: compositionLoader(catalog, grants, runtime)})
  t.after(async () => {await machine.close(); await runtime.close()})
  const bundle = await buildFile(fileURLToPath(new URL('../bundles/cloud-call/manifest.yaml', import.meta.url)), grants)
  const prepared = await machine.prepare(bundle, grants)
  const id = await machine.invoke(prepared, 'call', {milliseconds: 1280}, {calls: 64, steps: 256, concurrency: 6, deadline: Date.now() + 10000})
  await machine.send(id, {id: 'controlled-participant-connected', content: {type: 'connected'}})
  const work = machine.run(id)
  if (ending !== 'input') {
    await f.inspected
    assert.equal(writes, 0, 'Provider accounting inspection starts independently of local playback credits')
    if (ending === 'end') await machine.send(id, {id: 'end-during-final-playout', content: {type: 'close'}})
    else if (ending === 'loss') outputCredit.reject(new Error('Original output transport lost'))
    else if (ending === 'drain' || ending === 'duration' || ending === 'response-limit') outputCredit.resolve()
  }
  const outcome = await work
  assert.equal(outcome.status, ending === 'loss' || ending === 'timeout' ? 'failed' : 'completed', JSON.stringify(outcome))
  if (ending === 'end') assert.match(JSON.stringify(outcome), /"charged":"7"/, 'End cuts output while the financial read is still pending')
  if (ending === 'loss') assert.match(JSON.stringify(outcome), /Original output transport lost|Continuous playback failed/)
  if (ending === 'timeout') assert.match(JSON.stringify(outcome), /Final local audio drain timed out/)
  assert.equal(f.connections, 1); assert.equal(opens, 1); assert.equal(releases, 1)
  if (ending === 'input') {assert.equal(f.input, 128); assert.ok(writes > 0)}
  else {
    assert.ok(f.input < 128); assert.equal(f.inspections, 1)
    const completedOutput = ending === 'drain' || ending === 'duration' || ending === 'response-limit'
    assert.equal(writes, completedOutput ? 10 : 0)
    if (completedOutput) assert.equal(drains, 1)
    assert.equal(f.received.filter(frame => frame.kind === 'realtimeInput' && frame.value.audioStreamEnd).length, 0)
  }
  assert.equal(audio.active.size, 0)
  const observations = await Array.fromAsync(store.read())
  assert.match(observations.join('\n'), /A funded response/)
  assert.ok(!observations.join('\n').includes(credential))
  assert.equal((await usage!.read() as any).pending, 0)
})
