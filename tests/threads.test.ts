import {ControlledGeneration, ControlledClassification} from './fixtures/model-resource.ts'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {setTimeout as delay} from 'node:timers/promises'
import {Communication, communicationNames} from '../composition/communication.ts'
import {machineTool} from '../composition/machine-description.ts'
import {instanceTools} from '../composition/instance.ts'
import {buildComposition} from '../native/build.ts'
import {loadComposition} from '../composition/native.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import type {GenerationDescriptor, ClassificationDescriptor} from '../machine/models/descriptor.ts'
import type {Generation, GenerationInput, GenerationResult} from '../machine/models/generation.ts'
import type {Classification, ClassificationInput} from '../machine/models/classification.ts'
import type {Json} from '../machine/memory/value.ts'
import type {Binding} from '../machine/control/step.ts'
import type {Message} from '../machine/ports/port.ts'
import {Machine} from '../machine/machine.ts'
import {Control} from '../machine/control/control.ts'
import {Bindings} from '../machine/control/bindings.ts'
import {History} from '../machine/history/history.ts'
import {State} from '../machine/history/state.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {TestClock} from './helpers.ts'
import {Installations} from '../machine/installations.ts'
import {retainFile} from '../machine/files.ts'

const common = {version: '1', provider: 'test', input_modalities: ['text'], output_modalities: ['text'],
  interaction: 'request' as const, context_length: 100000, settings: {type: 'object' as const, additionalProperties: false}, defaults: {},
  pricing: null, source: 'Thread mechanism test', observed_at: '2026-10-17'}
const descriptor: GenerationDescriptor = {...common, connection: 'generation', id: 'generator', operation: 'generation', tools: true,
  structured_output: true, max_output_tokens: 1000, settings: {type: 'object', properties: {max_output_tokens: {type: 'integer'}}, additionalProperties: false}, defaults: {max_output_tokens: 1000}}
const classifier: ClassificationDescriptor = {...common, connection: 'classification', id: 'selector', operation: 'classification'}
const answer = (text: string): GenerationResult => ({status: 'completed', text, calls: [], continuation: null, usage: null, metadata: null})
const text = (content: Json) => typeof content === 'string' ? content : JSON.stringify(content)

