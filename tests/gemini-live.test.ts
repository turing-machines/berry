import {test, type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {setTimeout as delay, setImmediate as yieldIO} from 'node:timers/promises'
import {WebSocketServer} from 'ws'
import {GeminiLiveResource} from '../components/gemini-live/resource.ts'
import {geminiLiveDescriptor, GeminiLiveComponent} from '../components/gemini-live/component.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {readModelDescriptor} from '../machine/models/descriptor.ts'
import {Usage} from '../machine/usage.ts'
import {History} from '../machine/history/history.ts'
import {State} from '../machine/history/state.ts'
import {address, type Json} from '../machine/memory/value.ts'
import {Memory} from '../machine/memory/memory.ts'
import {exportBundle, importBundle} from '../machine/memory/bundle.ts'
import type {ComponentContent} from '../components/contracts.ts'
import type {Port, Message, Update} from '../machine/ports/port.ts'
import {compose} from '../composition/compose.ts'
import {compositionLoader} from '../composition/native.ts'
import {Communication} from '../composition/communication.ts'
import {buildComposition} from '../native/build.ts'
import {modelCost} from '../machine/models/cost.ts'
import {AudioAttachment, type AudioAttachments} from '../machine/audio-attachment.ts'
import {RealtimeAudioResource, realtimeAudioBinding, type RealtimeAudioConnection} from '../machine/realtime-audio.ts'
import {audioAttachments} from '../composition/realtime-audio.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import {readFile} from 'node:fs/promises'

const clock = new SystemClock(), descriptor = geminiLiveDescriptor('gemini-live')
const selection = {provider: descriptor.provider, id: descriptor.id}
const needs = {operation: 'generation', interaction: 'session', tools: true, structured_output: false} as const
const lookup = {name: 'lookup', description: 'Return the observed code.', input: {type: 'object', properties: {}, additionalProperties: false}} as const
const rawUsage = {promptTokenCount: 100, responseTokenCount: 22, thoughtsTokenCount: 3,
  promptTokensDetails: [{modality: 'TEXT', tokenCount: 100}], responseTokensDetails: [{modality: 'TEXT', tokenCount: 2}, {modality: 'AUDIO', tokenCount: 20}]}
function content(history?: History): ComponentContent & {memory: Memory} {
  const memory = new Memory()
  return {memory, async admit(bytes) {const imported = importBundle(bytes); const values = [...imported.memory.closure(imported.root)].map(ref => imported.memory.get(ref));
    memory.prepare(values).publish(); if (history) await history.admit(bytes); return imported.root},
    async retain(value) {const root = memory.put(value); if (history) await history.retain(value); return root},
    async export(root) {return exportBundle(memory, root)}, async value(root) {return memory.get(root)}}
}
async function peer(t: TestContext, mode = 'normal') {
  const firstAudio = Promise.withResolvers<void>(), playback = Promise.withResolvers<void>()
  const disconnected = Promise.withResolvers<void>()
  const server = new WebSocketServer({port: 0, host: '127.0.0.1'})
  await once(server, 'listening')
  t.after(async () => {for (const socket of server.clients) socket.terminate(); await new Promise<void>(resolve => server.close(() => resolve()))})
  const records: {setup: any; inputs: any[]; results: any[]}[] = []
  server.on('connection', socket => {
    socket.once('close', () => disconnected.resolve())
    const record = {setup: null as any, inputs: [] as any[], results: [] as any[]}; records.push(record)
    const ordinal = records.length
    const send = (value: unknown) => socket.send(JSON.stringify(value))
    const complete = () => {
      if (mode === 'ambiguous-usage') send({usageMetadata: rawUsage})
      const usage = mode === 'incomplete-usage' ? {promptTokenCount: 1275, responseTokenCount: 55, thoughtsTokenCount: 87,
        promptTokensDetails: [{modality: 'TEXT', tokenCount: 785}, {modality: 'AUDIO', tokenCount: 388}],
        responseTokensDetails: [{modality: 'AUDIO', tokenCount: 51}]} : rawUsage
      send({serverContent: {modelTurn: {parts: [{inlineData: {mimeType: mode === 'format' ? 'audio/pcm;rate=16000' : 'audio/pcm;rate=24000', data: Buffer.alloc(960, 17).toString('base64')}}]},
        outputTranscription: {text: 'The code is violet.'}, turnComplete: true}, usageMetadata: usage})
    }
    socket.on('message', data => {
      const value = JSON.parse(data.toString())
      if (value.setup) {record.setup = value.setup; if (mode.startsWith('conversation') && ordinal > 1) {
        setTimeout(() => {if (socket.readyState === socket.OPEN) send({setupComplete: {sessionId: 'continued'}})}, mode === 'conversation-resume-cancel' ? 1000 : 40)
      } else if (mode !== 'setup-silence') {
        send({setupComplete: {sessionId: 'controlled'}})
        send({sessionResumptionUpdate: {resumable: true, newHandle: 'ephemeral-checkpoint-not-to-be-retained'}})
      }}
      else if (value.clientContent) {
        record.inputs.push(value.clientContent)
        if (mode === 'loss') {socket.terminate(); return}
        if (mode === 'silence') return
        if (mode === 'flood') {for (let i = 0; i < 4200; i++) send({usageMetadata: rawUsage}); return}
        if (record.setup.tools?.[0]?.functionDeclarations?.length) send({toolCall: {functionCalls: [{id: 'call-1', name: 'lookup', args: {}}]}})
        else complete()
      } else if (value.toolResponse) {record.results.push(value.toolResponse); complete()}
      else if (value.realtimeInput) {
        record.inputs.push(value.realtimeInput)
        if (value.realtimeInput.audio) firstAudio.resolve()
        if (value.realtimeInput.audio && mode.startsWith('conversation')) {
          const count = record.inputs.filter(input => input.audio).length
          if (count === (mode === 'conversation-storage-response' ? 101 : 3) && mode !== 'conversation-storage') send({serverContent: {outputTranscription: {text: 'A retained answer.'}, turnComplete: true},
            usageMetadata: {promptTokenCount: 1275, responseTokenCount: 55, thoughtsTokenCount: 87,
              promptTokensDetails: [{modality: 'TEXT', tokenCount: 785}, {modality: 'AUDIO', tokenCount: 388}],
              responseTokensDetails: [{modality: 'AUDIO', tokenCount: 51}]}})
          if (count === 5 && ordinal === 1 && !mode.startsWith('conversation-storage') && mode !== 'conversation-tail') {
            if (mode === 'conversation-loss') {socket.terminate(); return}
            send({sessionResumptionUpdate: {resumable: mode !== 'conversation-no-checkpoint', newHandle: mode === 'conversation-no-checkpoint' ? '' : 'private-latest-checkpoint'}})
            send({goAway: {timeLeft: '0.3s'}})
            if (mode === 'conversation-late-event') send({toolCall: {functionCalls: [{id: 'retired-proposal', name: 'lookup', args: {}}]}})
          }
        }
        if (value.realtimeInput.audio && mode.startsWith('live')) {
          const count = record.inputs.filter(input => input.audio).length
          const sound = {mimeType: 'audio/pcm;rate=24000', data: Buffer.alloc(48000, 11).toString('base64')}
          const usage = {...rawUsage, promptTokensDetails: [{modality: 'AUDIO', tokenCount: 100}]}
          if (count === 3) {
            send({serverContent: {modelTurn: {parts: [{inlineData: sound}]}, outputTranscription: {text: 'Before interruption.'}}})
            send({toolCall: {functionCalls: [{id: 'live-tool', name: 'lookup', args: {}}]}})
          }
          if (count === 10) {
            send({serverContent: {interrupted: true}})
            send({toolCallCancellation: {ids: ['live-tool']}})
            send({serverContent: {turnComplete: true}, usageMetadata: mode === 'live-unpriced' ? {promptTokenCount: 100} : usage})
          }
          if (count === 16 && mode !== 'live-unpriced') send({serverContent: {modelTurn: {parts: [{inlineData: sound}]},
            outputTranscription: {text: 'After interruption.'}, turnComplete: true}, usageMetadata: usage})
        }
        if (value.realtimeInput.audio && mode === 'stream-input-loss') {socket.terminate(); return}
        if (value.realtimeInput.activityEnd && mode !== 'audio-silence') {
          if (mode === 'stream' || mode === 'stream-overflow') {
            send({serverContent: {modelTurn: {parts: [{inlineData: {mimeType: 'audio/pcm;rate=24000', data: Buffer.alloc(9600, 23).toString('base64')}}]}}})
            if (mode === 'stream') void playback.promise.then(() => complete())
          } else complete()
        }
      }
    })
  })
  return {records, server, disconnected: disconnected.promise, firstAudio: firstAudio.promise, playback, endpoint: `http://127.0.0.1:${(server.address() as {port: number}).port}`}
}
async function fixture(t: TestContext, mode = 'normal', profile = descriptor, attachments?: AudioAttachments, authorize = async () => {}) {
  const server = await peer(t, mode)
  const history = await History.open(new MemoryStore(), () => 'isolated-gemini')
  const retained = content(history)
  t.after(() => history.close())
  const state = new State(history), usage = new Usage(state, 0, '1')
  const resource = new GeminiLiveResource(profile, 'controlled-placeholder', clock, retained, {identity: 'controlled-gemini', authorize}, server.endpoint)
  const catalog = new ModelCatalog([resource], [], usage, attachments), selected = catalog.resolve(selection, needs)
  return {...server, retained, history, state, usage, resource, catalog, selected}
}
function port(commands: readonly Message[]): Port & {outputs: (Message & Update)[]} {
  const inputs = [...commands], outputs: (Message & Update)[] = []
  return {outputs, async emit(message) {outputs.push(message); return outputs.length},
    async emitBatch(messages) {return Promise.all(messages.map(message => this.emit(message)))},
    async receive() {return inputs.shift() ?? new Promise<Message>(() => {})}}
}
function livePort(onEvent: (event: any) => void) {
  const inputs: Message[] = [], outputs: (Message & Update)[] = []
  let pending: ReturnType<typeof Promise.withResolvers<Message>> | undefined
  const send = (message: Message) => {if (pending) {pending.resolve(message); pending = undefined} else inputs.push(message)}
  const io: Port & {outputs: (Message & Update)[]} = {outputs,
    async emit(message) {outputs.push(message); onEvent(message.content); return outputs.length},
    async emitBatch(messages) {return Promise.all(messages.map(message => this.emit(message)))},
    async receive() {return inputs.shift() ?? (pending = Promise.withResolvers<Message>()).promise}}
  return {io, send}
}
const command = (id: string, value: Json): Message => ({id, content: value, source: {execution: 'caller', instance: 'root', call: id + '-call'}})
const request = (tools: readonly typeof lookup[] = []) => ({instructions: 'Read the code and speak it briefly.', tools})

for (const mode of ['conversation', 'conversation-late-event', 'conversation-loss', 'conversation-no-checkpoint', 'conversation-revoked', 'conversation-resume-cancel']) test(`${mode} retains one admitted use without replay across a planned continuation or loss`, async t => {
  const success = ['conversation', 'conversation-late-event'].includes(mode)
  let sequence = 0, generation = 0, released = 0, revoked = false
  const cancel = new AbortController()
  const observed: any[] = []
  const io = livePort(value => {if (value.type === 'session.event') {
    observed.push(value.event)
    if (value.event.type === 'connection' && value.event.phase === 'continuing' && mode === 'conversation-revoked') revoked = true
  }})
  const f = await fixture(t, mode, geminiLiveDescriptor('gemini-live', 'conversation'), async (scope, signal) => new AudioAttachment(scope,
    {writable: async () => {}, drain: async () => {}, done: new Promise(() => {}), generation: 0, receive: async stopped => {
      await clock.wait(2, stopped)
      const current = sequence++
      if (current === 220 && success) io.send(command('close', {type: 'close'}))
      if (mode === 'conversation-resume-cancel' && f.records.length === 2) cancel.abort(new Error('Cancelled during replacement setup'))
      return {track: 'audio', sequence: current, epoch: 0, position: current * 480, receivedAt: current * 10,
        format: {encoding: 'pcm_s16le', sampleRate: 48000, channels: 1}, samples: new Int16Array(480).fill(current)}
    }, write: () => ({status: 'accepted', generation}), cut: async () => ({generation: ++generation})}, clock, signal, () => {released++}),
    async () => {if (revoked) throw new Error('Original credential permission was withdrawn')})
  io.send(command('listen', {type: 'listen', audio: {call: 'transport', milliseconds: 1800000}}))
  const result = await f.selected.session.execute(f.selected.session.prepare(request(), f.selected.settings),
    {id: 'session-call', port: io.io, signal: AbortSignal.any([cancel.signal, AbortSignal.timeout(5000)])})
  assert.equal(result.isError, !success, JSON.stringify(result))
  assert.equal(released, 1)
  assert.equal(f.records.length, success || mode === 'conversation-resume-cancel' ? 2 : 1)
  assert.equal(f.records[0]!.setup.sessionResumption.handle, undefined)
  const roots = [(result.content as any).observation?.partial?.$ref ?? (result.content as any).result.observation.partial.$ref,
    ...observed.flatMap(event => event.type === 'response' ? [event.result.content.metadata.retained.$ref] : [])]
  const values = [...new Set(roots.flatMap(root => [...f.retained.memory.closure(root)]))].map(ref => f.retained.memory.get(ref))
  const retainedText = JSON.stringify(values)
  assert.ok(!retainedText.includes('private-latest-checkpoint'))
  if (success) {
    assert.equal(f.records[1]!.setup.sessionResumption.handle, 'private-latest-checkpoint')
    assert.ok(observed.some(event => event.type === 'connection' && event.phase === 'continued' && event.observation.frames_omitted > 0))
    const wire = f.records.flatMap(record => record.inputs.filter(input => input.audio).map(input => Buffer.from(input.audio.data, 'base64').readInt16LE(0)))
    assert.equal(new Set(wire).size, wire.length, 'No admitted frame is submitted again after a checkpoint')
    assert.ok(wire.every((value, i) => i === 0 || value > wire[i - 1]!))
    const totals = await f.usage.read() as any
    assert.equal(totals.completed, 1); assert.equal(totals.unknown, 1); assert.equal(totals.uncovered, 0); assert.equal(totals.stopped, false)
    assert.ok(retainedText.includes('input_segments'))
    const inputParts = values.filter(value => typeof value === 'string' && value.startsWith('[{"'))
      .flatMap(value => {try {const parsed = JSON.parse(value as string); return parsed.filter((item: any) => item.track === 'audio')} catch {return []}})
    assert.ok(inputParts.some(frame => frame.submission === 'omitted-during-continuation'))
    assert.ok(inputParts.length >= 100, 'Original incremental input is reachable through its retained final closure')
    if (mode === 'conversation-late-event') {
      assert.ok(retainedText.includes('retired-proposal'))
      assert.ok(retainedText.includes('retired_connection'))
      assert.ok(observed.filter(event => event.type === 'response').every(event => event.result.content.calls.length === 0))
    }
  } else assert.equal((await f.usage.read() as any).uncovered, 1)
})

test('long input continues through a delayed Content acknowledgment and joins its original retained segments', async t => {
  let sequence = 0, storageWait = false, advanced = false
  const io = livePort(() => {})
  const f = await fixture(t, 'conversation-storage', geminiLiveDescriptor('gemini-live', 'conversation'), async (scope, signal) => new AudioAttachment(scope,
    {writable: async () => {}, drain: async () => {}, done: new Promise(() => {}), generation: 0, receive: async stopped => {
      await clock.wait(2, stopped)
      const current = sequence++
      if (current === 220) io.send(command('close', {type: 'close'}))
      return {track: 'audio', sequence: current, epoch: 0, position: current * 480, receivedAt: current * 10,
        format: {encoding: 'pcm_s16le', sampleRate: 48000, channels: 1}, samples: new Int16Array(480).fill(current)}
    }, write: () => ({status: 'accepted', generation: 0}), cut: async () => ({generation: 1})}, clock, signal, () => {}))
  const admit = f.retained.admit.bind(f.retained)
  f.retained.admit = async bytes => {
    if (!storageWait) {
      storageWait = true
      const before = sequence
      await clock.wait(120, new AbortController().signal)
      advanced = sequence > before + 10
    }
    return admit(bytes)
  }
  io.send(command('listen', {type: 'listen', audio: {call: 'transport', milliseconds: 1800000}}))
  const result = await f.selected.session.execute(f.selected.session.prepare(request(), f.selected.settings),
    {id: 'session-call', port: io.io, signal: AbortSignal.timeout(5000)})
  assert.equal(result.isError, false, JSON.stringify(result)); assert.equal(advanced, true)
  const observation = (result.content as any).result.observation
  assert.equal(observation.worker_joined, true)
  const values = [...f.retained.memory.closure(observation.partial.$ref)].map(ref => f.retained.memory.get(ref))
  const frames = values.filter(value => typeof value === 'string' && value.startsWith('[{')).flatMap(value =>
    (JSON.parse(value as string) as any[]).filter(frame => frame.track === 'audio'))
  const wire = f.records[0]!.inputs.filter(input => input.audio)
  assert.ok(wire.length <= frames.length)
  assert.equal(frames.length * 480, (result.content as any).media.input_samples)
  assert.equal(new Set(frames.map(frame => frame.sequence)).size, frames.length)
})

test('closing on an exact segment boundary joins the last Content admission after earlier response retention', async t => {
  let sequence = 0, retainedLast = false
  const reported = Promise.withResolvers<void>()
  const io = livePort(value => {if (value.type === 'session.event' && value.event?.type === 'response') reported.resolve()})
  const f = await fixture(t, 'conversation-tail', geminiLiveDescriptor('gemini-live', 'conversation'), async (scope, signal) => new AudioAttachment(scope,
    {writable: async () => {}, drain: async () => {}, done: new Promise(() => {}), generation: 0, receive: async stopped => {
      if (sequence === 3) await reported.promise
      await clock.wait(2, stopped)
      const current = sequence++
      return {track: 'audio', sequence: current, epoch: 0, position: current * 480, receivedAt: current * 10,
        format: {encoding: 'pcm_s16le', sampleRate: 48000, channels: 1}, samples: new Int16Array(480).fill(current)}
    }, write: () => ({status: 'accepted', generation: 0}), cut: async () => ({generation: 1})}, clock, signal, () => {}))
  const admit = f.retained.admit.bind(f.retained)
  f.retained.admit = async bytes => {
    const imported = importBundle(bytes)
    if (typeof imported.memory.get(imported.root) === 'string') {
      await clock.wait(150, new AbortController().signal)
      retainedLast = true
    }
    return admit(bytes)
  }
  io.send(command('listen', {type: 'listen', audio: {call: 'transport', milliseconds: 1030}}))
  const result = await f.selected.session.execute(f.selected.session.prepare(request(), f.selected.settings),
    {id: 'session-call', port: io.io, signal: AbortSignal.timeout(5000)})
  assert.equal(result.isError, false, JSON.stringify(result)); assert.equal(sequence, 103); assert.equal(retainedLast, true)
  const partial = (result.content as any).result.observation.partial
  assert.ok(partial?.$ref, 'The last in-flight segment must be linked from the original close observation')
  const values = [...f.retained.memory.closure(partial.$ref)].map(ref => f.retained.memory.get(ref))
  const frames = values.filter(value => typeof value === 'string' && value.startsWith('[{')).flatMap(value =>
    (JSON.parse(value as string) as any[]).filter(frame => frame.track === 'audio'))
  assert.equal(frames.length, 100)
  assert.equal(frames[0].sequence, 3); assert.equal(frames.at(-1).sequence, 102)
})

for (const mode of ['stall', 'response', 'pressure']) test(mode === 'pressure' ? 'exhausted input retention stops once and preserves its original bounded tail'
  : `a bounded multi-second storage stall preserves continuous input${mode === 'response' ? ' while publishing a response' : ''}`, async t => {
  const pressure = mode === 'pressure'
  const lifetime = new AbortController(), signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(20000)])
  t.after(() => lifetime.abort())
  const source = new EventTarget(), buffered = once(source, 'buffered', {signal})
  void buffered.catch(() => {})
  let sequence = 0, delayed = false, advanced = false
  const io = livePort(() => {})
  const f = await fixture(t, mode === 'response' ? 'conversation-storage-response' : 'conversation-storage', geminiLiveDescriptor('gemini-live', 'conversation'), async (scope, signal) => new AudioAttachment(scope,
    {writable: async () => {}, drain: async () => {}, done: new Promise(() => {}), generation: 0, receive: async stopped => {
      // Exercise input/storage overlap independently of the host's timer rate.
      // Three complete segments must arrive while the first admission is held.
      if (sequence === 300) source.dispatchEvent(new Event('buffered'))
      await yieldIO(undefined, {signal: stopped})
      const current = sequence++
      return {track: 'audio', sequence: current, epoch: 0, position: current * 480, receivedAt: current * 10,
        format: {encoding: 'pcm_s16le', sampleRate: 48000, channels: 1}, samples: new Int16Array(480).fill(current)}
    }, write: () => ({status: 'accepted', generation: 0}), cut: async () => ({generation: 1})}, clock, signal, () => {}))
  const admit = f.retained.admit.bind(f.retained)
  f.retained.admit = async bytes => {
    if (!delayed) {
      delayed = true
      if (pressure) await f.disconnected
      else await Promise.all([clock.wait(2300, signal), buffered])
      advanced = sequence >= 300
    }
    return admit(bytes)
  }
  io.send(command('listen', {type: 'listen', audio: {call: 'transport', milliseconds: pressure ? 15000 : 7000}}))
  const result = await f.selected.session.execute(f.selected.session.prepare(request(), f.selected.settings),
    {id: 'session-call', port: io.io, signal})
  assert.equal(result.isError, pressure, JSON.stringify(result)); assert.equal(advanced, true)
  const observation = pressure ? (result.content as any).observation : (result.content as any).result.observation
  assert.ok(observation.input_retention_peak_segments >= 3 && observation.input_retention_peak_segments <= 8)
  const responses = io.io.outputs.map(message => message.content as any).filter(value => value.type === 'session.event' && value.event?.type === 'response')
  assert.equal(responses.length, mode === 'response' ? 1 : 0)
  const roots = [observation.partial.$ref, ...responses.map(value => value.event.result.content.metadata.retained.$ref)]
  const values = [...new Set(roots.flatMap(root => [...f.retained.memory.closure(root)]))].map(ref => f.retained.memory.get(ref))
  const frames = values.filter(value => typeof value === 'string' && value.startsWith('[{')).flatMap(value =>
    (JSON.parse(value as string) as any[]).filter(frame => frame.track === 'audio'))
  assert.equal(frames.length, pressure ? 900 : 700); assert.equal(new Set(frames.map(frame => frame.sequence)).size, frames.length)
  assert.equal(f.records[0]!.inputs.filter(input => input.audio).length, frames.length)
  if (pressure) {
    assert.match((result.content as any).error, /retention backlog/)
    assert.equal((await f.usage.read() as any).uncovered, 1)
  }
})

