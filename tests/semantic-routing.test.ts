import {ControlledGeneration, ControlledClassification} from './fixtures/model-resource.ts'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {setTimeout as delay} from 'node:timers/promises'
import {Communication, communicationNames} from '../composition/communication.ts'
import {contextTool} from '../composition/context.ts'
import {buildComposition} from '../native/build.ts'
import {loadComposition} from '../composition/native.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {type GenerationDescriptor, type ClassificationDescriptor} from '../machine/models/descriptor.ts'
import type {Generation, GenerationInput, GenerationResult} from '../machine/models/generation.ts'
import type {Classification, ClassificationInput} from '../machine/models/classification.ts'
import type {Json} from '../machine/memory/value.ts'
import type {Binding} from '../machine/control/step.ts'
import {Machine} from '../machine/machine.ts'
import {Control} from '../machine/control/control.ts'
import {Bindings} from '../machine/control/bindings.ts'
import {History} from '../machine/history/history.ts'
import {State} from '../machine/history/state.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {TestClock} from './helpers.ts'

const common = {version: '1', provider: 'test', input_modalities: ['text'], output_modalities: ['text'],
  interaction: 'request' as const, context_length: 100000, settings: {type: 'object' as const, additionalProperties: false}, defaults: {},
  pricing: null, source: 'Routing mechanism test', observed_at: '2026-09-30'}
const descriptor: GenerationDescriptor = {...common, connection: 'generation', id: 'generator', operation: 'generation', tools: true,
  structured_output: true, max_output_tokens: 1000, settings: {type: 'object', properties: {max_output_tokens: {type: 'integer'}}, additionalProperties: false}, defaults: {max_output_tokens: 1000}}
const classifier: ClassificationDescriptor = {...common, connection: 'classification', id: 'selector', operation: 'classification'}
const answer = (text: string): GenerationResult => ({status: 'completed', text, calls: [], continuation: null, usage: null, metadata: null})

