import {ControlledGeneration, ControlledClassification} from './fixtures/model-resource.ts'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {setTimeout as delay} from 'node:timers/promises'
import {Communication, communicationNames} from '../composition/communication.ts'
import {machineTool} from '../composition/machine-description.ts'
import {sessionTools} from '../composition/session.ts'
import {buildComposition} from '../native/build.ts'
import {compositionLoader} from '../composition/native.ts'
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
import {Installations, type CompositionLoader} from '../machine/installations.ts'
import {retainFile} from '../machine/files.ts'
import {agentId, Agents} from '../machine/agents.ts'
import {packageBundle} from '../machine/package.ts'
import {Memory} from '../machine/memory/memory.ts'
import {exportBundle} from '../machine/memory/bundle.ts'
import {isObject} from '../utils/object.ts'

const common = {version: '1', provider: 'test', input_modalities: ['text'], output_modalities: ['text'],
  interaction: 'request' as const, context_length: 100000, settings: {type: 'object' as const, additionalProperties: false}, defaults: {},
  pricing: null, source: 'Thread mechanism test', observed_at: '2026-10-17'}
const descriptor: GenerationDescriptor = {...common, connection: 'generation', id: 'generator', operation: 'generation', tools: true,
  structured_output: true, max_output_tokens: 1000, settings: {type: 'object', properties: {max_output_tokens: {type: 'integer'}}, additionalProperties: false}, defaults: {max_output_tokens: 1000}}
const classifier: ClassificationDescriptor = {...common, connection: 'classification', id: 'selector', operation: 'classification'}
const answer = (text: string): GenerationResult => ({status: 'completed', text, calls: [], continuation: null, usage: null, metadata: null})
const text = (content: Json) => typeof content === 'string' ? content : JSON.stringify(content)