test('streaming admits Usage before input and plays before provider completion, without buffering either whole turn', async t => {
  let sequence = 0, writes = 0, released = 0
  const f = await fixture(t, 'stream', geminiLiveDescriptor('gemini-live', 'stream'), async (scope, signal) => new AudioAttachment(scope,
    {writable: async () => {}, drain: async () => {}, done: new Promise(() => {}), generation: 0, receive: async () => {
      assert.equal((await f.usage.read() as any).pending, 1)
      if (sequence === 1) await f.firstAudio
      const current = sequence++
      return {track: 'audio', sequence: current, epoch: 0, position: current * 480, receivedAt: current * 10,
        format: {encoding: 'pcm_s16le', sampleRate: 48000, channels: 1}, samples: new Int16Array(480).fill(123)}
    }, write: () => {writes++; f.playback.resolve(); return {status: 'accepted', generation: 0}},
    cut: async () => ({generation: 1})}, clock, signal, () => {released++}))
  const io = port([command('audio', {type: 'respond', audio: {call: 'transport', milliseconds: 20}}), command('close', {type: 'close'})])
  const result = await f.selected.session.execute(f.selected.session.prepare(request(), f.selected.settings),
    {id: 'session-call', port: io, signal: AbortSignal.timeout(5000)})
  assert.equal(result.isError, false, JSON.stringify(result))
  assert.equal(sequence, 2); assert.equal(released, 1); assert.equal(writes, 22)
  const response = io.outputs.find(message => (message.content as any).type === 'session.response')!.content as any
  assert.equal(response.media.delivery, 'locally-accepted')
  assert.equal(response.media.observation.output_pending_samples, 0)
  const retained = await f.retained.value(response.result.content.metadata.retained.$ref) as any
  assert.equal(retained.audio.samples, 5280)
  assert.deepEqual(retained.input_observation, {complete: true, reason: null, frames_submitted: 2})
  const totals = await f.usage.read() as any
  assert.equal(totals.completed, 1); assert.equal(totals.unknown, 0); assert.equal(totals.pending, 0)
})