test('ordinary native router preserves requests, selects one of parallel instances and refuses ambiguity', async () => {
  const script = new JavaScript(), clock = new TestClock()
  const history = await History.open(new MemoryStore(), () => 'native-routing-test'), bindings = new Bindings([])
  const control = await Control.open(history, bindings, clock, 1), machine = new Machine(control, undefined, new State(history))
  const communication = new Communication(machine, clock, [...communicationNames, 'agent_builder'], {version: 'test', entries: () => [{name: 'agent_builder', target: 'agent_builder', permissions: []}]})
  const received: {id: string; value: Json}[] = [], decisions: string[] = [], evidencePages: {incomplete: boolean; candidates: unknown[]}[] = []
  const generator: Generation = {definition: {name: 'generate', description: 'Controlled conversation'}, prepare: input => input,
    async execute(args) {
      const input = args as GenerationInput
      return {isError: false, content: input.messages?.some(message => !message.source)
        ? {...answer('Routing'), status: 'tool_calls', calls: [{id: 'route', name: 'route_request', args: {}}]}
        : answer('Observed')}
    }}
  const choose: Classification = {definition: {name: 'classify', description: 'Controlled referent selection'}, prepare: input => input,
    async execute(args) {
      const input = args as ClassificationInput
      const evidence = (input.state as {input: {request: string; incomplete: boolean; candidates: {request?: {preview: string}}[]}}).input
      evidencePages.push(evidence)
      const index = evidence.candidates.findIndex(item => item.request?.preview.includes('diary'))
      const choice = evidence.request.startsWith('Create') ? 'new_builder'
        : evidence.request.startsWith('In the diary') ? `candidate_${index + 1}` : 'clarify'
      decisions.push(choice)
      return {isError: false, content: {answers: Object.fromEntries(Object.entries(input.questions).map(([name, question]) => {
        assert.equal(question.type, 'choice')
        return [name, {type: 'choice', choice, confidence: 1, probabilities: Object.fromEntries(Object.keys(question.criteria!).map(label => [label, label === choice ? 1 : 0]))}]
      })), usage: null, metadata: null}}
    }}
  const catalog = new ModelCatalog([new ControlledGeneration(descriptor, generator, {identity: 'controlled-model'}), new ControlledClassification(classifier, choose, {identity: 'controlled-model'})])
  const context = contextTool({atCall: id => machine.queries.atCall(id), value: ref => machine.value(ref), describeState: view => machine.describeState(view)})
  const peer: Binding = {id: 'agent_builder', version: '1', definition: {name: 'agent_builder', description: 'Controlled second consumer'},
    port: {input: true, output: true, limits: {messages: 64, bytes: 65536, pending: 8}},
    step: ({state, input, messages}) => {
      // No IO inside a Step: the returned state records exact input evidence.
      if (state === null) return {state: [input ?? null], consume: [], calls: [], wait: true}
      return {state: [...state as Json[], ...messages.map(message => message.content)], consume: [], calls: [],
        consumeMessages: messages.map(message => message.id), wait: true}
    },
  }
  const main = `---
name: main
description: Test conversation
conversation: true
model:
  select:
    operation: generation
tools:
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
  const bytes = buildComposition([{path: 'main.md', content: main}, ...['route', 'choice'].map(name => ({path: `${name}.md`, content: readFileSync(`bundles/assistant/${name}.md`, 'utf8')}))], 'main', [], [...communicationNames, 'get_context'])
  const root = await machine.admit(bytes)
  const {importBundle} = await import('../machine/memory/bundle.ts')
  const graph = importBundle(bytes)
  const native = loadComposition(ref => graph.memory.get(ref), root, catalog, [...communication.bindings, context],
    [...communicationNames, 'get_context', 'generation', 'classification', 'route_request', 'route_choice'], script, false)
  bindings.prepare([...catalog.bindings, ...communication.bindings, context, peer, ...native.bindings.filter(item => item.id !== 'generation' && item.id !== 'classification' && item.id !== 'get_context' && !communicationNames.includes(item.id as typeof communicationNames[number]))])()
  const limits = {calls: 400, steps: 1000, concurrency: 1, deadline: 100000}
  const id = await machine.start('main', undefined, native.exports[0]!.permissions, limits)
  const send = async (request: string, expected: number, alongsideNotice = false) => {
    await machine.sendBatch(id, [
      {id: String(expected), content: request},
      ...(alongsideNotice ? [{id: `notice-${expected}`, content: {type: 'execution.output', execution: 'peer'},
        source: {execution: 'observer', instance: 'observer', call: 'observed-call'}}] : []),
    ])
    for (let i = 0; i < 300; i++) {
      await control.pump(); await delay(2)
      const view = machine.inspect(id)
      assert.equal(view.outcome, null, JSON.stringify(view.outcome))
      if (view.status === 'idle' && decisions.length === expected) break
      if (i === 299) assert.fail(JSON.stringify(view.calls.map(call => ({name: call.target?.id, outcome: call.outcome}))))
    }
    const failures = machine.executions.flatMap(view => view.calls).filter(call => call.outcome && call.outcome.status !== 'completed')
    assert.deepEqual(failures.map(call => ({target: call.target?.id, outcome: call.outcome})), [])
  }
  try {
    await communication.observations.open()
    await send('Create a food diary', 1)
    await send('Create a meeting organizer', 2)
    await send('In the diary, add breakfast reminders', 3)
    await send('Change the color there', 4)
    for (const [index, name] of ['invoices', 'hiking', 'gardening', 'vocabulary', 'maintenance', 'reading'].entries()) await send(`Create ${name}`, index + 5)
    await send('In the diary, add a chart', 11, true)
    for (const view of machine.queries.list({target: 'agent_builder'}).items) received.push({id: view.id, value: await machine.value(view.state!)})
    assert.equal(received.length, 8)
    assert.deepEqual(received.find(item => JSON.stringify(item.value).includes('diary'))!.value, ['Create a food diary', 'In the diary, add breakfast reminders', 'In the diary, add a chart'])
    assert.deepEqual(received.find(item => JSON.stringify(item.value).includes('meeting'))!.value, ['Create a meeting organizer'])
    assert.equal(decisions[3], 'clarify')
    assert.equal((await communication.observations.list()).length, 8, 'Follow-up reuses the existing observer instead of duplicating notifications')
    await send('Create a ninth project', 12)
    await send('Continue an older project outside the page', 13)
    assert.equal(evidencePages.at(-1)!.candidates.length, 8)
    assert.equal(evidencePages.at(-1)!.incomplete, true, 'Trimming candidates must disclose an incomplete search')
  } finally { await communication.observations.close(); await machine.close(); await script.close() }
})
