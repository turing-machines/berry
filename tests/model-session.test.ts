import {test, before, after, type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {WebSocketServer, type WebSocket} from 'ws'
import {once} from 'node:events'
import {createServer} from 'node:https'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {OpenAIRealtimeResource} from '../components/openai-realtime/resource.ts'
import {realtimeDescriptor} from '../components/openai-realtime/component.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {readModelDescriptor, type ModelSessionDescriptor, type GenerationDescriptor} from '../machine/models/descriptor.ts'
import {ControlledGeneration} from './fixtures/model-resource.ts'
import {Usage} from '../machine/usage.ts'
import {History} from '../machine/history/history.ts'
import {State} from '../machine/history/state.ts'
import {address, type Json} from '../machine/memory/value.ts'
import type {Port, Message, Update} from '../machine/ports/port.ts'
import {compose} from '../composition/compose.ts'
import {compositionLoader} from '../composition/native.ts'
import {Communication} from '../composition/communication.ts'
import {buildComposition} from '../native/build.ts'

const clock = new SystemClock()
const descriptor = realtimeDescriptor('controlled-realtime')
const needs = {operation: 'generation', interaction: 'session', tools: true, structured_output: false} as const
const selection = {select: {operation: 'generation', interaction: 'session'}} as const
type Observation = {configuration: any; inputs: any[]; responses: number}
let directory: string, cert: string, key: string
before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'berry-session-tls-'))
  const configuration = join(directory, 'openssl.cnf')
  await writeFile(configuration, '[req]\nprompt=no\ndistinguished_name=dn\n[dn]\nCN=localhost\n[extensions]\nsubjectAltName=IP:127.0.0.1\n')
  await promisify(execFile)('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes',
    '-keyout', join(directory, 'key.pem'), '-out', join(directory, 'cert.pem'), '-subj', '/CN=localhost',
    '-config', configuration, '-extensions', 'extensions', '-days', '1'], {timeout: 15000, maxBuffer: 65536})
  cert = await readFile(join(directory, 'cert.pem'), 'utf8')
  key = await readFile(join(directory, 'key.pem'), 'utf8')
})
after(async () => {if (directory) await rm(directory, {recursive: true, force: true})})

async function peer(t: TestContext, mode = 'normal') {
  const https = createServer({cert, key}), server = new WebSocketServer({server: https})
  https.listen(0, '127.0.0.1')
  await once(https, 'listening')
  t.after(async () => {for (const socket of server.clients) socket.terminate(); await new Promise<void>(resolve => server.close(() => resolve()));
    await new Promise<void>(resolve => https.close(() => resolve()))})
  const records: Observation[] = [], sockets: WebSocket[] = []
  server.on('connection', socket => {
    sockets.push(socket)
    const record: Observation = {configuration: null, inputs: [], responses: 0}
    records.push(record)
    socket.on('message', bytes => {
      const event = JSON.parse(bytes.toString())
      if (event.type === 'session.update') {
        record.configuration = event.session
        socket.send(JSON.stringify({type: 'session.updated', session: {...event.session, id: 'controlled-session',
          ...(mode === 'automatic' ? {audio: {input: {turn_detection: {type: 'server_vad', create_response: true}}}} : {})}}))
      } else if (event.type === 'conversation.item.create') record.inputs.push(event.item)
      else if (event.type === 'response.create') {
        record.responses++
        const id = `response-${records.indexOf(record)}-${record.responses}`
        socket.send(JSON.stringify({type: 'response.created', response: {id}}))
        if (mode === 'loss') {socket.terminate(); return}
        if (mode === 'silent') return
        if (mode === 'flood') {for (let i = 0; i < 4100; i++) socket.send(JSON.stringify({type: 'rate_limits.updated'})); return}
        const coordinator = record.configuration.instructions.includes('COORDINATOR')
        const output = coordinator && record.responses === 1
          ? [{type: 'function_call', call_id: 'delegated', name: record.configuration.tools[0].name, arguments: '{"topic":"stateful"}'}]
          : [{type: 'message', role: 'assistant', content: [{type: 'output_text', text: coordinator ? 'Delegated answer received' : 'Independent analyst answer'}]}]
        const response = {id, status: 'completed', output, usage: {input_tokens: 100, output_tokens: 10,
          input_token_details: {text_tokens: 100, audio_tokens: 0, cached_tokens: 20}, output_token_details: {text_tokens: 10, audio_tokens: 0}}}
        const done = {type: 'response.done', response}
        socket.send(JSON.stringify(done))
        if (mode === 'duplicate') socket.send(JSON.stringify(done))
      }
    })
  })
  const endpoint = `https://127.0.0.1:${(https.address() as {port: number}).port}/v1`
  return {records, sockets, endpoint}
}