test('a streamed input gap retains offending packets and an unknown charge after the first SDK submission', async t => {
  let sequence = 0
  const f = await fixture(t, 'normal', geminiLiveDescriptor('gemini-live', 'stream'), async (scope, signal) => new AudioAttachment(scope,
    {writable: async () => {}, drain: async () => {}, done: new Promise(() => {}), generation: 0, receive: async () => {
      if (sequence) await f.firstAudio
      const current = sequence++ * 2
      return {track: 'audio', sequence: current, epoch: 0, position: current * 480, receivedAt: current * 10,
        format: {encoding: 'pcm_s16le', sampleRate: 48000, channels: 1}, samples: new Int16Array(480).fill(321)}
    }, write: () => {throw new Error('Unexpected output')}, cut: async () => ({generation: 1})}, clock, signal, () => {}))
  const io = port([command('audio', {type: 'respond', audio: {call: 'transport', milliseconds: 20}})])
  const result = await f.selected.session.execute(f.selected.session.prepare(request(), f.selected.settings),
    {id: 'session-call', port: io, signal: AbortSignal.timeout(5000)})
  assert.equal(result.isError, true)
  const observation = (result.content as any).observation
  assert.equal(observation.worker_joined, true)
  const retained = await f.retained.value(observation.partial.$ref) as any
  const frames = JSON.parse(await f.retained.value(retained.input.$ref) as string)
  assert.deepEqual(frames.map((frame: any) => frame.sequence), [0, 2])
  assert.deepEqual(retained.input_observation, {complete: false, reason: 'source-gap-or-format-change', frames_submitted: 1})
  assert.equal(f.records.length, 1)
  assert.equal(f.records[0]!.inputs.filter(input => input.audio).length, 1)
  assert.equal(f.records[0]!.inputs.filter(input => input.activityEnd).length, 0)
  const totals = await f.usage.read() as any
  assert.equal(totals.completed, 0); assert.equal(totals.unknown, 1); assert.equal(totals.pending, 0)
})