test('a conversation answers here, routes to other agents\' sessions and its own threads, continues them, and stays free while they work', async () => {
  const script = new JavaScript(), clock = new TestClock()
  const history = await History.open(new MemoryStore(), () => 'threads-test'), bindings = new Bindings([])
  const state = new State(history), installations = await Installations.open(history, bindings, state)
  const control = await Control.open(history, bindings, clock, 1), machine = new Machine(control, installations, state)
  const communication = new Communication(machine, clock, [...communicationNames])
  const generations: {messages: readonly Message[]; notifications: number}[] = []
  const routes: string[] = [], agents: string[] = []
  const generator: Generation = {definition: {name: 'generate', description: 'Controlled conversation'}, prepare: input => input,
    async execute(args) {
      const input = args as GenerationInput, messages = input.messages ?? []
      generations.push({messages, notifications: input.notifications?.length ?? 0})
      const reports = messages.filter(message => (message.content as {type?: string} | null)?.type === 'thread.output')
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
        assert.deepEqual((evidence as unknown as {agents: {title: string}[]}).agents.map(item => item.title), ['Designer'],
          'The router weighs the other agents\' purposes, not its own agent')
        if (request === 'Explode') throw new Error('Controlled classifier failure')
        const site = threads.findIndex(item => JSON.stringify(item).includes('cats'))
        const report = threads.findIndex(item => JSON.stringify(item).includes('tides'))
        choice = request.startsWith('Make a website') || request.startsWith('Write a long report') ? 'new'
          : request === 'Change the color there' ? 'ambiguous'
          : request.includes('background') && site >= 0 ? 'thread_' + (site + 1)
          : request.startsWith('Also cover') && report >= 0 ? 'thread_' + (report + 1) : 'here'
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
  // finishes its work, so that its session is still owed meanwhile.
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
model:
  select:
    operation: generation
port:
  input: true
  output: true
  limits:
    messages: 128
    bytes: 1048576
    pending: 16
---
Answer the person.`
  const router = ['machine.session.read', 'machine.session.state.read', 'machine.session.state.write', 'machine.thread.read', 'machine.catalog.read',
    'machine.thread.spawn', 'machine.thread.send', 'machine.session.open', 'machine.thread.subscribe']
  const grants = [...router, 'generation', 'classification']
  // The designer is another installed agent whose program is a plain binding.
  const native = compositionLoader(catalog, grants, script)
  const designed = (value: Json) => isObject(value) && value.designer === true
  const load: CompositionLoader = Object.assign((...args: Parameters<CompositionLoader>) => designed(args[0](args[1]))
    ? {bindings: [designer], exports: [{name: 'designer', target: designer.id, permissions: args[2], conversation: true as const}]} : native(...args), {
    describe: (read: (ref: string) => Json, root: string) => designed(read(root)) ? {} : native.describe(read, root),
    inspect: (...args: Parameters<NonNullable<CompositionLoader['inspect']>>) => designed(args[0](args[1])) ? undefined : native.inspect(...args)})
  bindings.prepare([...catalog.bindings, ...communication.bindings, metadata, ...sessionTools(machine)])()
  await installations.bind(load)
  const memory = new Memory()
  const conversation = await machine.prepare(packageBundle(buildComposition([{path: 'main.md', content: main},
    ...['route', 'route_choice', 'agent_choice'].map(name => ({path: `${name}.md`, content: readFileSync(`bundles/threads/${name}.md`, 'utf8')}))],
  'main', [], router), {name: 'test/main', version: '1'}, {main: {entry: 'main', title: 'Main', description: 'Test conversation'}}), grants)
  const site = await machine.prepare(packageBundle(exportBundle(memory, memory.put({designer: true})), {name: 'test/designer', version: '1'},
    {designer: {entry: 'designer', title: 'Designer', description: 'Design and build websites'}}), [])
  await machine.selectInstallation('main', 0, conversation)
  await machine.selectInstallation('designer', 0, site)
  const opened = new Agents(machine, {limits: {calls: 2048, steps: 8192, concurrency: 1, timeout: 100000}}, clock)
  const id = await opened.open(agentId('main', 'main'))
  // A conversation whose work goes on elsewhere is free: it waits for input.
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
  const outputs = async (thread = id) => (await machine.read(machine.queries.latest(thread))).records
    .filter(record => record.direction === 'output').map(record => record.content as {type?: string; response?: {content: string}})
  const answers = async (thread = id) => (await outputs(thread)).filter(item => item.type === 'response.completed').map(item => item.response!.content)
  const named = (name: string, thread = id) => machine.inspect(machine.queries.latest(thread)).calls.filter(call => call.target?.definition.name === name)
  const decision = async (index: number, thread = id) => (await machine.outcome(named('route', thread)[index]!.outcome!)).content as Json
  const designers = () => machine.queries.list({target: 'designer'}).items
  try {
    await communication.observations.open()
    await machine.send(id, {id: 'm1', content: 'What is 2+2?'})
    await settle(async () => (await answers()).length === 1)
    assert.deepEqual(routes, ['here'])
    assert.equal(named('route').length, 1)
    assert.deepEqual(machine.queries.threads(id), [id])
    assert.match((await answers()).at(-1)!, /Answered: What is 2\+2\?/)

    // Another agent's work opens that agent's own session with the person's
    // message as they wrote it, every original file included, forwarded by this
    // conversation, then the exchange it came from, quoted from this
    // conversation; the conversation is free at once.
    const data = Buffer.from('A reference photo')
    const file = await retainFile(value => machine.retain(value), (async function* () {yield data})(), {mediaType: 'image/png', filename: 'photo.png'})
    const photo = {file: file.file, mediaType: 'image/png', filename: 'photo.png', bytes: data.length}
    await machine.send(id, {id: 'm2', content: {parts: [{text: 'Make a website about cats'}, photo]}})
    await settle(() => designers().length === 1 && named('route').length === 2 && !!named('route')[1]!.outcome)
    assert.equal(agents.length, 1)
    assert.match(agents[0]!, /^option_[12]$/, 'The designer was chosen among both available agents')
    const site = designers()[0]!.id
    assert.equal(machine.queries.session(site), site, 'Another agent\'s work is its own session')
    assert.deepEqual(machine.queries.threads(id), [id], 'It is no thread of this conversation')
    const opened = {route: 'thread', thread: site, title: 'Designer', request: 'Make a website about cats [photo.png]'}
    assert.deepEqual(await decision(1), opened)
    assert.deepEqual((await outputs()).at(-1), {type: 'message.routed', thread: site, title: 'Designer', request: opened.request},
      'The conversation says where the work went')
    type Kept = {content: {parts: {text?: string; metadata?: Json}[]}; source: {thread: string; forwarded: string}}
    const kept = async () => machine.inspect(site).state === null ? [] : await machine.value(machine.inspect(site).state!) as Kept[]
    await settle(async () => (await kept()).length === 1)
    const [first] = await kept() as [Kept]
    assert.equal(first.source.thread, id, 'The session receives the request from the conversation that opened it')
    assert.equal(first.source.forwarded, 'm2', 'The host names the person\'s message it forwarded')
    assert.deepEqual(first.content.parts.slice(0, 2), [{text: 'Make a website about cats'}, photo], 'The person\'s message arrives as they wrote it')
    const quoted = first.content.parts[2]!
    assert.match(quoted.text!, /^Earlier in the conversation[\s\S]*What is 2\+2\?/)
    assert.match(JSON.stringify(quoted.metadata), /berry:\/\/open\/thread\?/, 'The exchange is quoted from the conversation\'s thread')
    const owed = generations.length
    assert.ok(!generations.some(item => item.messages.some(message => text(message.content).includes('cats'))), 'The conversation did not do the session\'s work')

    await machine.send(id, {id: 'm3', content: 'What is 3+3?'})
    await settle(() => generations.length > owed)
    assert.match((await answers()).at(-1)!, /What is 3\+3\?/, 'The conversation answers while the other session works')
    assert.match((await answers()).at(-1)!, /went to Designer \(thread /, 'Its context says where the earlier message went')

    // A follow-up reaches the open work it continues, as it was written.
    await machine.send(id, {id: 'm4', content: 'Make the background black'})
    await settle(async () => (await kept()).length === 2)
    assert.equal(designers().length, 1, 'No second session for a follow-up')
    assert.deepEqual(await decision(3), {...opened, request: 'Make the background black'})
    const [followed, exchange] = (await kept())[1]!.content.parts
    assert.deepEqual(followed, {text: 'Make the background black'})
    assert.match(exchange!.text!, /^Earlier in the conversation[\s\S]*What is 3\+3\?/, 'A follow-up carries the exchange just before it')

    // The session's answer returns as a thread.output message once its turn ends.
    const before = generations.length
    await machine.send(site, {id: 'finish', content: 'finish'})
    await settle(async () => (await answers()).some(item => item.startsWith('Report: ')))
    assert.ok(generations.slice(before).every(item => item.notifications === 0), 'An answer is a message, not a result of the model\'s calls')
    assert.match((await answers()).at(-1)!, /Report: .*thread\.output.*Site ready/)
    const reported = (await machine.read(id)).records.map(record => record.content as {type?: string; state?: string})
      .filter(content => content.type === 'conversation.activity')
    assert.ok(!reported.some(content => content.state === 'waiting'), 'While its thread works, the conversation is free and never says it waits for the person')

    // Ambiguity is asked here; a failed router answers here too.
    await machine.send(id, {id: 'm5', content: 'Change the color there'})
    await settle(() => (generations.at(-1)?.messages ?? []).some(message => text(message.content).includes('continue several threads')))
    await machine.send(id, {id: 'm6', content: 'Explode'})
    await settle(() => (generations.at(-1)?.messages ?? []).some(message => text(message.content).includes('Routing this message failed')))
    assert.match((await answers()).at(-1)!, /Explode/)

    // Messages from other work are answered here without routing.
    const routed = named('route').length
    await machine.send(id, {id: 'm7', content: 'From a schedule', source: {execution: 'scheduler', thread: 'scheduler', call: 'occurrence'}})
    await settle(() => (generations.at(-1)?.messages ?? []).some(message => message.content === 'From a schedule'))
    assert.equal(named('route').length, routed)

    // Work no other agent fits is a thread of this conversation's own agent,
    // which answers its messages without routing them further.
    await machine.send(id, {id: 'm8', content: 'Write a long report about tides'})
    await settle(async () => machine.queries.threads(id).length === 2 && (await answers()).filter(item => item.includes('tides')).length > 0)
    assert.deepEqual(agents.slice(1), ['none'])
    const own = machine.queries.threads(id)[1]!
    assert.equal(machine.inspect(own).parentThreadId, id, 'The conversation spawned its thread')
    assert.equal(machine.inspect(own).target.id, machine.inspect(id).target.id, 'The same agent runs its thread')
    const spawned = {route: 'thread', thread: own, title: 'Main', request: 'Write a long report about tides'}
    assert.deepEqual(await decision(6), spawned)
    assert.deepEqual((await outputs()).findLast(item => item.type === 'message.routed'), {type: 'message.routed', thread: own, title: 'Main', request: spawned.request})
    assert.match((await answers(own)).at(-1)!, /Answered: .*Write a long report about tides/)
    assert.equal(named('route', own).length, 0, 'A routed request, delivered with the exchange it came from, is answered there')
    assert.match((await answers()).at(-1)!, /Report: [\s\S]*Write a long report about tides/, 'The thread\'s answer returns to the conversation')

    // A follow-up reaches this conversation's own open thread too.
    const delivered = async () => (await machine.read(machine.queries.latest(own))).records.filter(record => record.direction === 'input')
    await machine.send(id, {id: 'm9', content: 'Also cover the moon'})
    await settle(async () => (await delivered()).length === 2)
    assert.deepEqual(machine.queries.threads(id), [id, own], 'No second thread for a follow-up')
    assert.deepEqual(await decision(7), {...spawned, request: 'Also cover the moon'})

    // The person writing in the thread itself reaches it directly.
    const classified = routes.length
    await machine.send(own, {id: 'direct', content: 'Add a section about storms'})
    for (let i = 0; i < 2000 && !(await answers(own)).some(item => item.includes('storms')); i++) {await control.pump(); await delay(2)}
    assert.ok((await answers(own)).some(item => item.includes('storms')))
    assert.equal(named('route', own).length, 1)
    assert.deepEqual(await machine.outcome(named('route', own)[0]!.outcome!), {status: 'completed', content: {route: 'here'}})
    assert.equal(routes.length, classified, 'A thread routes nothing further')
  } finally { await communication.observations.close(); await machine.close(); await script.close() }
})
