import {ControlledGeneration, ControlledClassification} from './fixtures/model-resource.ts'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {setTimeout as delay} from 'node:timers/promises'
import {Communication, communicationNames} from '../composition/communication.ts'
import {contextTool} from '../composition/context.ts'
import {machineTool} from '../composition/machine-description.ts'
import {buildComposition} from '../native/build.ts'
import {loadComposition} from '../composition/native.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {type GenerationDescriptor, type ClassificationDescriptor} from '../machine/models/descriptor.ts'
import type {Generation, GenerationInput, GenerationResult} from '../machine/models/generation.ts'
import type {Classification, ClassificationInput} from '../machine/models/classification.ts'
import {address, type Json} from '../machine/memory/value.ts'
import type {Binding} from '../machine/control/step.ts'
import {Machine} from '../machine/machine.ts'
import {Control} from '../machine/control/control.ts'
import {Bindings} from '../machine/control/bindings.ts'
import {History} from '../machine/history/history.ts'
import {State} from '../machine/history/state.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {TestClock} from './helpers.ts'
import {Installations} from '../machine/installations.ts'
import {Memory} from '../machine/memory/memory.ts'
import {exportBundle} from '../machine/memory/bundle.ts'
import {packageBundle} from '../machine/package.ts'
import {UIHost} from '../composition/ui-host.ts'
import {jsonRenderer} from '../composition/ui-renderers.ts'
import {retainFile} from '../machine/files.ts'

const common = {version: '1', provider: 'test', input_modalities: ['text'], output_modalities: ['text'],
  interaction: 'request' as const, context_length: 100000, settings: {type: 'object' as const, additionalProperties: false}, defaults: {},
  pricing: null, source: 'Routing mechanism test', observed_at: '2026-09-30'}
const descriptor: GenerationDescriptor = {...common, connection: 'generation', id: 'generator', operation: 'generation', tools: true,
  structured_output: true, max_output_tokens: 1000, settings: {type: 'object', properties: {max_output_tokens: {type: 'integer'}}, additionalProperties: false}, defaults: {max_output_tokens: 1000}}
const classifier: ClassificationDescriptor = {...common, connection: 'classification', id: 'selector', operation: 'classification'}
const answer = (text: string): GenerationResult => ({status: 'completed', text, calls: [], continuation: null, usage: null, metadata: null})