for (const mode of ['live', 'live-unpriced']) test(`${mode} keeps one admitted input, cuts interrupted output and never submits cancelled function results`, async t => {
  let sequence = 0, generation = 0, released = 0
  const writes: {generation: number; samples: Int16Array}[] = []
  const f = await fixture(t, mode, geminiLiveDescriptor('gemini-live', 'live'), async (scope, signal) => new AudioAttachment(scope,
    {writable: async () => {}, drain: async () => {}, done: new Promise(() => {}), get generation() {return generation}, receive: async stopped => {
      await clock.wait(10, stopped)
      assert.equal((await f.usage.read() as any).pending, 1)
      const current = sequence++
      return {track: 'audio', sequence: current, epoch: 0, position: current * 480, receivedAt: current * 10,
        format: {encoding: 'pcm_s16le', sampleRate: 48000, channels: 1}, samples: new Int16Array(480)}
    }, write: (samples, expected) => {assert.equal(expected, generation); writes.push({generation, samples}); return {status: 'accepted', generation}},
    cut: async () => ({generation: ++generation})}, clock, signal, () => {released++}))
  const received: any[] = []
  const p = livePort(content => {
    if (content.type !== 'session.event') return
    const event = content.event; received.push(event)
    if (event.type === 'tool_call_cancelled') p.send(command('late-tool', {type: 'respond', results: [{id: 'live-tool', output: {code: 'violet'}}]}))
    if (event.type === 'response' && event.complete && event.turn === 2) p.send(command('close', {type: 'close'}))
  })
  p.send(command('listen', {type: 'listen', audio: {call: 'transport', milliseconds: 10000}}))
  const result = await f.selected.session.execute(f.selected.session.prepare(request([lookup]), f.selected.settings),
    {id: 'session-call', port: p.io, signal: AbortSignal.timeout(5000)})
  assert.equal(result.isError, false, JSON.stringify(result))
  assert.equal(released, 1); assert.ok(generation >= 3)
  assert.equal(f.records.length, 1)
  assert.equal(f.records[0]!.setup.realtimeInputConfig.automaticActivityDetection.disabled, false)
  assert.equal(f.records[0]!.results.length, 0)
  assert.ok(!f.records[0]!.inputs.some(input => input.activityStart || input.activityEnd))
  // SDK worker termination and the peer's final observation are distinct.
  // Join the controlled socket before inspecting its complete input trace.
  await Promise.race([f.disconnected, delay(2000).then(() => {throw new Error('Controlled peer did not observe closure')})])
  // SDK submission and worker join do not promise network drain. The final
  // marker may be lost; the unreported input tail stays unknown below. Never
  // require recovery or a resend merely to manufacture an observed marker.
  assert.ok(f.records[0]!.inputs.filter(input => input.audioStreamEnd).length <= 1)
  const endedAt = f.records[0]!.inputs.findIndex(input => input.audioStreamEnd)
  if (endedAt >= 0) assert.ok(!f.records[0]!.inputs.slice(endedAt + 1).some(input => input.audio))
  assert.ok(received.some(event => event.type === 'interrupted' && event.observation.output_discarded_samples > 0))
  assert.ok(received.some(event => event.type === 'tool_results' && event.cancelled.includes('live-tool')))
  const turns = received.filter(event => event.type === 'response' && event.complete)
  assert.equal(turns.length, mode === 'live' ? 2 : 1)
  assert.equal(turns[0].result.content.status, 'incomplete')
  assert.ok(writes.length > 0)
  const totals = await f.usage.read() as any
  assert.equal(totals.completed, 1); assert.equal(totals.unknown, 1); assert.equal(totals.pending, 0)
  const receipt = (await f.state.get('model-usage', address('listen-call'))).value as any
  assert.equal(receipt.observations.length, turns.length)
  assert.ok(receipt.observations.every((item: any) => item.evidence.metadata.retained))
  assert.equal((result.content as any).result.reason, mode === 'live' ? 'closed-by-caller' : 'spending-threshold')
})

