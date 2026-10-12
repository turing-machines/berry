import {ControlledGeneration, ControlledClassification} from './fixtures/model-resource.ts'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {stringify} from 'yaml'
import {setTimeout} from 'node:timers/promises'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {recoverInference} from '../adapters/models/recovery.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {type GenerationDescriptor, type ClassificationDescriptor} from '../machine/models/descriptor.ts'
import {GenerationConfiguration} from '../machine/models/configuration.ts'
import type {GenerationInput, GenerationResult} from '../machine/models/generation.ts'
import {ModelConstraintError} from '../machine/models/constraints.ts'
import {inputLimit} from '../machine/models/input.ts'
import {contextPolicy} from '../composition/context-policy.ts'
import type {ClassificationInput} from '../machine/models/classification.ts'
import type {Json} from '../machine/memory/value.ts'
import {buildComposition, readComposition} from '../native/build.ts'
import {loadComposition} from '../composition/native.ts'
import {importBundle} from '../machine/memory/bundle.ts'
import {setup, tool} from './helpers.ts'
import {contentToolName} from '../native/content.ts'
import {targetOf} from '../machine/control/step.ts'

type ConfigurationInput = {request: {context: {completed_turns: number}}; evidence: {input: {text: string}}}

const common = {version: '1', provider: 'test', input_modalities: ['text'], output_modalities: ['text'],
  interaction: 'request' as const, context_length: 100000, pricing: null, source: 'Request configuration witness', observed_at: '2026-09-30'}
const descriptor = (id: string): GenerationDescriptor => ({...common, id, connection: id, operation: 'generation', tools: true,
  tool_choice: ['auto', 'none', 'allowed_tools'],
  structured_output: true, max_output_tokens: 1000, settings: {type: 'object', additionalProperties: false,
    properties: {max_output_tokens: {type: 'integer'}, effort: {enum: ['low', 'high']}, temperature: {type: 'number'}}},
  defaults: {max_output_tokens: 100, effort: 'low', temperature: 0.4}})
const classifier: ClassificationDescriptor = {...common, id: 'classify', connection: 'classify', operation: 'classification',
  settings: {type: 'object', additionalProperties: false}, defaults: {}}
const answer = (text = 'done'): GenerationResult => ({status: 'completed', text, calls: [], continuation: null, usage: {}, metadata: null})
const source = (name: string, fields: Record<string, unknown>, body = name) => ({path: name + '.md',
  content: `---\n${stringify({name, description: name, ...fields})}---\n${body}`})
const model = {provider: 'test', id: 'first', max_output_tokens: 250, temperature: 0.7}
const budget = () => ({calls: 40, steps: 100, concurrency: 4, deadline: Date.now() + 30000})
const configuration = (fields: string[]) => ({routine: 'selector', fields})
const policy = (decisions: Json[]) => source('selector', {model: {provider: 'test', id: 'classify'},
  output: {oneOf: decisions.map((value, i) => ({const: value, description: 'Decision ' + i}))}})