async function fixture(t: TestContext, mode = 'normal', overrides: Partial<ModelSessionDescriptor['session']> = {}, authorize = async () => {}) {
  const server = await peer(t, mode)
  const history = await History.open(new MemoryStore(), () => 'isolated-session')
  t.after(() => history.close())
  const state = new State(history), usage = new Usage(state, history.revision, mode === 'threshold' ? '0.0005' : '1')
  const resource = new OpenAIRealtimeResource({...descriptor, session: {...descriptor.session, ...overrides}}, 'controlled-placeholder', clock,
    {identity: address({endpoint: server.endpoint, credential: 'controlled'}), authorize}, server.endpoint, cert)
  const catalog = new ModelCatalog([resource], [], usage), selected = catalog.resolve(selection, needs)
  return {...server, history, state, usage, resource, catalog, selected}
}

function port(commands: readonly Message[]): Port & {outputs: (Message & Update)[]} {
  const inputs = [...commands], outputs: (Message & Update)[] = []
  return {outputs, async emit(message) {outputs.push(message); return outputs.length},
    async emitBatch(messages) {return Promise.all(messages.map(message => this.emit(message)))},
    async receive() {return inputs.shift() ?? new Promise<Message>(() => {})}}
}
const command = (id: string, content: Json): Message => ({id, content, source: {execution: 'caller', thread: 'root', call: id + '-call'}})
const call = (port: Port, signal = new AbortController().signal) => ({id: 'opened-use', signal, port})

test('native session prompts delegate with separate preparations, retained exact tools and one context per prompt', async t => {
  const server = await peer(t, 'duplicate')
  let usage: Usage
  const resource = new OpenAIRealtimeResource(descriptor, 'controlled-placeholder', clock, {identity: 'controlled-sdk'}, server.endpoint, cert)
  const secondDescriptor = {...descriptor, provider: 'controlled-secondary', connection: 'controlled-secondary-text', id: 'controlled-analyst'}
  const second = new OpenAIRealtimeResource(secondDescriptor, 'controlled-placeholder', clock, {identity: 'controlled-second-model'}, server.endpoint, cert)
  const catalog = new ModelCatalog([resource, second], [descriptor.connection], {bind: (...args) => usage.bind(...args)})
  const grants = [descriptor.connection, secondDescriptor.connection, "machine.call.read", "machine.call.send"]
  const machine = await compose(new MemoryStore(), owner => {
    usage = new Usage(owner.state!, 0, '1')
    return [...catalog.bindings, ...new Communication(owner, clock, grants).bindings]
  }, 4, {clock, load: compositionLoader(catalog, grants)})
  t.after(() => machine.close())
  const root = await machine.prepare(buildComposition([{path: 'coordinator.md', content: `---
name: coordinator
description: Delegate a bounded question to a different prompt.
model:
  select: {operation: generation, interaction: session}
tools: [analyst]
---
COORDINATOR: Ask the analyst, then use its result.
`}, {path: 'analyst.md', content: `---
name: analyst
description: Independently answer a delegated question.
model:
  provider: controlled-secondary
  id: controlled-analyst
  max_output_tokens: 128
input:
  type: object
  properties: {topic: {type: string}}
  required: [topic]
  additionalProperties: false
---
ANALYST: Return your independent answer.
`}], 'coordinator', [], grants), grants)
  const id = await machine.invoke(root, 'coordinator', 'Investigate stateful interaction',
    {calls: 40, steps: 80, concurrency: 4, deadline: Date.now() + 10000})
  const result = await machine.run(id)
  assert.deepEqual(result, {status: 'completed', content: 'Delegated answer received'}, JSON.stringify(result))
  assert.equal(server.records.length, 2)
  assert.deepEqual(server.records.map(record => record.responses), [2, 1])
  assert.deepEqual(server.records[0]!.configuration.tools.map((tool: any) => tool.name).sort(), ['analyst', 'machine_call_read', 'machine_call_send'])
  assert.deepEqual(server.records[1]!.configuration.tools.map((tool: any) => tool.name).sort(), ['machine_call_read', 'machine_call_send'])
  assert.equal(server.records[1]!.configuration.model, 'controlled-analyst')
  assert.equal(server.records[1]!.configuration.max_output_tokens, 128)
  assert.equal(JSON.parse(server.records[0]!.inputs[1].output).content, 'Independent analyst answer')
  assert.equal(server.records[1]!.inputs[0].content[0].text, '{"topic":"stateful"}')
  const totals = await usage!.read() as any
  assert.equal(totals.completed, 3)
  assert.equal(totals.unknown, 0)
  assert.equal(totals.usd, '0.001704')
  const sends = machine.executions.flatMap(execution => execution.calls).filter(call => call.target?.id === "machine.call.send")
  for (const send of sends) {
    const receipt = await machine.state!.get('model-usage', address(send.id))
    if (!receipt.value) continue
    const value = receipt.value as any
    assert.equal(value.response.source.call, send.id)
    assert.equal(value.evidence.metadata.response.usage.input_tokens, 100)
    assert.ok(value.response.session)
  }
  assert.ok(machine.executions.some(execution => execution.target.definition.name === 'analyst'))
})