for (const mode of ['normal', 'stream-overflow']) test(`output overflow preserves ${mode === 'normal' ? 'observed complete' : 'unknown unfinished'} provider charge`, async t => {
  let sequence = 0
  const original = geminiLiveDescriptor('gemini-live', 'stream')
  const profile = {...original, output_audio: {...original.output_audio!, max_buffer_samples: 241}}
  const f = await fixture(t, mode, profile, async (scope, signal) => new AudioAttachment(scope,
    {writable: async () => {}, drain: async () => {}, done: new Promise(() => {}), generation: 0, receive: async () => {
      const current = sequence++
      return {track: 'audio', sequence: current, epoch: 0, position: current * 480, receivedAt: current * 10,
        format: {encoding: 'pcm_s16le', sampleRate: 48000, channels: 1}, samples: new Int16Array(480)}
    }, write: () => {throw new Error('Unexpected output')}, cut: async () => ({generation: 1})}, clock, signal, () => {}))
  const io = port([command('audio', {type: 'respond', audio: {call: 'transport', milliseconds: 20}})])
  const result = await f.selected.session.execute(f.selected.session.prepare(request(), f.selected.settings),
    {id: 'session-call', port: io, signal: AbortSignal.timeout(5000)})
  assert.equal(result.isError, true)
  assert.equal((result.content as any).media.output_error, 'Audio output buffer exhausted')
  assert.equal((result.content as any).observation.worker_joined, true)
  const totals = await f.usage.read() as any
  assert.equal(totals.completed, mode === 'normal' ? 1 : 0)
  assert.equal(totals.unknown, mode === 'normal' ? 0 : 1)
  assert.equal(totals.pending, 0)
  if (mode === 'normal') assert.equal((io.outputs.at(-1)!.content as any).media.delivery, 'incomplete-no-retry')
})

for (const mode of ['stream-input-loss', 'cancel']) test(`${mode} joins input acquisition and preserves partial streaming evidence`, async t => {
  let sequence = 0, released = 0
  const cancel = new AbortController()
  const f = await fixture(t, mode, geminiLiveDescriptor('gemini-live', 'stream'), async (scope, signal) => new AudioAttachment(scope,
    {writable: async () => {}, drain: async () => {}, done: new Promise(() => {}), generation: 0, receive: async stopped => {
      if (sequence) await clock.wait(100, stopped)
      const current = sequence++
      return {track: 'audio', sequence: current, epoch: 0, position: current * 480, receivedAt: current * 10,
        format: {encoding: 'pcm_s16le', sampleRate: 48000, channels: 1}, samples: new Int16Array(480)}
    }, write: () => {throw new Error('Unexpected playback')}, cut: async () => ({generation: 1})}, clock, signal, () => {released++}))
  const io = port([command('audio', {type: 'respond', audio: {call: 'transport', milliseconds: 5000}})])
  const running = f.selected.session.execute(f.selected.session.prepare(request(), f.selected.settings),
    {id: 'session-call', port: io, signal: AbortSignal.any([cancel.signal, AbortSignal.timeout(5000)])})
  await f.firstAudio
  if (mode === 'cancel') cancel.abort(new Error('Controlled cancellation during streaming input'))
  const result = await running
  assert.equal(result.isError, true); assert.equal(released, 1)
  assert.equal((result.content as any).observation.worker_joined, true)
  const retained = await f.retained.value((result.content as any).observation.partial.$ref) as any
  assert.equal(retained.input_observation.complete, false)
  assert.ok(retained.input)
  assert.equal(f.records.length, 1)
  const totals = await f.usage.read() as any
  assert.equal(totals.unknown, 1); assert.equal(totals.pending, 0)
})

test('streaming profiles require paired bounded formats and the Usage owner before opening', async t => {
  const profile = geminiLiveDescriptor('gemini-live', 'stream')
  assert.deepEqual(readModelDescriptor(profile), profile)
  for (const invalid of [
    {...profile, output_audio: {...profile.output_audio, max_buffer_samples: 1048577}},
    {...profile, output_audio: {...profile.output_audio, max_buffer_samples: undefined}},
    {...profile, input_audio: {...profile.input_audio, delivery: undefined}},
  ]) assert.throws(() => readModelDescriptor(JSON.parse(JSON.stringify(invalid))), /bounded|profile/)
  const f = await fixture(t, 'normal', profile)
  const selected = new ModelCatalog([f.resource]).resolve(selection, needs)
  const result = await selected.session.execute(selected.session.prepare(request(), selected.settings),
    {id: 'session-call', port: port([]), signal: AbortSignal.timeout(5000)})
  assert.equal(result.isError, true); assert.equal(f.records.length, 0)
})