function fixture(decide: (input: ClassificationInput) => number = () => 0,
  respond: (input: GenerationInput, id: string) => GenerationResult = () => answer(), capacities: Record<string, number> = {}) {
  const requests: {input: GenerationInput; settings: Json; id: string}[] = [], choices: ClassificationInput[] = []
  let interrupt = false
  const catalog = new ModelCatalog([
    ...['first', 'second'].map(id => (new ControlledGeneration({...descriptor(id), context_length: capacities[id] ?? common.context_length}, {
      definition: {name: id, description: id}, recover: recoverInference,
      prepare: (input: GenerationInput, settings: Readonly<Record<string, Json>>) => ({input, settings}),
      async execute(args: unknown) {
        const {input, settings} = args as {input: GenerationInput; settings: Json}
        requests.push({input, settings, id})
        if (interrupt) {interrupt = false; return new Promise<never>(() => {})}
        return {content: respond(input, id), isError: false}
      },
    }, {identity: 'controlled-model'}))),
    new ControlledClassification({...classifier, context_length: capacities.classify ?? common.context_length}, {definition: {name: 'classify', description: 'Classify'},
      prepare: (input: ClassificationInput) => {
        ModelConstraintError.check(inputLimit(input, capacities.classify ?? common.context_length))
        return input
      },
      async execute(args: unknown) {
        const input = args as ClassificationInput
        choices.push(input)
        const choice = String(decide(input))
        return {isError: false, content: {answers: Object.fromEntries(Object.entries(input.questions).map(([name, question]) =>
          [name, {type: 'choice', choice, confidence: 1, probabilities: Object.fromEntries(Object.keys(question.criteria!).map(label => [label, label === choice ? 1 : 0]))}])), usage: {}, metadata: null}}
      }}, {identity: 'controlled-model'}),
  ])
  return {catalog, requests, choices, interrupt: () => {interrupt = true}}
}
function bind(sources: ReturnType<typeof source>[], catalog: ModelCatalog, tools: Parameters<typeof loadComposition>[3] = []) {
  const bytes = buildComposition(sources, 'main', [], tools.map(tool => tool.id))
  const graph = importBundle(bytes)
  const bound = loadComposition(ref => graph.memory.get(ref), graph.root, catalog, tools, ['first', 'second', 'classify', ...tools.map(tool => tool.id)])
  return {...bound, bytes, graph, entry: bound.exports.find(entry => entry.name === 'main')!}
}

test('configuration selects logical names while providers and dispatch share exact encoded names', async t => {
  const effects: string[] = []
  const selected = tool(async () => {effects.push('dotted'); return {isError: false, content: 'Read'}}, 'files.read')
  const sibling = tool(async () => {effects.push('underscore'); return {isError: false, content: 'Other'}}, 'files_read')
  const label = contentToolName(targetOf(selected))
  const f = fixture(input => {
    assert.deepEqual((input.state as any).input.request.tools, ['files.read', 'files_read', 'load_tool'])
    return 0
  }, input => {
    assert.deepEqual(input.toolChoice, {type: 'allowed_tools', tools: [label]})
    assert.ok(input.tools.every(tool => /^[a-zA-Z0-9_-]{1,64}$/.test(tool.name)))
    assert.ok(input.tools.some(tool => tool.name === 'files_read'))
    return input.turns.length ? answer() : {...answer(''), status: 'tool_calls', calls: [{id: 'read', name: label, args: {}}]}
  })
  const b = bind([source('main', {model, tools: ['files.read', 'files_read'], configure: configuration(['tools'])}),
    policy([{tools: ['files.read']}])], f.catalog, [selected, sibling])
  const host = await setup(b.bindings); t.after(() => host.control.close())
  const id = await host.control.start(b.entry.target, 'Read', b.entry.permissions, budget())
  const result = await host.control.run(id)
  assert.equal(result.status, 'completed', JSON.stringify(result))
  assert.deepEqual(effects, ['dotted'])
  assert.equal(host.control.view(id).calls.find(call => call.target?.id === selected.id)?.target?.version, selected.version)
})

test('a small configurator receives bounded evidence while generation retains the complete large input', async t => {
  const input = {goal: 'Use the exact original input.', evidence: 'original'.repeat(20000)}
  const f = fixture(() => 0, () => answer(), {classify: 6000})
  const b = bind([source('main', {model, configure: configuration(['effort'])}), policy([{effort: 'high'}, {}])], f.catalog)
  const host = await setup(b.bindings); t.after(() => host.control.close())
  const id = await host.control.start(b.entry.target, input, b.entry.permissions, budget())
  assert.equal((await host.control.run(id)).status, 'completed')
  assert.equal(f.choices.length, 1)
  assert.equal((f.choices[0]!.state as any).input.evidence.input.complete, false)
  assert.deepEqual(f.requests[0]!.input.input, input)
})

