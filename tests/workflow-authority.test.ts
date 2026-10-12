import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {stringify} from 'yaml'
import {JavaScript} from '../adapters/code/javascript.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {compose} from '../composition/compose.ts'
import {compositionLoader} from '../composition/native.ts'
import {buildComposition} from '../native/build.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import type {Binding} from '../machine/control/step.ts'
import {contentToolName} from '../native/content.ts'
import {targetOf} from '../machine/control/step.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import type {ToolLink} from '../native/links.ts'
import {executionPermissions} from '../machine/control/execution.ts'
import {Agents} from '../machine/agents.ts'
import {ControlledGeneration} from './fixtures/model-resource.ts'
import type {GenerationInput, GenerationResult} from '../machine/models/generation.ts'

const source = (name: string, tools: readonly ToolLink[], body: string, fields: Record<string, unknown> = {}) => ({path: name + '.md',
  content: `---\n${stringify({name, description: name, language: 'javascript', tools, ...fields})}---\n${body}`})
const limits = () => ({calls: 24, steps: 72, concurrency: 2, deadline: Date.now() + 30000})

test('a shared nested model receives the current branch grants and only then loads a provider schema', async t => {
  const code = new JavaScript(), effects: string[] = [], requests: GenerationInput[] = []
  const answer = (text: string): GenerationResult => ({status: 'completed', text, calls: [], continuation: null, usage: {}, metadata: null})
  const catalog = new ModelCatalog([new ControlledGeneration({connection: 'model', version: '1', provider: 'controlled', id: 'worker',
    operation: 'generation', interaction: 'request', tools: true, structured_output: true, input_modalities: ['text'], output_modalities: ['text'],
    context_length: 32000, max_output_tokens: 1000,
    settings: {type: 'object', properties: {max_output_tokens: {type: 'integer'}}, additionalProperties: false}, defaults: {max_output_tokens: 500},
    pricing: null, source: 'Nested workflow authority witness', observed_at: '2026-10-12'}, {
    definition: {name: 'generate', description: 'Controlled nested model'}, prepare: input => input,
    execute: async args => {
      const input = args as GenerationInput; requests.push(input)
      const provider = input.tools.find(tool => tool.description === 'Perform the selected user operation')
      const result: GenerationResult = !input.turns.length
        ? {...answer(''), status: 'tool_calls', calls: [{id: 'load', name: 'load_tool', args: {id: 'private-video.mcp'}}]}
        : !provider ? answer('denied') : input.turns.length === 1
        ? {...answer(''), status: 'tool_calls', calls: [{id: 'invoke', name: provider.name, args: {}}]} : answer('permitted')
      return {isError: false, content: result}
    },
  })])
  const provider: Binding = {id: 'private-video.mcp', version: '1', tool: {
    definition: {name: 'operation', description: 'Perform the selected user operation'},
    execute: async () => {effects.push('effect'); return {isError: false, content: 'completed'}}}}
  const machine = await compose(new MemoryStore(), [provider], 2, {load: compositionLoader(catalog, ['model', provider.id], code)})
  t.after(async () => {await machine.close(); await code.close()})
  const worker = {path: 'worker.md', content: '---\nname: worker\ndescription: Shared provider-neutral model\nmodel: {select: {operation: generation}}\n---\nUse the selected provider.'}
  const bytes = buildComposition([worker,
    source('main', ['narrow', 'wide'], 'export default (input, tools) => tools[input.branch](input)'),
    source('narrow', ['worker', {load_tool: {allow: []}}], 'export default (input, tools) => tools.worker(input)'),
    source('wide', ['worker'], 'export default (input, tools) => tools.worker(input)'),
  ], 'main')
  const root = await machine.prepare(bytes, ['model', provider.id])
  for (const branch of ['narrow', 'wide']) {
    const start = requests.length
    const id = await machine.invoke(root, 'main', {branch}, limits())
    assert.deepEqual(await machine.run(id), {status: 'completed', content: branch === 'narrow' ? 'denied' : 'permitted'})
    assert.deepEqual(requests[start]!.tools.map(tool => tool.name), ['load_tool'], 'Provider schemas stay lazy')
    const worker = machine.executions.find(item => item.rootId === id && item.target.definition.name === 'worker')!
    assert.equal(worker.permissions.includes(provider.id), branch === 'wide')
  }
  assert.deepEqual(effects, ['effect'])
})