test('Gemini audio turn retains exact input, sends manual boundaries and settles before bounded playback', async t => {
  for (const refuse of [false, true]) await t.test(refuse ? 'output-full' : 'duplex', async t => {
    let sequence = 0, generation = 0, released = 0
    const writes: Int16Array[] = [], scopes: unknown[] = []
    const done = Promise.withResolvers<void>()
    const f = await fixture(t, 'normal', geminiLiveDescriptor('gemini-live', 'duplex'), async (scope, signal) => {
      scopes.push(scope)
      return new AudioAttachment(scope, {writable: async () => {}, drain: async () => {}, done: done.promise, generation,
        receive: async () => {const current = sequence++; return {track: 'audio', sequence: current, epoch: 0, position: current * 480,
          receivedAt: current * 10, format: {encoding: 'pcm_s16le', sampleRate: 48000, channels: 1}, samples: new Int16Array(480).fill(1234)}},
        write: samples => {if (refuse) return {status: 'full', generation}; writes.push(samples); return {status: 'accepted', generation}},
        cut: async () => ({generation: ++generation})}, clock, signal, () => {released++})
    })
    const io = port([command('audio', {type: 'respond', audio: {call: 'transport', milliseconds: 20}}), command('close', {type: 'close'})])
    const run = f.selected.session.execute(f.selected.session.prepare(request(), f.selected.settings),
      {id: 'session-call', port: io, signal: AbortSignal.timeout(10000)})
    if (refuse) await assert.rejects(run, /delivery ended/)
    else assert.equal((await run).isError, false)
    assert.deepEqual(scopes, [{invocation: 'session-call', sender: 'audio-call', source: 'transport', milliseconds: 20}])
    const inputs = f.records[0]!.inputs
    assert.deepEqual(inputs[0], {activityStart: {}}); assert.deepEqual(inputs.at(-1), {activityEnd: {}})
    const chunks = inputs.filter(input => input.audio)
    assert.equal(chunks.length, 2)
    assert.ok(chunks.every(input => input.audio.mimeType === 'audio/pcm;rate=48000' && Buffer.from(input.audio.data, 'base64').readInt16LE(0) === 1234))
    const response = io.outputs.find(message => (message.content as any).type === 'session.response')!.content as any
    assert.equal(response.media.delivery, refuse ? 'incomplete-no-retry' : 'locally-accepted')
    const retained = await f.retained.value(response.result.content.metadata.retained.$ref) as any
    const original = JSON.parse(await f.retained.value(retained.input.$ref) as string)
    assert.equal(original.length, 2); assert.equal(original[1].position, 480)
    assert.equal(Buffer.from(original[0].data, 'base64').readInt16LE(0), 1234)
    assert.equal(writes.length, refuse ? 0 : 2)
    const usage = await f.usage.read() as any
    assert.equal(usage.completed, 1); assert.equal(usage.unknown, 0); assert.equal(usage.pending, 0)
    assert.equal(released, 1); assert.equal(generation, 1)
  })
})

test('an incomplete audio window retains its packets and refuses before provider dispatch or Usage', async t => {
  let sequence = 0
  const f = await fixture(t, 'normal', geminiLiveDescriptor('gemini-live', 'duplex'), async (scope, signal) => new AudioAttachment(scope,
    {writable: async () => {}, drain: async () => {}, done: new Promise(() => {}), generation: 0,
      receive: async () => {const current = sequence++ * 2; return {track: 'audio', sequence: current, epoch: 0, position: current * 480,
        receivedAt: current * 10, format: {encoding: 'pcm_s16le', sampleRate: 48000, channels: 1}, samples: new Int16Array(480).fill(4321)}},
      write: () => {throw new Error('Unexpected playback')}, cut: async () => {throw new Error('Source already ended')}}, clock, signal, () => {}))
  const io = port([command('audio', {type: 'respond', audio: {call: 'transport', milliseconds: 20}})])
  const result = await f.selected.session.execute(f.selected.session.prepare(request(), f.selected.settings),
    {id: 'session-call', port: io, signal: AbortSignal.timeout(10000)})
  assert.equal(result.isError, true)
  const observed = result.content as any
  assert.equal(observed.reason, 'source-gap-or-format-change')
  assert.deepEqual(observed.frames.map((frame: any) => frame.sequence), [0, 2])
  assert.equal(observed.frames[1].samples[0], 4321)
  assert.equal(observed.media.native_cut, 'unconfirmed')
  assert.equal(f.records[0]!.inputs.length, 0)
  const usage = await f.usage.read() as any
  assert.equal(usage.completed, 0); assert.equal(usage.unknown, 0); assert.equal(usage.pending, 0)
})

test('transport loss during an admitted audio turn closes the model and preserves the unknown charge', async t => {
  let sequence = 0, released = 0
  const done = Promise.withResolvers<void>()
  const f = await fixture(t, 'audio-silence', geminiLiveDescriptor('gemini-live', 'duplex'), async (scope, signal) => new AudioAttachment(scope,
    {writable: async () => {}, drain: async () => {}, done: done.promise, generation: 0,
      receive: async () => {const current = sequence++; return {track: 'audio', sequence: current, epoch: 0, position: current * 480,
        receivedAt: current * 10, format: {encoding: 'pcm_s16le', sampleRate: 48000, channels: 1}, samples: new Int16Array(480)}},
      write: () => {throw new Error('Unexpected playback')}, cut: async () => ({generation: 1})}, clock, signal, () => {released++}))
  const io = port([command('audio', {type: 'respond', audio: {call: 'transport', milliseconds: 20}})])
  const result = f.selected.session.execute(f.selected.session.prepare(request(), f.selected.settings),
    {id: 'session-call', port: io, signal: AbortSignal.timeout(10000)})
  void result.catch(() => {})
  for (let i = 0; i < 500 && !f.records[0]?.inputs.some(input => input.activityEnd); i++) await delay(5)
  assert.ok(f.records[0]?.inputs.some(input => input.activityEnd))
  done.resolve()
  await assert.rejects(result, /audio use ended/)
  assert.equal(released, 1); assert.equal(f.records.length, 1)
  const usage = await f.usage.read() as any
  assert.equal(usage.completed, 0); assert.equal(usage.unknown, 1); assert.equal(usage.pending, 0)
})