test('configuration selects capacity before proactive compaction uses any model', async t => {
  const f = fixture(input => (input.state as {input: ConfigurationInput}).input.request.context.completed_turns >= 3 ? 1 : 0,
    request => {
      assert.notEqual(request.instructions, contextPolicy.compaction.instructions, 'The selected model fits without compaction')
      return request.turns.length >= 3 ? answer() : {...answer(''), status: 'tool_calls', usage: {total_tokens: 5000},
        calls: [{id: `effect-${request.turns.length}`, name: 'alpha', args: {}}]}
    }, {first: 4000, second: 100000})
  const effect = tool(async () => ({isError: false, content: 'Recorded once.'}), 'alpha')
  const b = bind([source('main', {model, configure: configuration(['model']), tools: ['alpha']}),
    policy([{}, {model: {provider: 'test', id: 'second'}}])], f.catalog, [effect])
  const host = await setup(b.bindings); t.after(() => host.control.close())
  const id = await host.control.start(b.entry.target, 'Task', b.entry.permissions, budget())
  assert.equal((await host.control.run(id)).status, 'completed')
  assert.deepEqual(f.requests.map(request => request.id), ['first', 'first', 'first', 'second'])
  assert.equal(f.requests.at(-1)!.input.turns.length, 3)
})

test('ordinary routine calls preserve their exact business schema and defaults without a configurator', async t => {
  const input = {goal: 'Review architecture', input: 'business field', with: 'business field'}
  const schema = {type: 'object', properties: {goal: {type: 'string'}, input: {type: 'string'}, with: {type: 'string'}},
    required: ['goal', 'input', 'with'], additionalProperties: false}
  const f = fixture(() => {throw Error('No classification expected')}, request => request.instructions === 'Caller' && !request.turns.length
    ? {...answer(''), status: 'tool_calls', calls: [{id: 'work', name: 'worker', args: input}]} : answer())
  const b = bind([source('main', {model, tools: ['worker']}, 'Caller'), source('worker', {model, input: schema})], f.catalog)
  const host = await setup(b.bindings); t.after(() => host.control.close())
  const id = await host.control.start(b.entry.target, 'start', b.entry.permissions, budget())
  assert.equal((await host.control.run(id)).status, 'completed')
  assert.deepEqual(f.requests[0]!.input.tools[0]!.input, schema)
  assert.deepEqual(f.requests[1]!.input.input, input)
  assert.deepEqual(f.requests[1]!.settings, {max_output_tokens: 250, effort: 'low', temperature: 0.7})
  assert.equal(f.choices.length, 0)
  assert.ok(!b.entry.permissions.includes('second'))
})

test('a classifier configures each inference while tools, ports and caller arguments keep their contracts', async t => {
  let effects = 0
  const decisions = [{effort: 'high', tools: ['alpha']}, {model: {provider: 'test', id: 'second'}, tools: ['beta']}]
  const f = fixture(input => ((input.state as {input: ConfigurationInput}).input.request.context.completed_turns ? 1 : 0), request =>
    request.turns.length ? answer() : {...answer(''), status: 'tool_calls', calls: [{id: 'effect', name: 'alpha', args: {value: 1}}]})
  const port = {input: true, output: true, limits: {messages: 20, bytes: 100000, pending: 4}}
  const alpha = tool(async () => {effects++; return {content: 'effect', isError: false}}, 'alpha')
  const b = bind([source('main', {model, configure: configuration(['model', 'effort', 'tools']), tools: ['alpha', 'beta'], port}),
    policy(decisions)], f.catalog, [alpha, tool(async () => ({content: 'beta', isError: false}), 'beta')])
  const host = await setup(b.bindings); t.after(() => host.control.close())
  const input = {goal: 'work'}
  const id = await host.control.start(b.entry.target, input, b.entry.permissions, budget())
  assert.equal((await host.control.run(id)).status, 'completed')
  assert.deepEqual(f.requests.map(request => ({id: request.id, settings: request.settings, toolChoice: request.input.toolChoice})), [
    {id: 'first', settings: {max_output_tokens: 250, effort: 'high', temperature: 0.7}, toolChoice: {type: 'allowed_tools', tools: ['alpha']}},
    {id: 'second', settings: {max_output_tokens: 250, effort: 'low', temperature: 0.7}, toolChoice: {type: 'allowed_tools', tools: ['beta']}},
  ])
  assert.ok(f.requests.every(request => request.input.tools.map(tool => tool.name).join() === 'alpha,beta,load_tool'))
  assert.deepEqual(f.requests[1]!.input.tools, f.requests[0]!.input.tools)
  assert.ok(f.requests.every(request => JSON.stringify(request.input.input) === JSON.stringify(input)))
  assert.equal(f.requests[1]!.input.turns[0]!.replay, 'portable')
  assert.deepEqual(host.control.view(id).target.port, port)
  assert.equal(f.choices.length, 2)
  assert.equal(effects, 1)
  assert.ok(f.requests.every(request => !request.input.tools.some(tool => tool.name === 'selector')))
  assert.equal(host.control.view(id).position, undefined)
})