test('a conversation answers here, starts threads and continues them, and stays free while they work', async () => {
  const script = new JavaScript(), clock = new TestClock()
  const history = await History.open(new MemoryStore(), () => 'threads-test'), bindings = new Bindings([])
  const state = new State(history), installations = await Installations.open(history, bindings, state)
  const control = await Control.open(history, bindings, clock, 1), machine = new Machine(control, installations, state)
  const communication = new Communication(machine, clock, [...communicationNames, 'designer', 'main'], {version: 'test', entries: () => [
    {name: 'designer', target: 'designer', permissions: [], conversation: true},
    {name: 'main', target: 'main', permissions: grantedMain(), conversation: true},
  ]})
  let mainPermissions: readonly string[] = []
  function grantedMain() { return mainPermissions }
  const generations: {messages: readonly Message[]; notifications: number}[] = []
  const routes: string[] = [], agents: string[] = []
  const generator: Generation = {definition: {name: 'generate', description: 'Controlled conversation'}, prepare: input => input,
    async execute(args) {
      const input = args as GenerationInput, messages = input.messages ?? []
      generations.push({messages, notifications: input.notifications?.length ?? 0})
      const reports = messages.filter(message => String((message.content as {notice?: string} | null)?.notice).startsWith('A thread this conversation started has answered'))
      if (reports.length) return {isError: false, content: answer('Report: ' + reports.map(message => text(message.content)).join(' | '))}
      return {isError: false, content: answer('Answered: ' + messages.map(message => text(message.content)).join(' | '))}
    }}
  const choose: Classification = {definition: {name: 'classify', description: 'Controlled routing'}, prepare: input => input,
    async execute(args) {
      const input = args as ClassificationInput
      const evidence = (input.state as {input: {request: string; threads?: {title: string; request: string}[]; options?: {name: string}[]}}).input
      const labels = Object.keys(Object.values(input.questions)[0]!.criteria!)
      let choice: string
      if (labels.includes('here')) {
        const {request, threads = []} = evidence
        assert.deepEqual((evidence as unknown as {agents: {title: string}[]}).agents.map(item => item.title), ['designer'],
          'The router weighs the other agents\' purposes, not its own agent')
        if (request === 'Explode') throw new Error('Controlled classifier failure')
        const site = threads.findIndex(item => JSON.stringify(item).includes('cats'))
        choice = request.startsWith('Make a website') || request.startsWith('Write a long report') ? 'new'
          : request === 'Change the color there' ? 'ambiguous'
          : request.includes('background') && site >= 0 ? 'thread_' + (site + 1) : 'here'
        routes.push(choice)
      } else {
        const index = evidence.request.startsWith('Make a website') ? evidence.options!.findIndex(item => item.name === 'designer') : -1
        choice = index < 0 ? 'none' : 'option_' + (index + 1)
        agents.push(choice)
      }
      return {isError: false, content: {answers: Object.fromEntries(Object.entries(input.questions).map(([name, question]) =>
        [name, {type: 'choice', choice, confidence: 1, probabilities: Object.fromEntries(Object.keys(question.criteria!).map(label => [label, label === choice ? 1 : 0]))}])),
        usage: null, metadata: null}}
    }}
  const catalog = new ModelCatalog([new ControlledGeneration(descriptor, generator, {identity: 'controlled-model'}), new ControlledClassification(classifier, choose, {identity: 'controlled-model'})])
  const metadata = machineTool(machine, {host: {platform: 'linux', architecture: 'x64', mode: 'local'}, environment: new Map(),
    components: async () => [], observations: () => [], harnesses: async () => undefined, now: () => clock.now()})
  // A designer conversation keeps every message and answers only when the test
  // finishes its work, so that its thread is still owed meanwhile.
  const designer: Binding = {id: 'designer', version: '1', definition: {name: 'designer', description: 'Design and build websites'},
    port: {input: true, output: true, limits: {messages: 64, bytes: 1048576, pending: 8}},
    step: ({state, messages}) => {
      const kept = [...(state as Json[] | null) ?? [], ...messages.map(message => ({content: message.content, source: message.source ?? null}))]
      const done = messages.some(message => message.content === 'finish')
      return {state: kept as Json, consume: [], calls: [], consumeMessages: messages.map(message => message.id), wait: true,
        ...(done ? {updates: [{kind: 'message' as const, content: {type: 'response.completed', response: {id: 'site', content: 'Site ready'}}}]} : {})}
    }}
  const main = `---
name: main
description: Test conversation
conversation: true
route:
  routine: route
  thread: thread
model:
  select:
    operation: generation
tools:
  - thread: {async: true}
  - machine.execution.inspect
port:
  input: true
  output: true
  limits:
    messages: 128
    bytes: 1048576
    pending: 16
---
Answer the person.`
  const grants = [...communicationNames, 'machine.catalog.read', 'machine.instance.read']
  const bytes = buildComposition([{path: 'main.md', content: main},
    ...['route', 'route_choice', 'agent_choice', 'thread'].map(name => ({path: `${name}.md`, content: readFileSync(`bundles/threads/${name}.md`, 'utf8')}))],
  'main', [], grants)
  const root = await machine.admit(bytes)
  const {importBundle} = await import('../machine/memory/bundle.ts')
  const graph = importBundle(bytes)
  const instance = instanceTools(machine)
  const native = loadComposition(ref => graph.memory.get(ref), root, catalog, [...communication.bindings, metadata, ...instance],
    [...grants, 'generation', 'classification', 'route', 'route_choice', 'agent_choice', 'thread'], script, false)
  const supplied = [...catalog.bindings, ...communication.bindings, metadata, ...instance, designer]
  bindings.prepare([...supplied, ...native.bindings.filter(item => !supplied.some(binding => binding.id === item.id))])()
  mainPermissions = native.exports[0]!.permissions
  const limits = {calls: 2048, steps: 8192, concurrency: 1, deadline: 100000}
  const id = await machine.start('main', undefined, mainPermissions, limits)
  // A conversation with an owed thread is not idle, but waits for input.
  const settle = async (done: () => boolean | Promise<boolean>) => {
    const deadline = Date.now() + 30000
    for (;;) {
      await control.pump(); await delay(2)
      const ended = machine.inspect(id).outcome
      if (ended) assert.fail(JSON.stringify(await machine.outcome(ended)))
      if (await done() && machine.inspect(id).waitingInput) return
      if (Date.now() >= deadline) assert.fail(JSON.stringify(machine.inspect(id).calls.map(call => ({name: call.target?.definition.name, outcome: call.outcome}))))
    }
  }
  const answers = async (instance = id) => (await machine.read(instance)).records
    .filter(record => record.direction === 'output' && (record.content as {type?: string}).type === 'response.completed')
    .map(record => (record.content as {response: {content: string}}).response.content)
  const named = (name: string, instance = id) => machine.inspect(machine.queries.latest(instance)).calls.filter(call => call.target?.definition.name === name)
  const designers = () => machine.queries.list({target: 'designer'}).items
  try {
    await communication.observations.open()
    await machine.send(id, {id: 'm1', content: 'What is 2+2?'})
    await settle(async () => (await answers()).length === 1)
    assert.deepEqual(routes, ['here'])
    assert.equal(named('route').length, 1)
    assert.equal(named('thread').length, 0)
    assert.match((await answers()).at(-1)!, /Answered: What is 2\+2\?/)

    // Long work starts a thread with the request, the exchange it came from
    // and every original file, and the conversation is free again at once.
    const data = Buffer.from('A reference photo')
    const file = await retainFile(value => machine.retain(value), (async function* () {yield data})(), {mediaType: 'image/png', filename: 'photo.png'})
    const photo = {file: file.file, mediaType: 'image/png', filename: 'photo.png', bytes: data.length}
    await machine.send(id, {id: 'm2', content: {parts: [{text: 'Make a website about cats'}, photo]}})
    await settle(() => named('thread').length === 1)
    assert.equal(agents.length, 1)
    const thread = named('thread')[0]!
    assert.equal(thread.outcome, null, 'The thread is owed while its work runs')
    assert.ok((await machine.read(id)).records.some(record => (record.content as {type?: string; state?: string}).type === 'conversation.activity'
      && (record.content as {state?: string}).state === 'waiting'), 'The conversation says it waits for the person while only its thread works')
    assert.equal(designers().length, 1)
    const site = designers()[0]!.id
    const kept = async () => machine.inspect(site).state === null ? [] : await machine.value(machine.inspect(site).state!) as {content: Json; source: {instance: string} | null}[]
    await settle(async () => (await kept()).length === 1)
    const first = (await kept())[0]! as {content: {parts: Json[]}; source: {instance: string}}
    assert.equal(first.source.instance, id, 'The thread receives the request from the conversation that started it')
    assert.match(text(first.content.parts[0]!), /Make a website about cats[\s\S]*Earlier in the conversation[\s\S]*What is 2\+2\?/)
    assert.deepEqual(first.content.parts[1], photo)
    const owed = generations.length
    assert.ok(!generations.some(item => item.messages.some(message => text(message.content).includes('cats'))), 'The conversation did not do the thread\'s work')

    await machine.send(id, {id: 'm3', content: 'What is 3+3?'})
    await settle(() => generations.length > owed)
    assert.match((await answers()).at(-1)!, /What is 3\+3\?/, 'The conversation answers while its thread works')
    assert.match((await answers()).at(-1)!, /went to the thread designer/, 'Its context says where the earlier message went')

    // A follow-up reaches the open thread it continues, as it was written.
    await machine.send(id, {id: 'm4', content: 'Make the background black'})
    await settle(async () => named('thread').length === 2 && (await kept()).length === 2)
    assert.equal(designers().length, 1, 'No second thread for a follow-up')
    assert.match(text((await kept()).at(-1)!.content), /^Make the background black\n\nEarlier in the conversation[\s\S]*What is 3\+3\?/,
      'A follow-up carries the exchange just before it')

    // Both deliveries return the thread's answer when its turn ends.
    const before = generations.length
    await machine.send(site, {id: 'finish', content: 'finish'})
    await settle(() => named('thread').every(call => call.outcome?.status === 'completed') && generations.length > before)
    assert.ok(generations.slice(before).every(item => item.notifications === 0), 'A thread answer is a message, not a result of the model\'s calls')
    assert.match((await answers()).at(-1)!, /Report: .*Site ready/)
    const reported = (await machine.read(id)).records.map(record => record.content as {type?: string; state?: string})
      .filter(content => content.type === 'conversation.activity')
    assert.equal(reported.at(-1)?.state, 'responding', 'Once its thread answers, the conversation no longer says it waits for the person')

    // Ambiguity is asked here; a failed router answers here too.
    await machine.send(id, {id: 'm5', content: 'Change the color there'})
    await settle(() => routes.length === 5)
    await settle(() => (generations.at(-1)?.messages ?? []).some(message => text(message.content).includes('continue several threads')))
    await machine.send(id, {id: 'm6', content: 'Explode'})
    await settle(() => (generations.at(-1)?.messages ?? []).some(message => text(message.content).includes('Routing this message failed')))
    assert.match((await answers()).at(-1)!, /Explode/)

    // Messages from other work are answered here without routing.
    const routed = named('route').length
    await machine.send(id, {id: 'm7', content: 'From a schedule', source: {execution: 'scheduler', instance: 'scheduler', call: 'occurrence'}})
    await settle(() => (generations.at(-1)?.messages ?? []).some(message => message.content === 'From a schedule'))
    assert.equal(named('route').length, routed)

    // Work no other agent fits is a thread of this conversation's own agent,
    // which answers its messages without routing them further.
    const classified = routes.length
    await machine.send(id, {id: 'm8', content: 'Write a long report about tides'})
    await settle(() => named('thread').length === 3 && named('thread')[2]!.outcome?.status === 'completed')
    const own = machine.queries.list({target: 'main'}).items.find(item => item.id !== id)!
    assert.ok(own, 'The same agent opened its thread')
    assert.equal(routes.length, classified + 1, 'The thread did not classify its delegated message')
    assert.match((await answers(own.id)).at(-1)!, /Answered: Write a long report about tides/)
    assert.equal(named('route', own.id).length, 0, 'A delegated message comes from other work and is answered there')
    // The person writing in the thread itself reaches it directly.
    await machine.send(own.id, {id: 'direct', content: 'Add a section about storms'})
    for (let i = 0; i < 2000 && !(await answers(own.id)).some(item => item.includes('storms')); i++) {await control.pump(); await delay(2)}
    assert.ok((await answers(own.id)).some(item => item.includes('storms')))
    assert.equal(named('route', own.id).length, 1)
    assert.deepEqual(await machine.outcome(named('route', own.id)[0]!.outcome!), {status: 'completed', content: {route: 'here'}})
    assert.equal(routes.length, classified + 1, 'A thread routes nothing further')
  } finally { await communication.observations.close(); await machine.close(); await script.close() }
})