test('Gemini SDK uses blocking tools, retains real PCM and meters a complete provider turn once', async t => {
  const f = await fixture(t)
  const io = port([command('input', {type: 'respond', input: 'Read the code'}),
    command('tools', {type: 'respond', results: [{id: 'call-1', output: {code: 'violet'}}]}), command('close', {type: 'close'})])
  const result = await f.selected.session.execute(f.selected.session.prepare(request([lookup]), f.selected.settings),
    {id: 'session-call', port: io, signal: AbortSignal.timeout(10000)})
  assert.equal(result.isError, false)
  assert.equal(f.records.length, 1)
  const setup = f.records[0]!.setup
  assert.deepEqual(setup.generationConfig.responseModalities, ['AUDIO'])
  assert.equal(setup.tools[0].functionDeclarations[0].behavior, 'BLOCKING')
  assert.equal(setup.realtimeInputConfig.automaticActivityDetection.disabled, true)
  assert.equal(setup.sessionResumption, undefined)
  assert.equal(f.records[0]!.results[0].functionResponses[0].id, 'call-1')
  const responses = io.outputs.filter(item => (item.content as any).type === 'session.response').map(item => (item.content as any).result.content)
  assert.equal(responses[0].status, 'tool_calls')
  assert.equal(responses[0].usage, null)
  assert.equal(responses[1].text, 'The code is violet.')
  const retained = await f.retained.value(responses[1].metadata.retained.$ref) as any
  assert.equal(retained.audio.samples, 480)
  assert.equal(Buffer.from(await f.retained.value(retained.audio.data.$ref) as string, 'base64').length, 960)
  assert.deepEqual(JSON.parse(await f.retained.value(retained.events.$ref) as string)[0].usageMetadata, rawUsage)
  const totals = await f.usage.read() as any
  assert.equal(totals.completed, 1); assert.equal(totals.unknown, 0); assert.equal(totals.usd, '0.0003375')
  assert.ok((await f.state.get('model-usage', address('input-call'))).value)
  assert.equal((await f.state.get('model-usage', address('tools-call'))).version, 0)
  assert.equal((result.content as any).observation.worker_joined, true)
  assert.ok(!Buffer.from(await f.history.export()).includes(Buffer.from('ephemeral-checkpoint-not-to-be-retained')))
})

test('Gemini frontmatter executes only the declared tool through Control and keeps the provider context', async t => {
  const server = await peer(t)
  let usage: Usage
  const retained: ComponentContent = {admit: bytes => machine.admit(bytes), export: root => machine.export(root), value: root => machine.value(root)}
  const resource = new GeminiLiveResource(descriptor, 'controlled', clock, retained, {identity: 'fixture'}, server.endpoint)
  const catalog = new ModelCatalog([resource], [], {bind: (...args) => usage.bind(...args)})
  const grants = [descriptor.connection, "machine.call.read", "machine.call.send", 'lookup']
  let executions = 0
  const machine = await compose(new MemoryStore(), owner => {
    usage = new Usage(owner.state!, 0, '1')
    return [...catalog.bindings, ...new Communication(owner, clock, grants).bindings,
      {id: 'lookup', version: '1', tool: {definition: lookup, async execute() {executions++; return {isError: false, content: {code: 'violet'}}}}}]
  }, 3, {clock, load: compositionLoader(catalog, grants)})
  t.after(() => machine.close())
  const root = await machine.prepare(buildComposition([{path: 'voice.md', content: `---
name: voice
description: Read one code through a declared tool.
model:
  provider: gemini-live
  id: gemini-3.8-live
  max_output_tokens: 128
  voice: Kore
tools: [lookup]
---
Call lookup, then speak the returned code.
`}], 'voice', [], grants), grants)
  const id = await machine.invoke(root, 'voice', 'Read the code', {calls: 32, steps: 64, concurrency: 3, deadline: Date.now() + 10000})
  const outcome = await machine.run(id)
  assert.deepEqual(outcome, {status: 'completed', content: 'The code is violet.'})
  assert.equal(executions, 1); assert.equal(server.records.length, 1)
  assert.equal(server.records[0]!.setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, 'Kore')
  assert.equal((await usage!.read() as any).completed, 1)
})

test('a native live prompt borrows only parent audio and cancels its own tool while listening continues', async t => {
  const server = await peer(t, 'live'), runtime = new JavaScript(), store = new MemoryStore()
  let usage: Usage, frames = 0, released = 0, writes = 0, toolStarted = 0, toolAborted = 0
  class Audio extends RealtimeAudioResource {
    readonly name = 'rtc'; readonly version = '1'
    active = new Map<string, RealtimeAudioConnection>()
    constructor() {super('rtc', 'audio', 'controlled-audio')}
    async validate() {}
    connection(id: string) {return this.active.get(id)}
    async start(id: string, _args: Json, signal: AbortSignal): Promise<RealtimeAudioConnection> {
      const done = Promise.withResolvers<void>()
      let generation = 0
      let peerClaim: string | undefined
      const io: RealtimeAudioConnection = {writable: async () => {}, drain: async () => {}, done: done.promise, get generation() {return generation},
        get peerClaim() {return peerClaim}, claimPeer: async participant => {if (peerClaim) throw new Error('Peer already claimed'); peerClaim = participant; return {iceServers: [], iceTransportPolicy: 'all'}},
        offer: async () => ({type: 'offer', sdp: '', track: 'audio', mid: '0'}), answer: async () => {},
        receive: async cancel => {
          await delay(30, undefined, {signal: cancel})
          const sequence = frames++
          assert.equal((await usage.read() as any).pending >= 1, true)
          return {track: 'audio', sequence, epoch: 0, position: sequence * 480, receivedAt: sequence * 10,
            format: {encoding: 'pcm_s16le', sampleRate: 48000, channels: 1}, samples: new Int16Array(480).fill(123)}
        },
        write: (_samples, expected) => {assert.equal(expected, generation); writes++; return {status: 'accepted', generation}},
        cut: async () => ({generation: ++generation}),
        attach: (scope, cancel) => new AudioAttachment(scope, io, clock, AbortSignal.any([signal, cancel]), () => {released++}),
        result: () => ({closed: !this.active.has(id)}),
        read: async () => ({active: this.active.has(id)}),
        close: async () => {this.active.delete(id); done.resolve()},
      }
      this.active.set(id, io)
      return io
    }
  }
  const audio = new Audio(), profile = geminiLiveDescriptor('gemini-live', 'live')
  const retained: ComponentContent = {admit: bytes => machine.admit(bytes), export: root => machine.export(root), value: root => machine.value(root)}
  const resource = new GeminiLiveResource({...profile, session: {...profile.session, max_responses: 2}},
    'controlled', clock, retained, {identity: 'controlled-native-live'}, server.endpoint)
  const finite = new GeminiLiveResource(descriptor, 'controlled', clock, retained, {identity: 'controlled-finite'}, server.endpoint)
  const catalog = new ModelCatalog([finite, resource], [descriptor.connection], {
    bind: (...args) => usage.bind(...args), observe: (...args) => usage.observe(...args),
  }, (scope, signal) => audioAttachments(machine, [audio])(scope, signal))
  const grants = [profile.connection, descriptor.connection, "machine.call.read", "machine.call.send", "machine.call.cancel", 'rtc.open_audio', 'lookup']
  const machine = await compose(store, owner => {
    usage = new Usage(owner.state!, 0, '1')
    return [...catalog.bindings, ...new Communication(owner, clock, grants).bindings, realtimeAudioBinding(audio),
      {id: 'lookup', version: '1', tool: {definition: lookup, async execute(_args, call) {
        toolStarted++
        await new Promise<void>(resolve => {
          if (call.signal.aborted) resolve()
          else call.signal.addEventListener('abort', () => {toolAborted++; resolve()}, {once: true})
        })
        return {isError: false, content: {lateEffect: 'retained'}}
      }}}]
  }, 6, {clock, load: compositionLoader(catalog, grants, runtime)})
  t.after(async () => {await machine.close(); await runtime.close()})
  const voice = await readFile(new URL('../bundles/audio-session/voice.md', import.meta.url), 'utf8')
  const root = await machine.prepare(buildComposition([{path: 'voice.md', content: voice}, {path: 'main.md', content: `---
name: main
description: Compose a bounded source and an independent voice prompt.
language: javascript
tools:
  - rtc.open_audio: {async: true}
  - voice: {async: true}
  - machine.call.read
  - machine.call.send
---
export default async function(input, tools, context) {
  const opened = tools['rtc.open_audio']({seconds:10});
  const audio = await context.receipt(opened);
  await tools["machine.call.read"]({call:audio.callId,wait:1000});
  const result = await tools.voice({audio:{call:audio.callId,milliseconds:5000}});
  await tools["machine.call.send"]({call:audio.callId,content:{type:'close'}});
  await opened;
  return result;
}`}], 'main', ['voice'], grants), grants)
  const id = await machine.invoke(root, 'main', {}, {calls: 80, steps: 150, concurrency: 6, deadline: Date.now() + 8000})
  const outcome = await machine.run(id)
  assert.equal(outcome.status, 'completed', JSON.stringify({outcome, executions: machine.executions}))
  assert.equal(server.records.length, 1)
  assert.equal(server.records[0]!.setup.realtimeInputConfig.automaticActivityDetection.disabled, false)
  assert.equal(toolStarted, 1); assert.equal(toolAborted, 1)
  assert.equal(server.records[0]!.results.length, 0)
  assert.ok(frames >= 16); assert.ok(writes > 0); assert.equal(released, 1)
  assert.equal(audio.active.size, 0)
  const prompt = machine.executions.find(view => view.target.definition.name === 'voice')!
  assert.equal(prompt.calls.find(call => call.target?.id === 'lookup')!.outcome!.status, 'cancelled')
  assert.equal(prompt.calls.filter(call => call.target?.id === "machine.call.cancel").length >= 1, true)
  assert.equal((await usage!.read() as any).pending, 0)
  const records = (await Array.fromAsync(store.read())).map(record => JSON.parse(record))
  assert.match(JSON.stringify(records), /lateEffect/)
  const early = await machine.invoke(root, 'voice', {audio: {call: 'never-opened', milliseconds: 10}},
    {calls: 8, steps: 8, concurrency: 3, deadline: Date.now() + 3000})
  await machine.send(early, {id: 'early-close', content: {type: 'close'}})
  assert.deepEqual(await machine.run(early), {status: 'completed', content: {status: 'closed-before-listening'}})
  assert.equal(server.records.length, 1, 'Early close must not open another provider context')
})