test('effort-only selection preserves declared tools and connection flags', async t => {
  const f = fixture(() => 0, request => request.instructions === 'main' && !request.turns.length
    ? {...answer(''), status: 'tool_calls', calls: [{id: 'child', name: 'worker', args: {goal: 'one'}}]} : answer())
  const port = {input: false, output: true, limits: {messages: 20, bytes: 100000, pending: 4}}
  const b = bind([source('main', {model, configure: configuration(['effort']), tools: [{worker: {async: true, output: true}}], port}),
    source('worker', {model, port}), policy([{effort: 'high'}, {}])], f.catalog)
  const host = await setup(b.bindings); t.after(() => host.control.close())
  const id = await host.control.start(b.entry.target, 'go', b.entry.permissions, budget())
  assert.equal((await host.control.run(id)).status, 'completed')
  const call = host.control.view(id).calls.find(call => call.target?.definition.name === 'worker')!
  assert.equal(call.async, true)
  assert.equal(call.output, true)
  assert.deepEqual(f.requests[0]!.input.tools.map(tool => tool.name), ['worker'])
  assert.deepEqual(f.requests[0]!.input.callModes, {worker: 'async'})
})

test('invalid or unauthorized configuration fails before generation and effects', async t => {
  for (const decision of [{tools: []}, {port: null}, {effort: 'invented'}, {model: {provider: 'test', id: 'second'}}]) await t.test(JSON.stringify(decision), async t => {
    const f = fixture(), b = bind([source('main', {model, configure: configuration(['effort'])}), policy([decision, {}])], f.catalog)
    const host = await setup(b.bindings); t.after(() => host.control.close())
    const id = await host.control.start(b.entry.target, 'go', b.entry.permissions, budget())
    assert.equal((await host.control.run(id)).status, 'failed')
    assert.equal(f.requests.length, 0)
    assert.equal(f.choices.length, 1)
  })
})

test('configuration cannot select unavailable tools or models, or hide settings inside model selection', () => {
  const {catalog} = fixture(), base = catalog.resolve(model, {operation: 'generation', tools: false, structured_output: false})
  const configuration = new GenerationConfiguration(catalog, model, base, ['model', 'tools', 'effort'], new Set(['first']))
  assert.throws(() => configuration.choose({tools: ['unknown']}, ['alpha'], false), /available tool/)
  assert.throws(() => configuration.choose({model: {provider: 'test', id: 'second'}}, [], false), /permissions/)
  assert.throws(() => configuration.choose({model: {provider: 'test', id: 'first', temperature: 0}}, [], false), /identity only/)
  assert.throws(() => new GenerationConfiguration(catalog, model, base, ['port'], new Set(['first'])), /supported generation/)
  const {tool_choice: _modes, ...plain} = descriptor('no-tools')
  const noTools = new ModelCatalog([base.resource, new ControlledGeneration({...plain, tools: false}, base.generation, {identity: 'controlled-model'})])
  const mask = new GenerationConfiguration(noTools, model, base, ['model', 'tools'], new Set(['first', 'no-tools']))
  assert.throws(() => mask.choose({model: {provider: 'test', id: 'no-tools'}, tools: []}, ['alpha'], false), /tools are unsupported/)
})