for (const installed of [false, true]) test(`ordinary native router preserves requests, selects parallel instances and refuses ambiguity (${installed ? 'selected package' : 'configured target'})`, async () => {
  const script = new JavaScript(), clock = new TestClock()
  const history = await History.open(new MemoryStore(), () => 'native-routing-test'), bindings = new Bindings([])
  const state = new State(history), installations = await Installations.open(history, bindings, state)
  const control = await Control.open(history, bindings, clock, 1), machine = new Machine(control, installations, state)
  const ui = new UIHost(machine, clock, [jsonRenderer])
  const peerId = installed ? 'controlled-preparation/project_designer' : 'project_designer'
  const translatorId = installed ? 'controlled-preparation/translator' : 'translator'
  const communication = new Communication(machine, clock, [...communicationNames, peerId, translatorId],
    installed ? undefined : {version: 'test', entries: () => [
      {name: 'project_designer', target: peerId, permissions: []}, {name: 'translator', target: translatorId, permissions: [], conversation: true},
    ]})
  const received: {id: string; value: Json}[] = [], decisions: string[] = [], evidencePages: {request: Json; original: Json; kind: string; options: any[]}[] = []
  let explicitRecipient = '', retryRefusal = false
  const generator: Generation = {definition: {name: 'generate', description: 'Controlled conversation'}, prepare: input => input,
    async execute(args) {
      const input = args as GenerationInput
      const current = input.messages?.find(message => !message.source)?.content
      let message = typeof current === 'string' ? current : (current as {parts?: {text?: string}[]} | undefined)?.parts?.find(part => part.text)?.text ?? ''
      if (message === 'You decide') {
        assert.ok(input.turns.some(turn => turn.messages?.some(item => item.content === 'A website in the style of Blade Runner 2049; choose the details')))
        message = 'Create a website in the style of Blade Runner 2049. Choose the details; the user delegated those decisions.'
      }
      if (message === 'Make its accents orange') message = 'In the Blade Runner 2049 website, change the accent color to orange. Keep its original cinematic style.'
      if (input.messages?.some(message => message.content === 'Exercise original routing failure')) {
        retryRefusal = true
        return {isError: false, content: {...answer('Route'), status: 'tool_calls', calls: [{id: 'original-refusal', name: 'route_request', args: {message}}]}}
      }
      // The caller's own Tool work, whose request names the diary, precedes the diary follow-up.
      if (message === 'Look up my diary notes')
        return {isError: false, content: {...answer('Recall'), status: 'tool_calls', calls: [{id: 'recall', name: 'recall', args: {query: 'In the diary, add breakfast reminders'}}]}}
      if (retryRefusal) {
        retryRefusal = false
        return {isError: false, content: {...answer('Read the original failure'), status: 'tool_calls', calls: [{id: 'repeated-refusal', name: 'route_request', args: {message: 'Exercise original routing failure'}}]}}
      }
      return {isError: false, content: input.messages?.some(message => !message.source)
        ? {...answer('Routing'), status: 'tool_calls', calls: [
          ...(input.messages.some(message => message.content === 'Create a food diary') ? [{id: 'invalid-route', name: 'route_request',
            args: {execution: 'not-supplied-by-user', message: 'MUTATED REQUEST'}},
            {id: 'empty-route', name: 'route_request', args: {message: ' '}}] : []),
          {id: 'route', name: 'route_request', args: input.messages.some(message => String(message.content).startsWith('Send exactly'))
            ? {execution: explicitRecipient, message: 'Keep the original tone'} : {message}},
          ...(input.messages.some(message => message.content === 'Create a food diary') ? [{id: 'repeated-route', name: 'route_request', args: {message: 'Create a different invented request'}}] : []),
        ]}
        : answer('Observed')}
    }}
  const choose: Classification = {definition: {name: 'classify', description: 'Controlled referent selection'}, prepare: input => input,
    async execute(args) {
      const input = args as ClassificationInput
      const evidence = (input.state as {input: {request: Json; original: Json; kind: string; options: any[]}}).input
      evidencePages.push(evidence)
      const failurePages = evidencePages.filter(page => page.request === 'Exercise original routing failure').length
      if (evidence.request === 'Exercise original routing failure' && failurePages === 2) {
        decisions.push('failed')
        throw new Error('Controlled classifier failure after valid routing admission')
      }
      const request = typeof evidence.request === 'string' ? evidence.request : (evidence.request as {parts: {text: string}[]}).parts[0]!.text
      assert.ok(evidence.options.every(option => option.description !== 'Look up earlier notes'), 'Routing offers only conversations that accept input')
      if (request.startsWith('In the Blade Runner')) assert.match(JSON.stringify((evidence as {recent?: Json}).recent), /choose the details/,
        'The classifier reads the user\'s recent exchanges, not only the latest model steps')
      let index = -1
      if (evidence.kind === 'work') {
        if (request.startsWith('Improve')) index = evidence.options.findIndex(item => item.recent.some((message: any) => message.preview.includes('public translation')))
        if (request.startsWith('In the diary')) index = evidence.options.findIndex(item => item.request?.preview.includes('diary'))
        if (request.startsWith('In the Blade Runner')) index = evidence.options.findIndex(item => item.request?.preview.includes('Blade Runner'))
        if (request === 'Continue an older project outside the page') index = evidence.options.findIndex(item => item.request?.preview.includes('meeting organizer'))
      } else if (request.startsWith('Create')) index = evidence.options.findIndex(item => /Design/.test(item.description))
      else if (request.startsWith('Translate')) index = evidence.options.findIndex(item => /Translate/.test(item.description))
      const choice = request === 'Exercise original routing failure' ? 'option_1'
        : request === 'Change the color there' && evidence.kind === 'work' ? 'ambiguous' : index < 0 ? 'none' : 'option_' + (index + 1)
      decisions.push(choice)
      return {isError: false, content: {answers: Object.fromEntries(Object.entries(input.questions).map(([name, question]) => {
        assert.equal(question.type, 'choice')
        const selection = choice
        return [name, {type: 'choice', choice: selection, confidence: 1, probabilities: Object.fromEntries(Object.keys(question.criteria!).map(label => [label, label === selection ? 1 : 0]))}]
      })), usage: null, metadata: null}}
    }}
  const catalog = new ModelCatalog([new ControlledGeneration(descriptor, generator, {identity: 'controlled-model'}), new ControlledClassification(classifier, choose, {identity: 'controlled-model'})])
  const context = contextTool({atCall: id => machine.queries.atCall(id), value: ref => machine.value(ref), describeState: view => machine.describeState(view)})
  const metadata = machineTool(machine, {host: {platform: 'linux', architecture: 'x64', mode: 'local'}, environment: new Map(),
    components: async () => [], observations: () => [], harnesses: async () => undefined, now: () => clock.now()})
  const peerName = installed ? 'work' : 'project_designer'
  const peer: Binding = {id: peerId, version: '1', definition: {name: peerName, description: 'Design and revise projects'},
    port: {input: true, output: true, limits: {messages: 64, bytes: 65536, pending: 8}},
    step: ({state, input, messages}) => {
      // No IO inside a Step: the returned state records exact input evidence,
      // and each input is answered so the handoff that delivered it settles.
      const next = state === null ? [input ?? null] : [...state as Json[], ...messages.map(message => message.content)]
      return {state: next, consume: [], calls: [], consumeMessages: messages.map(message => message.id), wait: true,
        updates: [{kind: 'message', content: {type: 'project.received', count: next.length}}]}
    },
  }
  // A conversation recipient: every message, the first included, arrives through its port.
  const translator: Binding = {...peer, id: translatorId, definition: {name: 'translator', description: 'Translate text into other languages'},
    step: ({state, messages}) => ({state: [...state as Json[] ?? [], ...messages.map(message => message.content)],
      consume: [], calls: [], consumeMessages: messages.map(message => message.id),
      updates: messages.map(message => ({kind: 'message' as const, content: {type: 'response.completed', response: {id: message.id + ':answer', content: 'public translation'}}})), wait: true})}
  const main = `---
name: main
description: Test conversation
conversation: true
model:
  select:
    operation: generation
tools:
  - recall
  - route_request
port:
  input: true
  output: true
  limits:
    messages: 128
    bytes: 1048576
    pending: 16
---
Route user requests through the supplied composition.`
  const recall = `---
name: recall
description: Look up earlier notes
language: javascript
---
export default async function (input) { return {notes: [], query: input.query} }`
  const bytes = buildComposition([{path: 'main.md', content: main}, {path: 'recall.md', content: recall}, ...['route', 'routing/choice'].map(name => ({path: `${name}.md`, content: readFileSync(`bundles/assistant/${name}.md`, 'utf8')}))], 'main', [], [...communicationNames, "machine.context.read", "machine.catalog.read", "machine.ui.publish"])
  const root = await machine.admit(bytes)
  const {importBundle} = await import('../machine/memory/bundle.ts')
  const graph = importBundle(bytes)
  const native = loadComposition(ref => graph.memory.get(ref), root, catalog, [...communication.bindings, context, metadata, ...ui.bindings.filter(binding=>'tool' in binding)],
    [...communicationNames, "machine.context.read", "machine.catalog.read", "machine.ui.publish", 'generation', 'classification', 'recall', 'route_request', 'route_choice'], script, false)
  const supplied = [...catalog.bindings, ...communication.bindings, context, metadata, peer, translator, ...ui.bindings]
  bindings.prepare([...supplied, ...native.bindings.filter(item => !supplied.some(binding => binding.id === item.id))])()
  if (installed) {
    await installations.bind(() => ({bindings: [peer, translator], exports: [
      {name: peerName, target: peerId, permissions: []}, {name: 'translator', target: translatorId, permissions: [], conversation: true},
    ]}))
    const memory = new Memory(), content = exportBundle(memory, memory.put({worker: true}))
    const prepared = await machine.prepare(packageBundle(content, {name: 'test/builder', version: '1'}, {
      ...Object.fromEntries(Array.from({length: 40}, (_, index) => ['observer_' + index,
        {entry: peerName, title: 'Topic Observer ' + index, description: 'Observe unrelated topic ' + index}])),
      project_designer: {entry: peerName, title: 'Project Designer', description: 'Design and revise projects'},
      translator: {entry: 'translator', title: 'Translator', description: 'Translate text into other languages'},
    }), [])
    await machine.selectInstallation('builder', 0, prepared)
  }
  const limits = {calls: 2048, steps: 8192, concurrency: 1, deadline: 100000}
  const id = await machine.start('main', undefined, native.exports[0]!.permissions, limits)
  const send = async (request: Json, expected: number, alongsideNotice = false) => {
    const before = machine.inspect(id).calls.length
    await machine.sendBatch(id, [
      {id: String(expected), content: request},
      ...(alongsideNotice ? [{id: `notice-${expected}`, content: {type: 'execution.output', execution: 'peer'},
        source: {execution: 'observer', instance: 'observer', call: 'observed-call'}}] : []),
    ])
    // A finite observation deadline covers child-process work under shared CPU
    // backoff. Pump iterations are not a latency or capacity contract.
    const deadline = Date.now() + 30000
    for (;;) {
      await control.pump(); await delay(2)
      const view = machine.inspect(id)
      assert.equal(view.outcome, null, JSON.stringify(view.outcome))
      if (view.status === 'idle' && view.calls.length > before) break
      if (Date.now() >= deadline) assert.fail(JSON.stringify(view.calls.map(call => ({name: call.target?.id, outcome: call.outcome}))))
    }
    const failures = machine.executions.flatMap(view => view.calls).filter(call => call.outcome && call.outcome.status !== 'completed')
    assert.equal(failures.length, 2, 'Only the intentionally invalid preflights are rejected: ' + JSON.stringify(failures.map(call => ({name: call.target?.id, outcome: call.outcome}))))
    for (const failure of failures) {
      assert.equal(failure.target?.definition.name, 'route_request')
      assert.match(JSON.stringify(await machine.outcome(failure.outcome!)), /Delegation requires a nonempty self-contained message/)
    }
  }
  try {
    await communication.observations.open()
    await send('Create a food diary', 1)
    if (installed) {
      const reads = machine.executions.flatMap(view => view.calls).filter(call => call.target?.definition.name === "machine.catalog.read")
      const inputs = await Promise.all(reads.map(call => machine.value(call.args!)))
      assert.ok(inputs.some(input => (input as any).query?.cursor), 'The chosen agent is beyond the first actual catalog page')
    }
    const routing = machine.executions.filter(view => view.target.definition.name === 'route_request')
    const progress = (await Promise.all(routing.map(view => machine.read(view.id)))).flatMap(page => page.records).filter(record => record.kind === 'progress')
    assert.ok(progress.some(record => /^Asking \S/.test(String(record.content))), 'A handoff says plainly whom it asks while the answer is owed')
    await send('Create a meeting organizer', 2)
    await send('Look up my diary notes', 23)
    await send('In the diary, add breakfast reminders', 3)
    await send('Change the color there', 4)
    for (const [index, name] of ['invoices', 'hiking', 'gardening', 'vocabulary', 'maintenance', 'reading'].entries()) await send(`Create ${name}`, index + 5)
    await send('In the diary, add a chart', 11, true)
    for (const view of machine.queries.list({target: peerId}).items) received.push({id: view.id, value: await machine.value(view.state!)})
    assert.equal(received.length, 8)
    assert.deepEqual(received.find(item => JSON.stringify(item.value).includes('diary'))!.value, ['Create a food diary', 'In the diary, add breakfast reminders', 'In the diary, add a chart'])
    assert.deepEqual(received.find(item => JSON.stringify(item.value).includes('meeting'))!.value, ['Create a meeting organizer'])
    assert.ok(decisions.includes('ambiguous'))
    assert.ok((await communication.observations.list()).every(entry => entry.status === 'exhausted'), 'Each handoff observes exactly its own answer')
    await send('Create a ninth project', 12)
    const older = evidencePages.length
    await send('Continue an older project outside the page', 13)
    assert.ok(evidencePages.slice(older).filter(page => page.kind === 'work').length > 1)
    assert.ok(evidencePages.slice(older).every(page => page.options.length <= 8), 'Comparison width does not truncate discovery')
    assert.deepEqual(await machine.value(machine.inspect(received.find(item => JSON.stringify(item.value).includes('meeting'))!.id).state!),
      ['Create a meeting organizer', 'Continue an older project outside the page'])
    await send('Translate this sentence', 14)
    await send('Improve the public translation', 15)
    const translated = machine.queries.list({target: translatorId}).items
    assert.equal(translated.length, 1, 'Different user agent selected by purpose, with no built-in name')
    assert.deepEqual(await machine.value(translated[0]!.state!), ['Translate this sentence', 'Improve the public translation'])
    const opening = (await machine.read(translated[0]!.id)).records.find(record => record.direction === 'input')
    assert.equal(opening?.content, 'Translate this sentence')
    assert.equal(opening?.source && 'instance' in opening.source ? opening.source.instance : undefined, id,
      'A conversation receives the handoff as a message from the conversation that sent it, so both show who asked what')
    explicitRecipient = translated[0]!.id
    await send(`Send exactly "Keep the original tone" to execution ${explicitRecipient}.`, 16)
    assert.deepEqual(await machine.value(machine.inspect(explicitRecipient).state!),
      ['Translate this sentence', 'Improve the public translation', 'Keep the original tone'])
    const routes = await Promise.all(machine.inspect(id).calls.filter(call => call.target?.definition.name === 'route_request' && call.outcome)
      .map(call => machine.outcome(call.outcome!)))
    assert.match(JSON.stringify(routes.at(-1)), /public translation/, 'The handoff returns the recipient answer')
    if (installed) assert.equal((machine.executionOrigin(translated[0]!.id) as {agent: string}).agent, 'translator')
    const data = Buffer.from('Original attachment bytes: do not summarize or replace them')
    const retained = await retainFile(value => machine.retain(value), (async function* () {yield data})(),
      {mediaType: 'text/plain', filename: 'original.txt'})
    const part = {file: retained.file, mediaType: 'text/plain', filename: 'original.txt', bytes: data.length}
    const initial = {parts: [{text: 'Create an attachment review project'}, part]}
    await send(initial, 17)
    const deliveredInitial = {parts: [initial.parts[0]!, ...initial.parts]}
    const attached = machine.queries.list({target: peerId}).items.find(view => view.input === address(deliveredInitial))!
    assert.ok(attached)
    const followup = {parts: [{text: 'Improve the public translation'}, part]}
    await send(followup, 18, true)
    const deliveredFollowup = {parts: [followup.parts[0]!, ...followup.parts]}
    assert.deepEqual(await machine.value(machine.inspect(attached.id).state!), [deliveredInitial])
    assert.deepEqual((await machine.value(machine.inspect(explicitRecipient).state!) as Json[]).at(-1), deliveredFollowup)
    assert.deepEqual((await machine.read(explicitRecipient)).records.findLast(record => record.direction === 'input')!.content, deliveredFollowup)
    await send('A website in the style of Blade Runner 2049; choose the details', 19)
    assert.equal(decisions.at(-1), 'none')
    await send('You decide', 20)
    const website = machine.queries.list({target: peerId}).items.find(view => view.input === address('Create a website in the style of Blade Runner 2049. Choose the details; the user delegated those decisions.'))!
    assert.ok(website, 'A new recipient receives the complete authored task instead of the last confirmation')
    assert.equal(evidencePages.at(-1)!.original, 'You decide', 'The classifier retains the original utterance separately from the handoff')
    await send('Make its accents orange', 21)
    assert.deepEqual(await machine.value(machine.inspect(website.id).state!), [
      'Create a website in the style of Blade Runner 2049. Choose the details; the user delegated those decisions.',
      'In the Blade Runner 2049 website, change the accent color to orange. Keep its original cinematic style.',
    ], 'Follow-up uses the same semantic message contract and original work')
    // Exercise the actual SSOT cursor, not only multiple classifier batches.
    // These are unrelated public instances of the same admitted recipient.
    for (let index = 0; index < 40; index++) {
      clock.time++
      await machine.start(peerId, 'Unrelated project ' + index, [], limits,
        'paging-project-' + index, machine.inspect(website.id).origin)
    }
    const beforePaging = new Set(machine.executions.flatMap(view => view.calls.map(call => call.id)))
    await send('Continue an older project outside the page', 22)
    const pageReads = machine.executions.flatMap(view => view.calls)
      .filter(call => !beforePaging.has(call.id) && call.target?.definition.name === "machine.execution.list")
    const pageInputs = await Promise.all(pageReads.map(call => machine.value(call.args!)))
    assert.ok(pageInputs.some(input => Object.hasOwn(input as object, 'after')), 'Discovery follows the real retained-work cursor')
    const meeting = received.find(item => JSON.stringify(item.value).includes('meeting'))!
    assert.deepEqual(await machine.value(machine.inspect(meeting.id).state!),
      ['Create a meeting organizer', 'Continue an older project outside the page', 'Continue an older project outside the page'])
    const previousCalls = machine.inspect(id).calls.length, previousPeers = machine.queries.list({target: peerId}).items.length
    await machine.send(id, {id: 'valid-refusal', content: 'Exercise original routing failure'})
    for (let i = 0; i < 300; i++) {
      await control.pump(); await delay(2)
      if (machine.inspect(id).status === 'idle' && decisions.includes('failed')) break
      if (i === 299) assert.fail('The retained original routing failure did not finish')
    }
    const refusals = machine.inspect(id).calls.slice(previousCalls).filter(call => call.target?.definition.name === 'route_request')
    assert.equal(refusals.length, 2)
    assert.equal(refusals[0]!.outcome?.status, 'unknown', 'An unobserved classifier failure retains uncertainty')
    assert.deepEqual(await machine.outcome(refusals[1]!.outcome!), {status: 'completed', content: {decision: 'failed', callId: refusals[0]!.id,
      reason: 'Use the original routing result; this request was not dispatched again.'}})
    assert.equal(decisions.filter(item => item === 'failed').length, 1, 'Valid failed admission is never reclassified')
    assert.equal(evidencePages.filter(page => page.request === 'Exercise original routing failure').length, 2,
      'Failure in a later comparison must not deliver to the earlier provisional winner')
    assert.equal(machine.queries.list({target: peerId}).items.length, previousPeers, 'No second delivery follows the failure')
  } finally { await ui.close(); await communication.observations.close(); await machine.close(); await script.close() }
})
