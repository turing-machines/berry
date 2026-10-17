import {randomUUID} from 'node:crypto'
import {readFile, mkdir, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {CloudGeminiLiveResource, cloudModelSessionDescriptor} from '../../components/gemini-live/cloud.ts'
import {geminiLiveDescriptor} from '../../components/gemini-live/component.ts'
import {readModelProfile} from '@berry/cloud-client/gateway'
import {cloudSubmission} from '../../adapters/models/cloud-operation.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {MemoryStore} from '../../adapters/stores/memory.ts'
import {History} from '../../machine/history/history.ts'
import {State} from '../../machine/history/state.ts'
import {Usage} from '../../machine/usage.ts'
import {ModelCatalog} from '../../machine/models/catalog.ts'
import {AudioAttachment} from '../../machine/audio-attachment.ts'
import {Memory} from '../../machine/memory/memory.ts'
import {importBundle, exportBundle} from '../../machine/memory/bundle.ts'
import {address, encode, type Json} from '../../machine/memory/value.ts'
import type {Port, Message, Update} from '../../machine/ports/port.ts'

// An isolated, one-use child fixture. Credentials enter over stdin and are never
// written to stdout, arguments, retained Content or a user machine profile.
const chunks: Buffer[] = []
let bytes = 0
for await (const chunk of process.stdin) {bytes += chunk.length; if (bytes > 65536) throw new Error('Fixture input bound exceeded'); chunks.push(chunk)}
const input = JSON.parse(Buffer.concat(chunks).toString())
const profile = readModelProfile(input.profile)
if (profile.profile !== 'berry-cloud-gemini-live-v1' || typeof input.credential !== 'string') throw new Error('Expected one scoped Live profile')
const milliseconds = input.milliseconds ?? Math.min(1200, profile.maxDurationSeconds * 1000)
if (!Number.isSafeInteger(milliseconds) || milliseconds < 10 || milliseconds > Math.min(15000, profile.maxDurationSeconds * 1000) || milliseconds % 10)
  throw new Error('Fixture listen duration exceeds its independent 15-second bound')
const speech = input.pcmPath === undefined ? undefined : await readFile(input.pcmPath)
if (speech && (!speech.length || speech.length > 480000 || speech.length % 2)) throw new Error('Fixture PCM must be mono PCM16/48k and at most five seconds')
const clock = new SystemClock(), memory = new Memory(), history = await History.open(new MemoryStore(), () => 'isolated-cloud-session'), state = new State(history)
const values: Json[] = []
const usage = new Usage(state, 0, '0'), callId = randomUUID(), observed: (Message & Update)[] = []
const descriptor = cloudModelSessionDescriptor(geminiLiveDescriptor('gemini-live', 'conversation'), profile, input.origin + '/api/services/models/v1/models', new Date().toISOString())
const model = new CloudGeminiLiveResource(descriptor, profile, {origin: input.origin, enrollmentId: input.enrollmentId,
  credential: async () => input.credential}, clock, {async admit(bytes) {
    const bundle = importBundle(bytes), admitted = [...bundle.memory.closure(bundle.root)].map(ref => bundle.memory.get(ref)); memory.prepare(admitted).publish(); values.push(...admitted)
    await history.admit(bytes); return bundle.root
  }, async retain(value) {values.push(value); const root = memory.put(value); await history.retain(value); return root},
  async export(root) {return exportBundle(memory, root)}, async value(root) {return memory.get(root)}},
  {identity: address({origin: input.origin, enrollment: input.enrollmentId, profile: profile.revision})})
let sequence = 0, generation = 0, released = 0
const catalog = new ModelCatalog([model], [], usage, async (scope, signal) => new AudioAttachment(scope, {
  done: new Promise(() => {}), get generation() {return generation}, async writable() {}, async drain() {},
  async receive(stopped) {
    await clock.wait(10, stopped)
    const current = sequence++
    const samples = new Int16Array(480)
    for (let index = 0; index < samples.length; index++) {
      const offset = (current * 480 + index) * 2
      samples[index] = speech ? (offset + 1 < speech.length ? speech.readInt16LE(offset) : 0) : current
    }
    return {track: 'audio', sequence: current, epoch: 0, position: current * 480, receivedAt: current * 10,
      format: {encoding: 'pcm_s16le', sampleRate: 48000, channels: 1}, samples}
  }, write() {return {status: 'accepted', generation}}, async cut() {return {generation: ++generation}},
}, clock, signal, () => {released++}))
const selected = catalog.resolve({provider: 'cloud', id: profile.model}, {operation: 'generation', interaction: 'session', tools: true, structured_output: false})
const command: Message = {id: 'listen', content: {type: 'listen', audio: {call: 'controlled-transport', milliseconds}},
  source: {execution: 'isolated-parent', thread: 'isolated-root', call: 'listen-' + callId}}
let delivered = false
const port: Port = {async emit(message) {observed.push(message); return observed.length},
  async emitBatch(messages) {return Promise.all(messages.map(message => this.emit(message)))},
  async receive() {if (!delivered) {delivered = true; return command} return new Promise<Message>(() => {})}}
const prepared = selected.session.prepare({instructions: 'Give one short answer to the controlled audio.', tools: []}, selected.settings)
const result = await selected.session.execute(prepared, {id: callId, port, signal: AbortSignal.timeout(20000)})
const retained = encode(values)
if (retained.includes(input.credential)) throw new Error('Credential appeared in retained media')
if (input.evidenceDirectory !== undefined) {
  await mkdir(input.evidenceDirectory, {recursive: true, mode: 0o700})
  await writeFile(join(input.evidenceDirectory, 'history.bundle'), await history.export(), {flag: 'wx', mode: 0o600})
  if (speech) await writeFile(join(input.evidenceDirectory, 'source.pcm'), speech, {flag: 'wx', mode: 0o600})
}
process.stdout.write(JSON.stringify({result, callId, operationId: cloudSubmission(callId, {serviceRevision: profile.revision, input: encode(prepared)}).id,
  events: observed.map(value => value.content), released, frames: sequence, usage: await usage.read(), retainedBytes: retained.length}) + '\n')
await history.close()