test('parallel calls configure their own inference without changing the shared routine', async t => {
  const f = fixture(input => (input.state as {input: ConfigurationInput}).input.evidence.input.text === '"second"' ? 1 : 0,
    (input, id) => input.instructions === 'Caller' && !input.turns.length
      ? {...answer(''), status: 'tool_calls', calls: [{id: 'one', name: 'worker', args: 'first'}, {id: 'two', name: 'worker', args: 'second'}]}
      : answer(id))
  const b = bind([source('main', {model, tools: ['worker']}, 'Caller'), source('worker', {model, configure: configuration(['model'])}),
    policy([{model: {provider: 'test', id: 'first'}}, {model: {provider: 'test', id: 'second'}}])], f.catalog)
  const host = await setup(b.bindings); t.after(() => host.control.close())
  const id = await host.control.start(b.entry.target, 'start', b.entry.permissions, budget())
  assert.equal((await host.control.run(id)).status, 'completed')
  assert.deepEqual(host.control.view(id).calls.filter(call => call.childId).map(call => call.outcome?.content), ['first', 'second'])
  assert.equal(f.choices.length, 2)
  const workers = f.requests.filter(request => request.input.instructions === 'worker')
  assert.deepEqual(workers.map(request => [request.input.input, request.id]).sort(), [['first', 'first'], ['second', 'second']])
})

test('a configured child exposes only its business contract and result to the calling agent', async t => {
  const input = {goal: 'Review architecture', with: {effort: 'business value'}, _config: 'business value'}
  const schema = {type: 'object', properties: {goal: {type: 'string'}, with: {type: 'object'}, _config: {type: 'string'}},
    required: ['goal', 'with', '_config'], additionalProperties: false}
  const f = fixture(() => 0, request => request.instructions === 'Caller' && !request.turns.length
    ? {...answer(''), status: 'tool_calls', calls: [{id: 'work', name: 'worker', args: input}]}
    : answer(request.instructions === 'worker' ? 'Business result' : 'Done'))
  const b = bind([source('main', {model, tools: ['worker']}, 'Caller'),
    source('worker', {model, input: schema, configure: configuration(['effort'])}), policy([{effort: 'high'}, {}])], f.catalog)
  const host = await setup(b.bindings); t.after(() => host.control.close())
  const id = await host.control.start(b.entry.target, 'go', b.entry.permissions, budget())
  assert.equal((await host.control.run(id)).status, 'completed')
  const caller = f.requests.filter(request => request.input.instructions === 'Caller')
  const worker = f.requests.find(request => request.input.instructions === 'worker')!
  assert.deepEqual(caller[0]!.input.tools, [{name: 'worker', description: 'worker', input: schema}])
  assert.deepEqual(worker.input.input, input)
  assert.equal((worker.settings as Record<string, Json>).effort, 'high')
  assert.deepEqual(caller[1]!.input.turns[0]!.results.map(result => result.outcome),
    [{status: 'completed', content: 'Business result'}])
  assert.equal(f.choices.length, 1)
  assert.ok(caller.every(request => (request.settings as Record<string, Json>).effort === 'low'))
  assert.ok(!JSON.stringify(caller).includes('selector'))
})

test('configuration and generation share the existing root call allowance', async t => {
  const f = fixture(), b = bind([source('main', {model, configure: configuration(['effort'])}), policy([{effort: 'high'}, {}])], f.catalog)
  const host = await setup(b.bindings); t.after(() => host.control.close())
  const id = await host.control.start(b.entry.target, 'go', b.entry.permissions, {...budget(), calls: 2})
  assert.notEqual((await host.control.run(id)).status, 'completed')
  assert.equal(f.choices.length, 1)
  assert.equal(f.requests.length, 0)
})