test('session descriptors reject autonomous, media and unbounded profiles; finite selection cannot select a session', async t => {
  const fixture = await peer(t)
  const resource = new OpenAIRealtimeResource(descriptor, 'controlled-placeholder', clock, {identity: 'controlled'}, fixture.endpoint, cert)
  const catalog = new ModelCatalog([resource])
  for (const altered of [{...descriptor, session: {...descriptor.session, trigger: 'automatic'}},
    {...descriptor, session: {...descriptor.session, max_responses: 1000}}, {...descriptor, input_modalities: ['audio']},
    {...descriptor, port: {...descriptor.port, input: false}}]) assert.throws(() => readModelDescriptor(altered))
  assert.throws(() => catalog.resolve(selection, {tools: false, structured_output: false}), /No configured model/)
  assert.throws(() => catalog.resolve({...selection, automatic: true}, needs), /No configured model/)
  assert.equal(catalog.resolve(selection, needs).resource, resource)
  assert.equal('execute' in resource, false, 'The model resource root does not acquire a finite Tool lifecycle')
  assert.throws(() => new ControlledGeneration(descriptor as unknown as GenerationDescriptor,
    {definition: {name: 'invalid', description: 'Invalid finite resource'}, prepare: () => null,
      execute: async () => ({isError: false, content: null})}), /finite generation descriptor/)
})

test('SDK session preserves context, duplicate completion settles once and explicit close joins the socket', async t => {
  const f = await fixture(t, 'duplicate')
  const io = port([command('first', {type: 'respond', input: 'First turn'}), command('second', {type: 'respond', input: 'Second turn'}), command('close', {type: 'close'})])
  const result = await f.selected.session.execute(f.selected.session.prepare({instructions: 'Keep context', tools: []}, f.selected.settings), call(io))
  assert.equal(result.isError, false)
  assert.equal(f.records.length, 1)
  assert.equal(f.records[0]!.inputs.length, 2)
  assert.equal(io.outputs.length, 3)
  assert.equal((await f.usage.read() as any).completed, 2)
  assert.equal((await f.usage.read() as any).usd, '0.001136')
})

test('missing sender admission and invalid configuration cannot start inference', async t => {
  for (const mode of ['normal', 'automatic']) await t.test(mode, async t => {
    const f = await fixture(t, mode)
    const io = port([{id: 'unadmitted', content: {type: 'respond', input: 'No provenance'}}])
    await assert.rejects(f.selected.session.execute(f.selected.session.prepare({instructions: 'No inference', tools: []}, f.selected.settings), call(io)))
    assert.equal(f.records.reduce((sum, record) => sum + record.responses, 0), 0)
    assert.equal((await f.usage.read() as any).completed, 0)
  })
})

test('timer provenance cannot substitute for a session response sender call or its Usage authority', async t => {
  const f = await fixture(t, 'normal')
  const io = port([{id: 'timer', source: {schedule: 'schedule:' + 'a'.repeat(64), at: 1000}, content: {type: 'respond', input: 'Not an admitted response call'}}])
  await assert.rejects(f.selected.session.execute(f.selected.session.prepare({instructions: 'No inference', tools: []}, f.selected.settings), call(io)), /admitted sender call/)
  assert.equal(f.records.reduce((sum, record) => sum + record.responses, 0), 0)
  assert.equal((await f.usage.read() as any).completed, 0)
})