for (const mode of ['ambiguous-usage', 'incomplete-usage']) test(`${mode} stays unpriced and prevents another turn under a threshold`, async t => {
  const f = await fixture(t, mode)
  const io = port([command('first', {type: 'respond', input: 'Hello'}), command('second', {type: 'respond', input: 'Again'})])
  const result = await f.selected.session.execute(f.selected.session.prepare(request(), f.selected.settings),
    {id: 'session-call', port: io, signal: AbortSignal.timeout(10000)})
  assert.equal(result.isError, true)
  assert.equal((result.content as any).error.type, 'spending_threshold')
  assert.equal(f.records[0]!.inputs.length, 1)
  assert.equal((await f.usage.read() as any).unknown, 1)
})

test('abandoning a Gemini tool exchange leaves its original dispatch unknown and does not submit tool results', async t => {
  const f = await fixture(t)
  const io = port([command('input', {type: 'respond', input: 'Read the code'}), command('abandon', {type: 'close'})])
  await assert.rejects(f.selected.session.execute(f.selected.session.prepare(request([lookup]), f.selected.settings),
    {id: 'session-call', port: io, signal: AbortSignal.timeout(10000)}), /waiting for its exact tool results/)
  assert.equal(f.records[0]!.results.length, 0)
  assert.equal(f.records.length, 1)
  const totals = await f.usage.read() as any
  assert.equal(totals.completed, 0); assert.equal(totals.unknown, 1); assert.equal(totals.pending, 0)
})

test('Gemini cancellation, transport loss and unsupported frames never reconnect', async t => {
  for (const mode of ['setup-silence', 'silence', 'loss', 'format', 'flood']) await t.test(mode, async t => {
    const f = await fixture(t, mode)
    const io = port([command('input', {type: 'respond', input: 'Hello'})])
    const signal = AbortSignal.timeout(mode.includes('silence') ? 700 : 6000)
    await assert.rejects(f.selected.session.execute(f.selected.session.prepare(request(), f.selected.settings), {id: 'use', port: io, signal}))
    assert.equal(f.records.length, 1)
    assert.ok(f.records[0]!.inputs.length <= 1)
    assert.equal((await f.usage.read() as any).completed, 0)
  })
})

test('Gemini retained output has explicit modality and pricing boundaries', () => {
  assert.equal(readModelDescriptor(descriptor).interaction, 'session')
  assert.throws(() => readModelDescriptor({...descriptor, output_audio: undefined}))
  assert.throws(() => readModelDescriptor({...descriptor, output_audio: {...descriptor.output_audio, delivery: 'live'}}))
  assert.throws(() => readModelDescriptor({...descriptor, input_modalities: ['audio']}))
  const observed = {prompt_tokens: 100, completion_tokens: 20, prompt_tokens_details: {audio_tokens: 0}}
  assert.equal(modelCost(descriptor, observed).usd, null)
  assert.equal(modelCost(descriptor, {...observed, completion_tokens_details: {audio_tokens: 21}}).usd, null)
  assert.equal(modelCost(descriptor, {...observed, prompt_tokens_details: {audio_tokens: 20}, completion_tokens_details: {audio_tokens: 20}}).usd, '0.00036')
})

test('the thirty-minute profile preserves all predecessor declarations and requires explicit extended bounds', async () => {
  const prior = JSON.parse(await readFile(new URL('./fixtures/gemini-profiles-v4.json', import.meta.url), 'utf8'))
  const current = new GeminiLiveComponent().describe()
  assert.deepEqual({...current, models: current.models.filter(model => model.connection !== 'gemini-live-conversation')}, prior)
  const conversation = geminiLiveDescriptor('gemini-live', 'conversation')
  assert.deepEqual(readModelDescriptor(conversation), conversation)
  assert.equal(conversation.output_audio!.max_buffer_samples, conversation.output_audio!.max_samples, 'A bounded complete response can arrive before playback consumes it')
  for (const session of [{...conversation.session, continuation: undefined}, {...conversation.session, max_duration_ms: 1860001},
    {...conversation.session, max_responses: 257}, {...conversation.session, budget: 'guess'}, {...conversation.session, continuation: 'replay'}])
    assert.throws(() => readModelDescriptor({...conversation, session}))
  assert.throws(() => readModelDescriptor({...conversation, input_audio: {...conversation.input_audio, max_samples: 86400480}}))
})