test('the model cannot execute a declared tool excluded from its accepted request', async t => {
  let effects = 0
  const f = fixture(() => 0, () => ({...answer(''), status: 'tool_calls', calls: [{id: 'denied', name: 'alpha', args: {}}]}))
  const b = bind([source('main', {model, configure: configuration(['tools']), tools: ['alpha']}), policy([{tools: []}, {}])], f.catalog,
    [tool(async () => {effects++; return {content: 'effect', isError: false}}, 'alpha')])
  const host = await setup(b.bindings); t.after(() => host.control.close())
  const id = await host.control.start(b.entry.target, 'go', b.entry.permissions, budget())
  assert.equal((await host.control.run(id)).status, 'failed')
  assert.deepEqual(f.requests[0]!.input.tools.map(tool => tool.name), ['alpha', 'load_tool'])
  assert.equal(f.requests[0]!.input.toolChoice, 'none')
  assert.equal(effects, 0)
})

test('loaded routine interfaces retain business schemas and become available to the next configuration decision', async t => {
  let from = ''
  const f = fixture(input => (input.state as {input: ConfigurationInput}).input.request.context.completed_turns >= 2 ? 1 : 0,
    input => input.instructions === 'worker' || input.turns.length >= 2 ? answer()
      : {...answer(''), status: 'tool_calls', calls: [input.turns.length === 0
        ? {id: 'load', name: 'load', args: {from}}
        : {id: 'loaded', name: input.tools.find(tool => tool.name !== 'load')!.name, args: {goal: 'loaded work'}}]})
  const schema = {type: 'object', properties: {goal: {type: 'string'}}, required: ['goal'], additionalProperties: false}
  const b = bind([source('main', {model, configure: configuration(['tools']), tools: ['load']}, 'Read [[guide]].'),
    source('guide', {tools: ['worker']}, 'Use the worker when needed.'), source('worker', {model, input: schema}), policy([{}, {tools: []}])], f.catalog)
  const compiled = readComposition(ref => b.graph.memory.get(ref), b.graph.root)
  from = [...compiled.sources].find(([, item]) => item.source.definition.name === 'guide')![0]
  const host = await setup(b.bindings); t.after(() => host.control.close())
  await host.history.admit(b.bytes)
  const id = await host.control.start(b.entry.target, 'work', b.entry.permissions, budget())
  assert.equal((await host.control.run(id)).status, 'completed')
  const requests = f.requests.filter(request => request.input.instructions !== 'worker')
  assert.deepEqual(requests[0]!.input.tools.map(tool => tool.name), ['load'])
  assert.deepEqual(requests[1]!.input.tools.find(tool => tool.name !== 'load')!.input, schema)
  assert.deepEqual(requests[2]!.input.tools, requests[1]!.input.tools)
  assert.equal(requests[2]!.input.toolChoice, 'none')
  assert.equal(f.choices.length, 3)
})