test('loss, response timeout and event pressure preserve an unknown charge without replay', async t => {
  for (const mode of ['loss', 'silent', 'flood']) await t.test(mode, async t => {
    const f = await fixture(t, mode, {max_duration_ms: 250})
    const io = port([command('uncertain', {type: 'respond', input: 'One admitted request'})])
    await assert.rejects(f.selected.session.execute(f.selected.session.prepare({instructions: 'Bounded use', tools: []}, f.selected.settings), call(io)))
    await new Promise(resolve => setTimeout(resolve, 10))
    const totals = await f.usage.read() as any
    assert.equal(totals.unknown, 1)
    assert.equal(totals.stopped, true)
    assert.equal(f.records.length, 1)
    assert.equal(f.records[0]!.responses, 1)
    assert.equal((await f.state.get('model-usage', address('uncertain-call'))).value !== null, true)
  })
})

test('authorization is checked for each response and bounded use never reopens after cancellation', async t => {
  let authorizations = 0
  const f = await fixture(t, 'normal', {}, async () => {if (++authorizations === 3) throw new Error('Credential grant revoked')})
  const io = port([command('first', {type: 'respond', input: 'Permitted'}), command('revoked', {type: 'respond', input: 'Refused'})])
  const refused = await f.selected.session.execute(f.selected.session.prepare({instructions: 'Check access', tools: []}, f.selected.settings), call(io))
  assert.equal(refused.isError, true)
  assert.equal((refused.content as any).error.type, 'connection_unavailable')
  assert.equal(f.records[0]!.responses, 1)
  assert.equal((await f.usage.read() as any).completed, 1)
  const g = await fixture(t, 'silent')
  const abort = new AbortController(), observed = port([command('cancel', {type: 'respond', input: 'One response'})])
  const execution = g.selected.session.execute(g.selected.session.prepare({instructions: 'Cancellation', tools: []}, g.selected.settings), call(observed, abort.signal))
  const rejected = assert.rejects(execution)
  for (let i = 0; !g.records[0]?.responses && i < 100; i++) await new Promise(resolve => setTimeout(resolve, 5))
  assert.equal(g.records[0]?.responses, 1)
  abort.abort()
  await rejected
  assert.equal((await g.usage.read() as any).unknown, 1)
  assert.equal(g.records.length, 1)
})

test('known spending and response limits stop later inference in the original session', async t => {
  for (const limit of ['threshold', 'responses', 'duplicate-command']) await t.test(limit, async t => {
    const f = await fixture(t, limit, limit === 'responses' ? {max_responses: 1} : {})
    const io = port([command('first', {type: 'respond', input: 'Admitted once'}),
      command(limit === 'duplicate-command' ? 'first' : 'second', {type: 'respond', input: 'Must not infer'})])
    const execution = f.selected.session.execute(f.selected.session.prepare({instructions: 'Bounded responses', tools: []}, f.selected.settings), call(io))
    if (limit === 'threshold') assert.equal((await execution).isError, true)
    else await assert.rejects(execution)
    const totals = await f.usage.read() as any
    assert.equal(totals.completed, 1)
    assert.equal(totals.unknown, 0)
    assert.equal(totals.usd, '0.000568')
    assert.equal(f.records.length, 1)
    assert.equal(f.records[0]!.responses, 1)
  })
})

test('session preparation captures required communication authority and refuses unsupported conversation semantics before opening', async t => {
  const f = await fixture(t)
  const grants = [descriptor.connection, "machine.call.read", "machine.call.send"]
  const machine = await compose(new MemoryStore(), owner => [...f.catalog.bindings, ...new Communication(owner, clock, grants).bindings],
    2, {clock, load: compositionLoader(f.catalog, grants)})
  t.after(() => machine.close())
  const source = `---
name: bounded
description: Session preparation witness.
model:
  provider: controlled-realtime
  id: gpt-realtime-2.1
---
Keep this prompt in one bounded session.
`
  const bytes = buildComposition([{path: 'bounded.md', content: source}], 'bounded')
  await assert.rejects(machine.prepare(bytes, [descriptor.connection]), /not granted: (machine\.call\.read|machine\.call\.send)/)
  const unsupported = source.replace('model:', 'conversation: true\nport:\n  input: true\n  output: true\n  limits: {messages: 10, bytes: 10000, pending: 2}\nmodel:')
  await assert.rejects(machine.prepare(buildComposition([{path: 'bounded.md', content: unsupported}], 'bounded'), grants), /bounded session routine supports/)
  assert.equal(f.records.length, 0)
})