test('an unsupported retained reader refuses its program without preventing machine restoration or explicit source replacement', async t => {
  // Real accepted History produced by the predecessor desktop 05b2d9da….
  // No compatibility compiler or rewritten original program participates.
  const bundle = await readFile(new URL('./fixtures/retained-tool-reader.bundle', import.meta.url))
  const code = new JavaScript()
  const binding: Binding = {id: 'sample.read', version: 'fixture-read', tool: {
    definition: {name: 'read', description: 'Read controlled fixture text'},
    execute: async () => ({isError: false, content: 'Original accepted answer'})}}
  const machine = await compose(new MemoryStore(), [binding], 1, {
    bundle, load: compositionLoader(new ModelCatalog([]), ['sample.read'], code)})
  t.after(async () => {await machine.close(); await code.close()})
  const original = machine.installations[0]!
  assert.equal(original.available, false)
  assert.match(original.reason!, /Missing or ambiguous retained Tool reader construction/)
  const accepted = machine.executions.find(item => item.target.definition.name === 'retained')!
  assert.deepEqual(machine.inspect(accepted.id).outcome, {status: 'completed', content: 'Original accepted answer'})
  const agents = new Agents(machine, {limits: {calls: 24, steps: 72, concurrency: 1, timeout: 30000}}, new SystemClock())
  const settings = await agents.settings(accepted.id)
  assert.equal(settings.status, 'unavailable')
  assert.deepEqual(settings.permissions, ['sample.read'])
  assert.deepEqual(settings.appliedPermissions, ['sample.read'])
  assert.equal(settings.choices[0]!.available, false)
  assert.equal(settings.choices[0]!.selected?.version, 'fixture-read')
  const revision = machine.revision
  await assert.rejects(async () => machine.invoke(original.root, 'retained', null, limits()), /Missing or ambiguous retained Tool reader construction/)
  assert.equal(machine.revision, revision, 'Refusing an old program does not rewrite or retry accepted work')
  const current = buildComposition([source('retained', [],
    'export default async (_, tools) => { const loaded = await tools.load_tool({id: "sample.read"}); return tools[loaded.value.name]({}); }')], 'retained')
  const replacement = await machine.prepare(current, ['sample.read'])
  assert.notEqual(replacement, original.root)
  const invocation = await machine.invoke(replacement, 'retained', null, limits())
  assert.deepEqual(await machine.run(invocation), {status: 'completed', content: 'Original accepted answer'})
  assert.deepEqual(machine.installations.find(item => item.root === original.root), original)
})

for (const imported of [false, true]) test(`explicit Tool restriction bounds nested work and survives reopening: imported=${imported}`, async t => {
  const code = new JavaScript(), clock = new SystemClock()
  let reads = 0, writes = 0, store = new MemoryStore()
  const resources: Binding[] = [
    {id: 'files.read', version: '1', tool: {definition: {name: 'read', description: 'Read an inert witness'},
      execute: async () => ({isError: false, content: ++reads})}},
    {id: 'files.publish', version: '1', tool: {definition: {name: 'publish', description: 'Count actual publication'},
      execute: async () => ({isError: false, content: ++writes})}},
  ]
  const reader = source('reader', [{load_tool: {allow: ['files.read']}}], `export default async (input, tools) => {
    const accepted = await tools.load_tool({id: 'files.read'});
    const read = await tools[accepted.value.name]({});
    let refused;
    try {refused = await tools.load_tool({id: 'files.publish'});} catch (error) {refused = error.outcome.content;}
    let forged = false;
    try {await tools[input.publish]({}); forged = true;} catch (_) {}
    return {read, refused, forged};
  }`)
  const publisher = source('publisher', [{load_tool: {allow: ['files.publish']}}], `export default async (input, tools) => {
    const loaded = await tools.load_tool({id: 'files.publish'});
    return tools[loaded.value.name]({});
  }`)
  const parent = source('parent', ['reader', 'publisher'], `export default (input, tools) => input.mode === 'read' ? tools.reader(input) : tools.publisher(input);`)
  const library = buildComposition([reader, publisher], null, ['reader', 'publisher'])
  const bytes = imported ? buildComposition([parent], 'parent', [], [],
    [{name: 'reader', bundle: library, export: 'reader'}, {name: 'publisher', bundle: library, export: 'publisher'}])
    : buildComposition([parent, reader, publisher], 'parent')
  const open = () => compose(store, resources, 2, {clock, load: compositionLoader(new ModelCatalog([]), ['files.read', 'files.publish'], code)})
  let machine = await open()
  t.after(async () => {await machine.close(); await code.close()})
  const root = await machine.prepare(bytes, ['files.read', 'files.publish'])
  const before = machine.installations.find(item => item.root === root)!.installation
  const publish = contentToolName(targetOf(resources[1]!))
  const run = async (mode: string) => {
    const id = await machine.invoke(root, 'parent', {mode, publish}, limits())
    return {id, outcome: await machine.run(id)}
  }
  const inspectRead = async () => {
    const result = await run('read')
    assert.equal(result.outcome.status, 'completed', JSON.stringify(result.outcome))
    const value = result.outcome.content as {read: number; refused: {error: string}; forged: boolean}
    assert.equal(value.read, reads)
    assert.match(value.refused.error, /outside the admitted workflow/)
    assert.equal(value.forged, false, 'Knowing a sibling interface name cannot grant it')
    const child = machine.executions.filter(item => item.target.definition.name === 'reader').at(-1)!
    assert.ok(child, 'The witness must execute an ordinary nested reader')
    const view = machine.inspect(child.id)
    assert.ok(executionPermissions(view).includes('files.read'))
    assert.equal(executionPermissions(view).includes('files.publish'), false)
    assert.equal(view.calls.some(call => call.target?.id === 'files.publish' && call.dispatched), false)
  }
  await inspectRead()
  assert.equal(reads, 1)
  assert.equal(writes, 0)
  const published = await run('publish')
  assert.deepEqual(published.outcome, {status: 'completed', content: 1})
  assert.equal(writes, 1)
  await machine.close()
  store = new MemoryStore(await Array.fromAsync(store.read()))
  machine = await open()
  assert.deepEqual(machine.installations.find(item => item.root === root)!.installation, before)
  assert.deepEqual(machine.inspect(published.id).outcome, published.outcome)
  await inspectRead()
  assert.equal(reads, 2)
  assert.equal(writes, 1, 'Restoration and denied loading do not repeat publication')
})