test('an accepted mask survives interrupted inference and reopening without rerunning the classifier', async t => {
  const f = fixture(), b = bind([source('main', {model, configure: configuration(['effort', 'tools']), tools: ['alpha', 'beta']}),
    policy([{effort: 'high', tools: ['beta']}, {}])], f.catalog,
    ['alpha', 'beta'].map(name => tool(async () => {throw Error('No effect expected')}, name)))
  const first = await setup(b.bindings); t.after(() => first.control.close())
  f.interrupt()
  const id = await first.control.start(b.entry.target, {goal: 'recover'}, b.entry.permissions, budget())
  const running = first.control.run(id).catch(() => undefined)
  for (let i = 0; i < 300 && !f.requests.length; i++) await setTimeout(10)
  assert.equal(f.requests.length, 1)
  assert.equal(f.choices.length, 1)
  assert.deepEqual(f.requests[0]!.input.toolChoice, {type: 'allowed_tools', tools: ['beta']})
  await first.control.close(); await running
  const records = await Array.fromAsync(first.store.read())
  const restored = await setup(b.bindings, new MemoryStore(records)); t.after(() => restored.control.close())
  assert.equal((await restored.control.run(id)).status, 'completed')
  assert.equal(f.choices.length, 1)
  assert.equal(f.requests.length, 2)
  assert.deepEqual(f.requests[1]!.settings, f.requests[0]!.settings)
  assert.deepEqual({...f.requests[1]!.input, retry: undefined}, {...f.requests[0]!.input, retry: undefined})
  assert.equal((await restored.control.run(id)).status, 'completed')
  assert.equal(f.requests.length, 2)
})

test('changing masks and effort preserves every definition and same-model continuation', async t => {
  const decisions = [{tools: ['alpha'], effort: 'high'}, {tools: ['beta']}, {tools: []}]
  const effects: string[] = []
  const f = fixture(input => (input.state as {input: ConfigurationInput}).input.request.context.completed_turns,
    request => request.turns.length === 2 ? answer() : {...answer(''), status: 'tool_calls',
      continuation: {opaque: 'retained-' + request.turns.length},
      calls: [{id: 'call-' + request.turns.length, name: request.turns.length ? 'beta' : 'alpha', args: {}}]})
  const b = bind([source('main', {model, configure: configuration(['effort', 'tools']), tools: ['alpha', 'beta']}), policy(decisions)],
    f.catalog, ['alpha', 'beta'].map(name => tool(async () => {effects.push(name); return {content: name, isError: false}}, name)))
  const host = await setup(b.bindings); t.after(() => host.control.close())
  const id = await host.control.start(b.entry.target, 'work', b.entry.permissions, budget())
  assert.equal((await host.control.run(id)).status, 'completed')
  assert.deepEqual(effects, ['alpha', 'beta'])
  assert.deepEqual(f.requests.map(request => request.input.toolChoice), [
    {type: 'allowed_tools', tools: ['alpha']}, {type: 'allowed_tools', tools: ['beta']}, 'none',
  ])
  for (const request of f.requests) {
    assert.deepEqual(request.input.tools, f.requests[0]!.input.tools)
    assert.deepEqual(request.input.callModes, {alpha: 'sync', beta: 'sync', load_tool: 'sync'})
    assert.ok(request.input.turns.every(turn => turn.replay === undefined))
  }
  assert.deepEqual(f.requests[2]!.input.turns[0], f.requests[1]!.input.turns[0])
  assert.deepEqual(f.requests[2]!.input.turns.map(turn => turn.response.continuation), [{opaque: 'retained-0'}, {opaque: 'retained-1'}])
})

test('a mask rejects a mixed allowed and denied batch before any tool effect', async t => {
  let effects = 0
  const f = fixture(() => 0, () => ({...answer(''), status: 'tool_calls', calls: [
    {id: 'allowed', name: 'alpha', args: {}}, {id: 'denied', name: 'beta', args: {}},
  ]}))
  const b = bind([source('main', {model, configure: configuration(['tools']), tools: ['alpha', 'beta']}),
    policy([{tools: ['alpha']}, {}])], f.catalog,
    ['alpha', 'beta'].map(name => tool(async () => {effects++; return {content: name, isError: false}}, name)))
  const host = await setup(b.bindings); t.after(() => host.control.close())
  const id = await host.control.start(b.entry.target, 'go', b.entry.permissions, budget())
  const outcome = await host.control.run(id)
  assert.equal(outcome.status, 'failed')
  assert.match(String(outcome.content), /not allowed/)
  assert.equal(effects, 0)
  assert.deepEqual(f.requests[0]!.input.tools.map(tool => tool.name), ['alpha', 'beta', 'load_tool'])
})