for (const imported of [false, true]) for (const provider of ['higgsfield.mcp', 'private-video.mcp'])
test(`workflow grants reach undeclared nested Tools, imports and transfers: imported=${imported}, provider=${provider}`, async t => {
  const code = new JavaScript()
  let store = new MemoryStore(), effects = 0
  const resources: Binding[] = ['files.read', provider, 'not-granted.mcp'].map(id => ({id, version: 'fixture', tool: {
    definition: {name: 'operation', description: 'Configured user operation'},
    execute: async () => ({isError: false, content: {provider: id, effect: ++effects}}),
  }}))
  // The same worker bytes work with either user's component. No source lists
  // those provider IDs or opts in to a loader at any level of the call chain.
  const worker = source('worker', [], `export default async (input, tools) => {
    try {
      const loaded = await tools.load_tool({id: input.id});
      return await tools[loaded.value.name]({});
    } catch (error) {return {denied: true};}
  }`)
  const relay = source('relay', [], 'export default input => input', {next: 'worker'})
  const narrow = source('narrow', ['relay', {load_tool: {allow: ['files.read']}}], 'export default (input, tools) => tools.relay(input)')
  const wide = source('wide', ['relay'], 'export default (input, tools) => tools.relay(input)')
  const main = source('main', ['narrow', 'wide'], 'export default (input, tools) => tools[input.branch](input)')
  const library = buildComposition([relay, worker], 'relay')
  const bytes = imported ? buildComposition([main, narrow, wide], 'main', [], [], [{name: 'relay', export: 'relay', bundle: library}])
    : buildComposition([main, narrow, wide, relay, worker], 'main')
  const grants = ['files.read', provider]
  const open = () => compose(store, resources, 2, {load: compositionLoader(new ModelCatalog([]), resources.map(item => item.id), code)})
  let machine = await open()
  t.after(async () => {await machine.close(); await code.close()})
  const root = await machine.prepare(bytes, grants)
  const preparation = machine.installations.find(item => item.root === root)!.installation
  assert.equal(preparation.bindings.filter(item => item.definition.name === 'load_tool').length, 1,
    'The complete workflow, including imported compositions, has one captured Tool reader')
  const run = async (branch: string, id: string) => {
    const execution = await machine.invoke(root, 'main', {branch, id}, limits())
    const outcome = await machine.run(execution)
    assert.equal(outcome.status, 'completed', JSON.stringify(outcome))
    return {execution, value: outcome.content}
  }
  const denied = await run('narrow', provider)
  assert.deepEqual(denied.value, {denied: true})
  assert.equal(effects, 0)
  const restricted = machine.executions.findLast(item => item.rootId === denied.execution && item.position?.target.definition.name === 'worker')!
  assert.ok(restricted, 'The restricted call reached the shared worker by a transfer')
  assert.equal(executionPermissions(restricted).includes(provider), false)
  assert.equal(executionPermissions(restricted).includes('files.read'), true)
  assert.deepEqual((await run('narrow', 'files.read')).value, {provider: 'files.read', effect: 1})
  assert.deepEqual((await run('wide', provider)).value, {provider, effect: 2})
  assert.deepEqual((await run('wide', 'not-granted.mcp')).value, {denied: true})
  assert.equal(effects, 2, 'Knowing a configured component ID does not grant it')
  await machine.close()
  store = new MemoryStore(await Array.fromAsync(store.read()))
  machine = await open()
  assert.deepEqual(machine.installations.find(item => item.root === root)!.installation, preparation)
  assert.deepEqual((await run('narrow', provider)).value, {denied: true})
  assert.deepEqual((await run('wide', provider)).value, {provider, effect: 3})
})
