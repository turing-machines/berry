import {ControlledGeneration} from './fixtures/model-resource.ts'
import { after, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { stringify } from 'yaml'
import { JavaScript } from '../adapters/code/javascript.ts'
import { MemoryStore } from '../adapters/stores/memory.ts'
import { Content } from '../machine/content.ts'
import { Memory, reference } from '../machine/memory/memory.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {type GenerationDescriptor} from '../machine/models/descriptor.ts'
import type { Generation, GenerationInput, GenerationResult } from '../machine/models/generation.ts'
import { buildComposition, exportedReference, readComposition } from '../native/build.ts'
import { compositionLoader, loadComposition } from '../composition/native.ts'
import { parseSource } from '../native/parse.ts'
import { importBundle, exportBundle } from '../machine/memory/bundle.ts'
import { compose } from '../composition/compose.ts'
import {address, type Json} from '../machine/memory/value.ts'
import { setup, limits, FaultStore, flush, tool, modelState } from './helpers.ts'
import { contentToolName, contentMessages, catalogTools } from '../native/content.ts'
import {Context} from '../machine/context/context.ts'
import { targetOf } from '../machine/control/step.ts'
import { SourceCapture } from '../composition/build.ts'
import {OpenRouterGeneration} from '../components/openrouter/generation.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {toolReader} from '../native/tool-reader.ts'
import type {Binding} from '../machine/control/step.ts'
import type {ToolDefinition} from '../machine/control/tool-definition.ts'

const javascript = new JavaScript()
after(() => javascript.close())

test('provider labels remain readable and distinguish names, exact Targets and calling modes within 64 characters', () => {
  const make = (id: string) => targetOf(tool(async () => ({isError: false, content: null}), id))
  const dotted = make('browser.navigate'), underscored = make('browser_navigate')
  const names = [contentToolName(dotted), contentToolName(underscored), contentToolName({...dotted, version: 'changed'}),
    contentToolName(dotted, true), contentToolName(dotted, false, true), contentToolName(dotted, true, true)]
  assert.equal(new Set(names).size, names.length)
  for (const name of names) assert.match(name, /^browser_navigate_[a-f0-9]{32}$/)
  const long = contentToolName(make('browser_' + 'x'.repeat(100)))
  assert.equal(long.length, 64)
  assert.match(long, /^[a-zA-Z0-9_-]+$/)
  assert.equal(contentToolName(dotted), names[0])
  const selected = {...make('mcp.gateway'), selection: 'exact-selected-operation', definition: {...dotted.definition, name: 'generate_image'}}
  assert.match(contentToolName(selected), /^generate_image_[a-f0-9]{32}$/)
  assert.notEqual(contentToolName(selected), contentToolName({...selected, selection: 'another-server-operation'}))
})

test('a predecessor Tool reader refuses without changing its captured evidence', () => {
  const captured = JSON.parse(readFileSync(new URL('./fixtures/tool-reader.capture.json', import.meta.url), 'utf8'))
  const target = captured.targets[0]
  const binding = {id: target.id, version: target.version, port: target.port,
    tool: {definition: target.definition, execute: async () => ({isError: false, content: null})}}
  const before = address(captured)
  assert.throws(() => toolReader([binding], [target.id], new Map([[before, captured]])), /Missing or ambiguous retained Tool reader construction/)
  assert.equal(address(captured), before)
  const current = toolReader([binding], [target.id], new Map())
  assert.deepEqual(toolReader([binding], [target.id], new Map([[address(current.capture), current.capture]])).capture, current.capture)
  assert.throws(() => toolReader([{...binding, version: 'changed'}], [target.id], new Map([[address(current.capture), current.capture]])), /exact granted implementations/)
})
const descriptor: GenerationDescriptor = {
  connection: 'model', version: '1', provider: 'controlled', id: 'content', operation: 'generation',
  input_modalities: ['text'], output_modalities: ['text'], interaction: 'request', tools: true, structured_output: true,
  context_length: 10000, max_output_tokens: 1000, settings: { type: 'object', additionalProperties: false,
    properties: { max_output_tokens: { type: 'integer' } } }, defaults: { max_output_tokens: 500 },
  pricing: null, source: 'Controlled content witness', observed_at: '2026-09-26',
}
const answer = (text: string): GenerationResult => ({ status: 'completed', text, calls: [], continuation: null, usage: { total_tokens: 100 }, metadata: null })
const call = (...calls: readonly { name: string; args?: Json }[]): GenerationResult => ({ ...answer(''), status: 'tool_calls',
  calls: calls.map((call, index) => ({ ...call, id: `call-${index}` })) })
const source = (name: string, body: string, fields: Record<string, unknown> = {}) => ({ path: `${name}.md`,
  content: `---\n${stringify({ name, description: `Description of ${name}`, ...fields })}---\n${body}` })
const main = (fields: Record<string, unknown> = {}, body = 'Read the relevant description before working.\n[[guide]]') =>
  source('main', body, { model: { select: { operation: 'generation' } }, tools: ['load'], ...fields })
const guide = (suffix = 'original') => source('guide', `GUIDANCE_${suffix}: use the described checking interface.`,
  { model: { select: { operation: 'generation' } }, tools: ['check'] })
const check = (suffix = 'original') => source('check', `export default function(input) { return input + ' ${suffix}' }`, { language: 'javascript' })
const refIn = (input: GenerationInput) => /reference: (sha256:[0-9a-f]{64})/.exec(input.instructions)![1]!
// A presentation is retained with the turn that received it; later requests carry it in that turn.
const loaded = (input: GenerationInput) => [...input.turns.flatMap(turn => turn.messages ?? []), ...(input.messages ?? [])].filter(message => message.id.startsWith('content:')).map(message => {
  const content = message.content as any
  const receipt = input.turns.flatMap(turn => turn.results).map(result => result.outcome.content as any)
    .find(result => result?.address === content.address && result.value !== undefined)
  return {...content, value: content.value ?? receipt?.value}
})
const offered = (input: GenerationInput) => input.tools.find(tool => tool.description === 'Description of check')!.name
function fixture(respond: (input: GenerationInput, index: number) => GenerationResult) {
  const requests: GenerationInput[] = []
  const generation: Generation = {
    definition: { name: 'generate', description: 'Content witness', input: { type: 'object' }, output: { type: 'object' } },
    prepare: input => input as Json,
    async execute(args) {
      requests.push(args as GenerationInput)
      return { isError: false, content: respond(args as GenerationInput, requests.length - 1) }
    },
  }
  return { catalog: new ModelCatalog([new ControlledGeneration(descriptor, generation, {identity: 'controlled-model'})]), requests }
}
function bound(bytes: Uint8Array, catalog: ModelCatalog, scoped = true) {
  const decoded = importBundle(bytes)
  return loadComposition(ref => decoded.memory.get(ref), decoded.root, catalog, [], ['model'], javascript, scoped)
}

test('retained content readers keep exact documentation when the documented Tool was never callable', async () => {
  const f = fixture(() => answer('unused'))
  const bytes = buildComposition([main({tools: ['load', {load_tool: {allow: []}}]}, 'Read the granted documentation.')], 'main')
  const decoded = importBundle(bytes), read = (ref: string) => decoded.memory.get(ref)
  const previous = new Memory(), next = new Memory()
  const oldRoot = previous.put({guide: 'original documented contract'})
  const newRoot = next.put({guide: 'new documented contract'})
  const original = new Content(ref => previous.get(ref), oldRoot)
  const current = new Content(ref => next.get(ref), newRoot)
  const document = {id: 'documented', version: '1', tool: {
    definition: {name: 'documented', description: 'Documented operation', input: {type: 'object' as const}, output: {type: 'object' as const}},
    content: original, execute: async () => {throw Error('Reading documentation must not invoke the Tool')},
  }}
  const permissions = ['model', document.id]
  const first = loadComposition(read, decoded.root, f.catalog, [document], permissions, javascript)
  assert.ok(!first.exports[0]!.permissions.includes(document.id), 'The explicit restriction prevents calls while documentation stays readable')
  const captures = new Map(first.captures!.map(value => [address(value), value]))
  const changed = {...document, tool: {...document.tool, content: current}}
  assert.throws(() => loadComposition(read, decoded.root, f.catalog, [changed], permissions, javascript, true, new Map(), captures), /documentation.*unavailable/)
  const restored = loadComposition(read, decoded.root, f.catalog,
    [{...changed, tool: {...changed.tool, content: {root: current.root, get: current.get.bind(current), retained: [original]}}}],
    permissions, javascript, true, new Map(), captures)
  assert.deepEqual(restored.bindings.map(targetOf), first.bindings.map(targetOf))
  assert.deepEqual(restored.exports, first.exports)
  assert.throws(() => loadComposition(read, decoded.root, f.catalog, [changed], ['model'], javascript, true, new Map(), captures), /exact granted implementations/)
  const unrelated = importBundle(buildComposition([main({}, 'A separately authored routine.')], 'main'))
  assert.doesNotThrow(() => loadComposition(ref => unrelated.memory.get(ref), unrelated.root, f.catalog, [changed], permissions,
    javascript, true, new Map(), captures), 'An identical granted Tool pool shares an immutable reader without borrowing another routine')
})
async function until(control: Awaited<ReturnType<typeof setup>>['control'], condition: () => boolean) {
  for (let i = 0; i < 100; i++) {
    if (condition()) return
    await control.pump()
    await flush()
  }
  throw new Error('Content witness did not reach the expected boundary')
}
function directory(t: TestContext) {
  const path = mkdtempSync(join(tmpdir(), 'berry-content-'))
  t.after(() => rmSync(path, { recursive: true, force: true }))
  return path
}
const budget = () => ({ calls: 30, steps: 60, concurrency: 4, deadline: Date.now() + 20000 })

test('held content has one complete presentation and returns after window selection without changing evidence', () => {
  const memory = new Memory(), value = {text: 'EXACT_CONTENT_WITNESS'}, ref = memory.put(value)
  const bindings = {content: new Content(ref => memory.get(ref), ref), interfaces: new Map(), readers: new Set<string>()}
  const receipt = {address: ref, value, retain: true}
  const context = new Context().append({id: 'load-turn', response: call({name: 'load', args: {from: ref}}),
    results: [{id: 'call-0', outcome: {status: 'completed', content: receipt}}]}).retain(reference(ref))
  for (const selected of [context, context.select({start: 1, summary: 'Earlier work.'}),
    context.select({start: 0, observations: [{turn: 'load-turn', call: 'call-0', description: 'Earlier loading completed.'}]})]) {
    const restored = new Context(JSON.parse(JSON.stringify(selected.state)))
    const messages = contentMessages(restored.references, restored.compile({instructions: '', tools: []}), bindings, [])
    const prepared = restored.compile({instructions: 'Continue.', tools: [], messages})
    assert.equal(JSON.stringify(prepared).split('EXACT_CONTENT_WITNESS').length - 1, 1)
    assert.deepEqual(restored.turns[0]!.results[0]!.outcome.content, receipt, 'Original receipts remain complete after selection and restoration')
  }
  const input = context.compile({instructions: '', tools: []})
  assert.equal((contentMessages(context.references, input, bindings, [])[0]!.content as any).value, undefined)
  assert.deepEqual(contentMessages(context.retain(reference(ref), false).references, input, bindings, []), [])
  for (const delivered of [
    {notifications: [{id: 'async-load', outcome: {status: 'completed' as const, content: receipt}}]},
    {messages: [{id: 'delivered-load', content: receipt}]},
  ]) {
    const visible = {instructions: '', tools: [], turns: [], ...delivered}
    const messages = contentMessages(context.references, visible, bindings, [])
    assert.equal((messages[0]!.content as any).value, undefined)
  }
  const falseReceipt = {...receipt, value: {text: 'A different value'}}
  const falseCopy = {...input, turns: [], messages: [{id: 'wrong-content', content: falseReceipt}]}
  assert.deepEqual((contentMessages(context.references, falseCopy, bindings, [])[0]!.content as any).value, value)
})

test('on-demand Tool interfaces execute through Control under captured grants and remain exact after reconstruction', async () => {
  let effects = 0
  const local = tool(async args => {effects++; return {isError: false, content: args as Json}}, 'local.read')
  const remote = tool(async () => {throw Error('Unpermitted resource was invoked')}, 'remote.generate')
  const f = fixture((input, index) => {
    const names = input.tools.map(tool => tool.name)
    if (index === 0) {
      assert.deepEqual(names, ['load_tool'])
      return call({name: 'load_tool', args: {id: remote.id}})
    }
    if (index === 1) {
      assert.deepEqual(names, ['load_tool'], 'A refusal does not expose a schema or interface')
      return call({name: 'load_tool', args: {id: local.id}})
    }
    const name = contentToolName(targetOf(local))
    assert.deepEqual(names, ['load_tool', name])
    return index === 2 ? call({name, args: {text: 'Original request'}}) : answer('Done')
  })
  const bytes = buildComposition([main({tools: []}, 'Use the granted resource.')], 'main')
  const decoded = importBundle(bytes), read = (ref: string) => decoded.memory.get(ref)
  const callbackTool = tool(async () => {throw Error('Contextual callback was invoked')}, 'machine.ui.answer')
  assert.ok('tool' in callbackTool)
  const callback = {...callbackTool, tool: {...callbackTool.tool, definition: {...callbackTool.tool.definition, visibility: 'contextual' as const}}}
  const review = compositionLoader(f.catalog, ['model', local.id, callback.id]).inspect!(read, decoded.root, [local, remote, callback])!
  assert.deepEqual(review.permissions.map(item => item.id).sort(), [local.id, 'model'], 'Ordinary review discloses eligible permissions without proposing an ungranted resource')
  assert.deepEqual(review.permissions.find(item => item.id === local.id)!.presentation, {category: 'components', group: 'local', kind: 'tool'})
  assert.equal(review.permissions.some(item => item.id === callback.id), false, 'Contextual callbacks are not ordinary on-demand additions')
  const b = loadComposition(read, decoded.root, f.catalog, [local, remote], ['model', local.id])
  const captures = new Map(b.captures!.map(value => [address(value), value]))
  const restored = loadComposition(read, decoded.root, f.catalog, [remote, local], ['model', local.id, remote.id], undefined, true, new Map(), captures)
  assert.deepEqual(restored.exports, b.exports, 'A new host permission cannot widen the accepted preparation')
  assert.deepEqual(restored.captures, b.captures)
  assert.throws(() => loadComposition(read, decoded.root, f.catalog, [{...local, version: '2'}], ['model', local.id], undefined, true, new Map(), captures), /exact granted implementations/)
  assert.throws(() => loadComposition(read, decoded.root, f.catalog, [local], ['model'], undefined, true, new Map(), captures), /exact granted implementations/)
  const {control, history} = await setup(restored.bindings)
  try {
    await history.admit(bytes)
    for (const value of restored.captures!) await history.retain(value)
    const entry = restored.exports[0]!, id = await control.start(entry.target, 'Task', entry.permissions, {...limits, steps: 80})
    assert.deepEqual(await control.run(id), {status: 'completed', content: 'Done'})
    assert.equal(effects, 1)
    const calls = control.view(id).calls
    assert.equal(calls.filter(call => call.target?.id === local.id).length, 1)
    assert.equal(calls.some(call => call.target?.id === remote.id), false)
  } finally {await control.close()}
})

for (const imported of [false, true]) test(`loading instruction content cannot widen the current workflow branch: imported=${imported}`, async () => {
  let reads = 0, writes = 0
  const readTool = tool(async () => ({isError: false, content: ++reads}), 'files.read')
  const writeTool = tool(async () => ({isError: false, content: ++writes}), 'files.publish')
  const guidance = source('guide', 'Read using the workflow reader.')
  const publisher = source('publisher', 'export default () => null', {language: 'javascript', tools: [{load_tool: {allow: ['files.publish']}}]})
  const root = main({tools: ['load', 'publisher', {load_tool: {allow: ['files.read']}}]}, 'Read [[guide]].')
  const library = buildComposition([guidance], null, ['guide'])
  const bytes = imported ? buildComposition([root, publisher], 'main', [], [], [{name: 'guide', export: 'guide', bundle: library}])
    : buildComposition([root, publisher, guidance], 'main')
  const f = fixture((input, index) => {
    const names = input.tools.map(tool => tool.name)
    assert.equal(names.includes(contentToolName(targetOf(writeTool))), false, 'A publisher schema is not ambient to the reader')
    if (index === 0) return call({name: 'load', args: {from: refIn(input)}})
    const reader = input.tools.find(tool => tool.name === 'load_tool')!
    assert.ok(reader, 'Instruction content shares the workflow Tool reader')
    if (index === 1) return call({name: reader.name, args: {id: 'files.publish'}})
    if (index === 2) return call({name: reader.name, args: {id: 'files.read'}})
    if (index === 3) return call({name: contentToolName(targetOf(readTool))})
    return answer('Read complete')
  })
  const decoded = importBundle(bytes)
  const b = loadComposition(ref => decoded.memory.get(ref), decoded.root, f.catalog, [readTool, writeTool], ['model', 'files.read', 'files.publish'], javascript)
  const {control, history} = await setup(b.bindings)
  try {
    await history.admit(bytes)
    for (const value of b.captures!) await history.retain(value)
    const entry = b.exports.find(entry => entry.name === 'main')!
    const id = await control.start(entry.target, 'Read only', entry.permissions, {...limits, calls: 16, steps: 64})
    assert.deepEqual(await control.run(id), {status: 'completed', content: 'Read complete'})
    assert.equal(reads, 1)
    assert.equal(writes, 0)
  } finally {await control.close()}
})

test('code loads exact granted interfaces on demand without advertising the resource catalog or widening retained authority', async () => {
  let effects = 0
  const local = tool(async args => {effects++; return {isError: false, content: args as Json}}, 'service.mcp')
  const foreign = tool(async () => {throw Error('Foreign service was invoked')}, 'foreign.mcp')
  const bytes = buildComposition([source('main', `export default async function(input, tools, context) {
    const catalog = context.catalog();
    if (catalog.length !== 1 || catalog[0].name !== 'load_tool') throw new Error('Ambient schema disclosure');
    const loaded = await tools.load_tool({id: input.id});
    return await tools[loaded.value.name](input.args);
  }`, {language: 'javascript', tools: [], catalog: true})], 'main')
  const {root, memory} = importBundle(bytes), read = (ref: string) => memory.get(ref), catalog = new ModelCatalog([])
  const b = loadComposition(read, root, catalog, [local, foreign], [local.id], javascript)
  const captures = new Map(b.captures!.map(value => [address(value), value]))
  const restored = loadComposition(read, root, catalog, [foreign, local], [local.id, foreign.id], javascript, true, new Map(), captures)
  assert.deepEqual(restored.exports, b.exports)
  assert.deepEqual(restored.captures, b.captures)
  assert.throws(() => loadComposition(read, root, catalog, [{...local, version: 'changed'}], [local.id], javascript, true, new Map(), captures), /exact granted implementations/)
  const {control, history} = await setup(restored.bindings)
  try {
    await history.admit(bytes)
    for (const value of restored.captures!) await history.retain(value)
    const entry = restored.exports[0]!
    const id = await control.start(entry.target, {id: local.id, args: {text: 'Original request'}}, entry.permissions, limits)
    assert.deepEqual(await control.run(id), {status: 'completed', content: {text: 'Original request'}})
    assert.equal(effects, 1)
    assert.equal(control.view(id).calls.filter(call => call.target?.id === local.id).length, 1)
    const refused = await control.start(entry.target, {id: foreign.id, args: {}}, entry.permissions, limits)
    assert.equal((await control.run(refused)).status, 'failed')
    assert.equal(effects, 1)
    assert.equal(control.view(refused).calls.some(call => call.target?.id === foreign.id), false)
  } finally {await control.close()}
})

function lateCatalog() {
  let connected = false, effects = 0
  const definition: ToolDefinition = {name: 'business', description: 'Original business operation',
    input: {type: 'object', document: JSON.stringify({type: 'object', properties: {value: {$ref: '#/$defs/value'}},
      $defs: {value: {type: 'string', minLength: 2}}, required: ['value'], additionalProperties: false})}, output: {type: 'object'}}
  const binding: Binding = {id: 'provider', version: '1', tool: {definition: {name: 'provider', description: 'Granted provider'},
    execute: async () => {throw new Error('Supplier requires operation selection')}, catalog: {
      list: () => connected ? [{name: 'business', selection: 'original', definition}] : [],
      resolve: (selection, selected) => selection === 'original' && address(selected) === address(definition)
        ? {definition, execute: async args => {effects++; return {isError: false, content: args as Json}}} : undefined,
    }}}
  return {binding, definition, connect() {connected = true}, disconnectCatalog() {connected = false}, get effects() {return effects}}
}

test('discovered operations join their batch; explicit background selection keeps its own mode', async () => {
  const provider = lateCatalog()
  provider.connect()
  const reader = toolReader([provider.binding], ['provider'], new Map())
  const observed = reader.catalogs!(['provider'])
  assert.equal(observed.length, 1)
  assert.equal(observed[0]!.async, undefined)
  assert.deepEqual(reader.catalogs!([]), [])
  assert.ok('tool' in reader.binding)
  const loaded = await reader.binding.tool.execute({id: 'provider', operation: 'business', async: true},
    {id: 'background', signal: new AbortController().signal, permissions: ['provider']})
  assert.equal(loaded.isError, false)
  const selected = reader.selectors.get(reader.binding.id)!((loaded.content as {value: Json}).value)
  assert.equal(selected[0]!.async, true)
  assert.notEqual(selected[0]!.name, observed[0]!.name)
  assert.deepEqual(selected[0]!.target, observed[0]!.target)
})

test('catalog publications connect only to a caller that owns output, independently of protocol', () => {
  const provider = lateCatalog()
  provider.connect()
  const binding = {...provider.binding, port: {input: false, output: true, limits: {messages: 1, bytes: 1024, pending: 1}}}
  const reader = toolReader([binding], ['provider'], new Map())
  assert.equal(reader.catalogs!(['provider'], true)[0]!.output, true)
  assert.equal(reader.catalogs!(['provider'], false)[0]!.output, undefined)
  assert.deepEqual(reader.catalogs!([], true), [])
})

test('ready catalog names preserve original vocabulary while collisions and explicit reads retain exact Targets', () => {
  const provider = lateCatalog()
  provider.connect()
  const reader = toolReader([provider.binding], ['provider'], new Map())
  const dependency = reader.catalogs!(['provider'])[0]!
  const plain = catalogTools([dependency], new Map())[0]!
  assert.equal(plain.name, 'business')
  assert.deepEqual(plain.target, dependency.target)
  const sibling = {...dependency, target: {...dependency.target, id: 'another'}, name: 'other_exact'}
  const collisions = catalogTools([dependency, sibling], new Map())
  assert.deepEqual(collisions.map(item => item.name), [dependency.name, sibling.name])
  assert.equal(catalogTools([dependency], new Map([['business', sibling]]))[0]!.name, dependency.name)
  assert.deepEqual(catalogTools([dependency], new Map([[dependency.name!, dependency]])), [], 'An explicit identical read owns its recorded label')
  assert.equal(catalogTools([dependency], new Map([['background', {...dependency, async: true}]]))[0]!.name, 'business', 'An explicit different call mode remains independent')
})

test('staggered catalog results resume the model once with both original outcomes', async () => {
  const gates = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
  const invoked: number[] = []
  const definitions = gates.map((_, index): ToolDefinition => ({name: `read_${index}`,
    description: `Independent observation ${index}`, input: {type: 'object', additionalProperties: false}, output: {type: 'object'}}))
  const provider: Binding = {id: 'observations', version: '1', tool: {
    definition: {name: 'observations', description: 'Independent observations'},
    execute: async () => {throw new Error('Select an operation')},
    catalog: {list: () => definitions.map((definition, index) => ({name: definition.name, selection: String(index), definition})),
      resolve: selection => {
        const index = Number(selection)
        return {definition: definitions[index]!, execute: async () => {
          invoked.push(index); await gates[index]!.promise
          return {isError: false, content: {original: index}}
        }}
      }},
  }}
  const f = fixture((input, index) => {
    if (!index) return call(...definitions.map(definition => ({name: input.tools.find(tool => tool.description === definition.description)!.name, args: {}})))
    assert.equal(index, 1, 'No inference on admission or a partial batch')
    assert.deepEqual(input.turns.at(-1)!.results.map(result => result.outcome),
      definitions.map((_, original) => ({status: 'completed', content: {original}})))
    return answer('Both observations received')
  })
  const bytes = buildComposition([main({tools: []}, 'Read both observations.')], 'main')
  const decoded = importBundle(bytes)
  const b = loadComposition(ref => decoded.memory.get(ref), decoded.root, f.catalog, [provider], ['model', provider.id], javascript)
  const {control, history} = await setup(b.bindings)
  try {
    await history.admit(bytes)
    for (const value of b.captures!) await history.retain(value)
    const entry = b.exports[0]!, id = await control.start(entry.target, 'Read', entry.permissions, {...limits, steps: 80})
    await until(control, () => invoked.length === 2)
    gates[0]!.resolve()
    await until(control, () => control.view(id).calls.some(call => call.target?.definition.name === 'read_0' && !!call.outcome))
    for (let index = 0; index < 8; index++) {await control.pump(); await flush()}
    assert.equal(f.requests.length, 1)
    gates[1]!.resolve()
    assert.equal((await control.run(id)).status, 'completed')
    assert.deepEqual(invoked.sort(), [0, 1])
    assert.equal(f.requests.length, 2)
  } finally {gates.forEach(gate => gate.resolve()); await control.close()}
})

for (const allowed of [true, false]) test(`nested model receives ready catalog contracts without discovery calls; allowed=${allowed}`, async () => {
  const provider = lateCatalog()
  const f = fixture((input, index) => {
    const selected = input.tools.find(tool => tool.description === provider.definition.description)
    assert.equal(!!selected, allowed && index === 0, 'Only a new decision observes catalog withdrawal')
    if (index === 0 && selected) {
      assert.deepEqual(selected.input, provider.definition.input)
      // The accepted inference keeps its exact observation even if discovery
      // disappears before the model's proposal is admitted to Control.
      provider.disconnectCatalog()
      return call({name: selected.name, args: {value: 'direct business call'}})
    }
    return answer(allowed ? 'Completed' : 'Unavailable')
  })
  const bytes = buildComposition([
    source('main', 'export default (input, tools) => tools.worker(input)', {language: 'javascript', tools: ['worker']}),
    source('worker', 'Perform the requested task.', {model: {select: {operation: 'generation'}},
      tools: allowed ? [] : [{load_tool: {allow: []}}]}),
  ], 'main')
  const decoded = importBundle(bytes)
  const b = loadComposition(ref => decoded.memory.get(ref), decoded.root, f.catalog, [provider.binding], ['model', 'provider'], javascript)
  // Account readiness after preparation requires no recompile or source update.
  provider.connect()
  const {control, history} = await setup(b.bindings)
  try {
    await history.admit(bytes)
    for (const value of b.captures!) await history.retain(value)
    const entry = b.exports[0]!, id = await control.start(entry.target, 'Task', entry.permissions, {...limits, steps: 80})
    assert.equal((await control.run(id)).status, 'completed')
    assert.equal(provider.effects, allowed ? 1 : 0)
    assert.equal(f.requests.length, allowed ? 2 : 1)
    assert.equal(control.executions.flatMap(view => view.calls).some(call => call.target?.definition.name === 'load_tool'), false)
  } finally {await control.close()}
})

test('a pending model decision restores its exact catalog snapshot after supplier discovery disappears', async () => {
  const provider = lateCatalog()
  const f = fixture((input, index) => {
    const selected = input.tools.find(tool => tool.description === provider.definition.description)
    if (index === 0) {assert.ok(selected); return call({name: selected.name, args: {value: 'original snapshot'}})}
    assert.equal(selected, undefined)
    return answer('Completed once')
  })
  const bytes = buildComposition([main({tools: []}, 'Use a ready operation.')], 'main')
  const decoded = importBundle(bytes), read = (ref: string) => decoded.memory.get(ref)
  const b = loadComposition(read, decoded.root, f.catalog, [provider.binding], ['model', 'provider'], javascript)
  provider.connect()
  const first = await setup(b.bindings)
  await first.history.admit(bytes)
  for (const value of b.captures!) await first.history.retain(value)
  const entry = b.exports[0]!, id = await first.control.start(entry.target, 'Task', entry.permissions, {...limits, steps: 80})
  await until(first.control, () => first.control.view(id).calls[0]?.outcome?.status === 'completed')
  assert.equal(provider.effects, 0)
  const records = await Array.fromAsync(first.store.read())
  await first.control.close()
  provider.disconnectCatalog()
  const restored = loadComposition(read, decoded.root, f.catalog, [provider.binding], ['model', 'provider'], javascript,
    true, new Map(), new Map(b.captures!.map(value => [address(value), value])))
  const reopened = await setup(restored.bindings, new MemoryStore(records))
  try {
    assert.deepEqual(await reopened.control.run(id), {status: 'completed', content: 'Completed once'})
    assert.equal(provider.effects, 1)
    assert.equal(f.requests.length, 2, 'An accepted model result is never regenerated after restart')
    const selected = reopened.control.view(id).calls.find(call => call.target?.id === 'provider')!
    assert.equal(selected.target!.selection, 'original')
  } finally {await reopened.control.close()}
})

test('an existing code workflow selects a newly connected operation and replays only its recorded contract', async () => {
  const provider = lateCatalog(), catalog = new ModelCatalog([])
  const bytes = buildComposition([source('main', `export default async function(input, tools) {
    const loaded = await tools.load_tool({id: 'provider', operation: 'business'});
    return await tools[loaded.value.name]({value: input});
  }`, {language: 'javascript', tools: []})], 'main')
  const decoded = importBundle(bytes), read = (ref: string) => decoded.memory.get(ref)
  const original = loadComposition(read, decoded.root, catalog, [provider.binding], ['provider'], javascript)
  provider.connect()
  const captures = new Map(original.captures!.map(value => [address(value), value]))
  const restored = loadComposition(read, decoded.root, catalog, [provider.binding], ['provider'], javascript, true, new Map(), captures)
  assert.deepEqual(restored.captures, original.captures, 'Connection metadata does not replace the accepted workflow')
  const {control, history} = await setup(restored.bindings)
  try {
    await history.admit(bytes)
    for (const value of restored.captures!) await history.retain(value)
    const entry = restored.exports[0]!, id = await control.start(entry.target, 'business value', entry.permissions, limits)
    assert.deepEqual(await control.run(id), {status: 'completed', content: {value: 'business value'}})
    assert.equal(provider.effects, 1)
    const selected = control.view(id).calls.find(call => call.target?.id === 'provider')!
    assert.equal(selected.target!.selection, 'original')
  } finally {await control.close()}
})

test('a selected provider schema survives compaction and restart independently of the live catalog', async () => {
  const provider = lateCatalog()
  const f = fixture((input, index) => {
    if (index === 0) return call({name: 'load_tool', args: {id: 'provider', operation: 'business'}})
    const selected = input.tools.find(tool => tool.description === provider.definition.description)
    assert.ok(selected, 'The exact recorded operation stays callable')
    assert.deepEqual(selected.input, provider.definition.input)
    if (index === 1) {provider.disconnectCatalog(); return call({name: selected.name, args: {value: 'before'}})}
    if (index === 3) return call({name: selected.name, args: {value: 'after'}})
    return answer('Ready')
  })
  const bytes = buildComposition([main({tools: [], conversation: true, compaction: {max_tokens: 1, keep_turns: 1},
    port: {input: true, output: true, limits: {messages: 32, bytes: 16384, pending: 4}}}, 'Use the selected operation.')], 'main')
  const decoded = importBundle(bytes), read = (ref: string) => decoded.memory.get(ref)
  const b = loadComposition(read, decoded.root, f.catalog, [provider.binding], ['model', 'provider'], javascript)
  provider.connect()
  const first = await setup(b.bindings)
  await first.history.admit(bytes)
  for (const value of b.captures!) await first.history.retain(value)
  const entry = b.exports[0]!, id = await first.control.start(entry.target, undefined, entry.permissions, {...limits, steps: 80})
  await first.control.send(id, {id: 'first', content: 'Run'})
  await until(first.control, () => {const view = first.control.view(id); if (view.outcome) throw new Error(JSON.stringify(view.outcome)); return f.requests.length === 3 && view.waitingInput})
  await first.control.cancel(id)
  const records = await Array.fromAsync(first.store.read())
  await first.control.close()
  const restored = loadComposition(read, decoded.root, f.catalog, [provider.binding], ['model', 'provider'], javascript,
    true, new Map(), new Map(b.captures!.map(value => [address(value), value])))
  const reopened = await setup(restored.bindings, new MemoryStore(records))
  try {
    const next = await reopened.control.resume(id, {...limits, steps: 80})
    await reopened.control.send(next, {id: 'second', content: 'Again'})
    await until(reopened.control, () => f.requests.length === 5 && reopened.control.view(next).waitingInput)
    assert.equal(provider.effects, 2)
    const state = await modelState(reopened.control, reopened.control.view(next).state!) as any
    assert.equal(state.context.reads.length, 1)
    assert.deepEqual(JSON.parse(state.context.reads[0].value.definition), provider.definition)
  } finally {await reopened.control.close()}
})

test('retained code without the current callable-content contract refuses without changing its evidence', () => {
  const local = tool(async () => ({isError: false, content: 'Retained'}), 'service.mcp')
  const bytes = buildComposition([source('main', `export default async function(input, tools) { return await tools.load_tool({id: input}); }`,
    {language: 'javascript', tools: []})], 'main')
  const {root, memory} = importBundle(bytes), read = (ref: string) => memory.get(ref), catalog = new ModelCatalog([])
  const b = loadComposition(read, root, catalog, [local], [local.id], javascript)
  const captures = b.captures!.map(value => {
    if ((value as any).implementation !== 'routine-v1') return value
    const held = structuredClone(value) as any
    for (const routine of held.routines) delete routine.codeInterfaces
    return held
  })
  const held = captures.find(value => (value as any).implementation === 'routine-v1')!
  const original = address(held)
  assert.throws(() => loadComposition(read, root, catalog, [local], [local.id], javascript, true, new Map(), new Map(captures.map(value => [address(value), value]))), /Retained native construction is unavailable or changed/)
  assert.equal(address(held), original)
})

test('a loaded code interface cannot shadow an explicitly declared Tool with the same label', () => {
  const resource = tool(async () => ({isError: false, content: 'Resource'}), 'service.run')
  const colliding = tool(async () => ({isError: false, content: 'Declared'}), contentToolName(targetOf(resource)))
  const bytes = buildComposition([source('main', `export default function() {return 'No effect';}`,
    {language: 'javascript', tools: [colliding.id]})], 'main', [], [colliding.id])
  const {root, memory} = importBundle(bytes)
  assert.throws(() => loadComposition(ref => memory.get(ref), root, new ModelCatalog([]), [resource, colliding], [resource.id, colliding.id], javascript), /conflicts with a declared code Tool/)
})

test('an asynchronously loaded Tool keeps the conversation responsive and retains its original completion', async () => {
  let finish!: () => void, effects = 0
  const pending = new Promise<void>(resolve => {finish = resolve})
  const resource = tool(async () => {effects++; await pending; return {isError: false, content: {file: 'retained-result'}}}, 'resource.generate')
  const f = fixture((input, index) => {
    if (index === 0) return call({name: 'load_tool', args: {id: resource.id, async: true}})
    const name = contentToolName(targetOf(resource), true)
    assert.ok(input.tools.some(tool => tool.name === name))
    if (index === 1) return call({name})
    return answer(index === 2 ? 'We can talk while it runs' : 'Original result received')
  })
  const bytes = buildComposition([main({tools: [], conversation: true,
    port: {input: true, output: true, limits: {messages: 32, bytes: 16384, pending: 4}}}, 'Use the resource asynchronously.')], 'main')
  const decoded = importBundle(bytes), b = loadComposition(ref => decoded.memory.get(ref), decoded.root, f.catalog, [resource], ['model', resource.id])
  const {control, history} = await setup(b.bindings)
  try {
    await history.admit(bytes)
    for (const value of b.captures!) await history.retain(value)
    const entry = b.exports[0]!, id = await control.start(entry.target, undefined, entry.permissions, {...limits, steps: 120})
    await control.send(id, {id: 'request', content: 'Create media'})
    await until(control, () => f.requests.length === 2 && control.view(id).waitingInput)
    assert.equal(effects, 1)
    assert.equal(f.requests.length, 2, 'An acceptance receipt does not dispatch inference')
    await control.send(id, {id: 'follow-up', content: 'Can we talk while it runs?'})
    await until(control, () => f.requests.length === 3 && control.view(id).waitingInput)
    assert.equal(effects, 1, 'A new message did not replay the pending effect')
    finish()
    await until(control, () => f.requests.length === 4 && control.view(id).waitingInput)
    assert.match(JSON.stringify(f.requests[3]), /retained-result/)
    assert.equal(effects, 1)
  } finally {finish(); await control.close()}
})

test('load_tool has one implicit workflow identity and rejects superseded declarations', () => {
  assert.throws(() => buildComposition([main({tools: ['load_tool']}, 'Select explicitly.')], 'main'), /supplied by the workflow/)
  assert.throws(() => buildComposition([main({tools: [{load_tool: {allow: 'granted'}}]}, 'No opt-in is required.')], 'main'), /supplied by the workflow/)
  assert.throws(() => buildComposition([main({tools: []}, 'Native reader.')], 'main', [], ['load_tool']), /identity is reserved/)
  assert.throws(() => buildComposition([main({tools: [{other: {allow: 'granted'}}]}, 'Not a reader.')], 'main', [], ['other']), /allow belongs/)
})

test('a retained instruction cannot occupy the reserved native Tool reader identity', () => {
  const memory = new Memory(), value = {source: parseSource(source('load_tool', 'Original private guidance').content), references: []}
  const ref = memory.put(value), root = memory.put({implementation: 'composition-v1', entry: null, routines: [], exports: [reference(ref)], requirements: []})
  const read = (ref: string) => memory.get(ref)
  assert.throws(() => readComposition(read, root), /Conflicting instruction identity/)
  assert.deepEqual(memory.get(ref), value)
})

test('on-demand access cannot execute a resource outside the caller’s remaining Control allowance', async () => {
  let effects = 0
  const resource = tool(async () => {effects++; return {isError: false, content: 'Forbidden effect'}}, 'resource.run')
  const f = fixture((_input, index) => index === 0 ? call({name: 'load_tool', args: {id: resource.id}})
    : call({name: contentToolName(targetOf(resource))}))
  const bytes = buildComposition([main({tools: []}, 'Use the resource.')], 'main')
  const decoded = importBundle(bytes), b = loadComposition(ref => decoded.memory.get(ref), decoded.root, f.catalog, [resource], ['model', resource.id])
  const {control, history} = await setup(b.bindings)
  try {
    await history.admit(bytes)
    for (const value of b.captures!) await history.retain(value)
    const entry = b.exports[0]!, id = await control.start(entry.target, 'Task', entry.permissions, {...limits, calls: 2})
    assert.equal((await control.run(id)).status, 'failed')
    assert.equal(effects, 0)
    assert.equal(control.view(id).calls.some(call => call.target?.id === resource.id), false)
  } finally {await control.close()}
})

test('loading content and compacting opaque reasoning retain completed effects through public replay', async () => {
  for (const compact of [false, true]) {
    const requests: any[] = []
    const opaque = (id: string) => [{type: 'reasoning.encrypted', data: id, format: 'provider-specific'}]
    const selected = {...descriptor, provider: 'openrouter', context_length: 100000}
    const generation = new OpenRouterGeneration(selected, 'fixture', async (_url, init) => {
      const body = JSON.parse(String(init?.body))
      const index = requests.push(body) - 1
      const name = index === 0 ? 'load' : body.tools.find((tool: any) => tool.function.description === 'Description of check')?.function.name
      if (index > 0) {
        assert.match(JSON.stringify(body.messages), /recorded_exchange/)
        assert.equal(JSON.stringify(body.messages).includes('opaque-0'), false)
      }
      if (index === 2 && !compact) {
        assert.deepEqual(body.messages.find((message: any) => message.role === 'assistant').reasoning_details, opaque('opaque-1'))
        assert.match(JSON.stringify(body.messages), /Task original/)
      }
      return Response.json({choices: [{finish_reason: index === 2 ? 'stop' : 'tool_calls', message: {
        role: 'assistant', content: index === 2 ? 'Done' : null, reasoning_details: opaque(`opaque-${index}`),
        ...(index === 2 ? {} : {tool_calls: [{id: `call-${index}`, type: 'function', function: {name,
          arguments: JSON.stringify(index === 0 ? {from: /reference: (sha256:[0-9a-f]{64})/.exec(body.messages[0].content)![1]} : {input: 'Task'})}}]}),
      }}], usage: {prompt_tokens: 100, completion_tokens: 20}})
    }, new SystemClock(), {identity: 'controlled-model'})
    const catalog = new ModelCatalog([new ControlledGeneration(selected, generation, {identity: 'controlled-model'})])
    const bytes = buildComposition([main(compact ? {compaction: {max_tokens: 1, keep_turns: 1}} : {}), guide(), check()], 'main')
    const b = bound(bytes, catalog), {control, history} = await setup(b.bindings)
    try {
      await history.admit(bytes)
      const entry = b.exports.find(item => item.name === 'main')!
      const id = await control.start(entry.target, 'Task', entry.permissions, {...limits, steps: 40})
      assert.deepEqual(await control.run(id), {status: 'completed', content: 'Done'})
      const retained = await modelState(control, control.view(id).state!) as any
      assert.deepEqual(retained.context.turns[0].response.continuation.reasoning_details, opaque('opaque-0'))
      assert.equal(control.executions.filter(item => item.parentCallId).length, 1, 'Loaded code runs exactly once')
      assert.equal(requests.length, 3)
      if (!compact) {
        // The presentation of loaded content is retained with its turn: every request after the
        // load replays the previous request's messages unchanged, as a prefix, so a provider cache holds.
        assert.deepEqual(requests[2].messages.slice(0, requests[1].messages.length), requests[1].messages)
        const presentations = requests[2].messages.filter((message: any) => typeof message.content === 'string' && message.content.includes('currently granted callable interfaces'))
        assert.equal(presentations.length, 1, 'One presentation per loaded value while it stays in the window')
      }
    } finally {await control.close()}
  }
})

test('shared Gen UI instructions load on demand in independent consumers without invoking a routine or expanding grants', async () => {
  const shared={path:'guide.md',content:readFileSync('bundles/ui/guide.md','utf8')}
  let expected:unknown
  const f=fixture(input=>{
    assert.ok(!input.instructions.includes('berryUI.submit'),'The recipe is not copied into the initial instructions')
    if(!loaded(input).length)return call({name:'load',args:{from:refIn(input)}})
    assert.deepEqual(loaded(input)[0].value.source,expected)
    assert.ok(!loaded(input)[0].value.source.instructions.includes('createSurface'),'Protocol recipes remain behind additional references')
    assert.deepEqual(input.tools.map(tool=>tool.name),['load'],'Reading common instructions adds no capabilities')
    return answer('Read shared UI instructions')
  })
  const bytes=buildComposition([main({},'[[ui.guide]]'),source('second','[[ui.guide]]',
    {model:{select:{operation:'generation'}},tools:['load']}),shared,...(await new SourceCapture().sources('bundles/ui')).filter(source=>!source.path.endsWith('guide.md') && source.path !== 'gen_ui.md')],'main',['second'])
  const graph=importBundle(bytes)
  expected=[...readComposition(ref=>graph.memory.get(ref),graph.root).sources.values()].find(item=>item.source.definition.name==='ui.guide')!.source
  const b=bound(bytes,f.catalog),{control,history}=await setup(b.bindings)
  try{
    await history.admit(bytes)
    for(const entry of b.exports){
      const id=await control.start(entry.target,'Create UI',entry.permissions,budget())
      assert.deepEqual(await control.run(id),{status:'completed',content:'Read shared UI instructions'})
      assert.deepEqual(control.view(id).permissions,entry.permissions)
    }
    assert.equal(f.requests.length,4,'Each independent consumer reads the same content only when requested')
    assert.ok(!control.executions.some(execution=>execution.target.definition.name==='ui.guide'))
  }finally{await control.close()}
})

test('load reads exact ordinary graph values and refuses addresses outside its explicit root', async () => {
  const memory = new Memory(), data = memory.put({ count: 7 }), root = memory.put([reference(data)])
  const other = memory.put('Outside')
  const content = new Content(ref => memory.get(ref), root)
  assert.ok('tool' in content.binding)
  const reader = content.binding.tool
  const execute = (from: string) => reader.execute({ from }, { id: from, signal: new AbortController().signal })
  assert.deepEqual(await execute(data), { isError: false, content: { address: data, value: { count: 7 }, retain: true } })
  assert.equal((await execute(other)).isError, true)
  assert.equal((await execute('not-an-address')).isError, true)
  assert.deepEqual(content.get(root), [reference(data)])
})

test('installed Tool documentation uses ordinary load with exact scoped content and no authority expansion',async()=>{
  const memory=new Memory(),schema=memory.put({type:'object',properties:{label:{type:'string'}}})
  const root=memory.put({components:{Button:reference(schema)}}),content=new Content(id=>memory.get(id),root)
  const binding={id:'show',version:root,tool:{definition:{name:'show',description:'Read installed components with load from '+root,input:{},output:{}},content,
    execute:async()=>({isError:false,content:null})}}
  const f=fixture((input,index)=>{
    if(index===0)return call({name:'load',args:{from:root}})
    if(index===1)return call({name:'load',args:{from:schema}})
    assert.deepEqual(loaded(input).map(item=>item.value),[content.get(root),content.get(schema)])
    assert.deepEqual(input.tools.map(tool=>tool.name).sort(),['load','load_tool','show'])
    return answer('Catalog read')
  })
  const bytes=buildComposition([main({tools:['load','show']},'Read the Tool documentation')],'main',[],['show'])
  const decoded=importBundle(bytes)
  const b=loadComposition(id=>decoded.memory.get(id),decoded.root,f.catalog,[binding],['model','show'],javascript)
  const {control,history}=await setup(b.bindings)
  try{
    await history.admit(bytes)
    await history.admit(exportBundle(memory,root))
    const entry=b.exports[0]!,id=await control.start(entry.target,'Read catalog',entry.permissions,budget())
    assert.deepEqual(await control.run(id),{status:'completed',content:'Catalog read'})
    assert.equal(control.view(id).calls.some(item=>item.target?.definition.name==='show'),false)
  }finally{await control.close()}
  const plain=importBundle(buildComposition([main({},'No Tool grant')],'main'))
  const denied=loadComposition(id=>plain.memory.get(id),plain.root,f.catalog,[binding],['model'],javascript)
  const reader=denied.bindings.find(item=>'tool' in item && item.tool.definition.name==='load')!
  assert.ok('tool' in reader)
  const result=await reader.tool.execute({from:root},{id:'read',signal:new AbortController().signal})
  assert.equal(result.isError,true)
})

test('the same routine is readable content and independently callable; retained context survives compaction', async () => {
  const f = fixture((input, index) => {
    if (input.instructions.includes('GUIDANCE_original')) return answer('Independent invocation')
    if (index === 0) {
      assert.deepEqual(input.tools.map(tool => tool.name), ['load'])
      assert.deepEqual(loaded(input), [])
      return call({ name: 'load', args: { from: refIn(input) } })
    }
    assert.equal(loaded(input)[0].value.source.instructions, guide().content.split('---\n').at(-1))
    assert.equal(input.turns.length, 0)
    assert.match(offered(input), /^check_[0-9a-f]{32}$/)
    return index === 1 ? call({ name: offered(input), args: 'Task' }) : answer('Done')
  })
  const bytes = buildComposition([main({ compaction: { max_tokens: 1, keep_turns: 0 } }), guide(), check()], 'main', ['guide'])
  const b = bound(bytes, f.catalog), { control, history } = await setup(b.bindings)
  try {
    await history.admit(bytes)
    const entry = b.exports.find(entry => entry.name === 'main')!, id = await control.start(entry.target, 'Task', entry.permissions, { ...limits, steps: 30 })
    assert.deepEqual(await control.run(id), { status: 'completed', content: 'Done' })
    assert.equal(control.executions.filter(execution => execution.parentCallId).length, 1, 'loading the model routine did not invoke it')
    const independent = b.exports.find(entry => entry.name === 'guide')!
    const child = await control.start(independent.target, 'Independent', independent.permissions, limits)
    assert.deepEqual(await control.run(child), { status: 'completed', content: 'Independent invocation' })
    assert.deepEqual(control.view(id).permissions, entry.permissions)
  } finally { await control.close() }
})

test('address possession cannot expose an ungranted interface; instruction text is never executed', async () => {
  let ref = ''
  const f = fixture((input, index) => index === 0 ? call({ name: 'load', args: { from: ref } }) : (() => {
    assert.equal(loaded(input).length, 1)
    assert.deepEqual(input.tools.map(tool => tool.name), ['load'])
    assert.equal((input.turns[0]!.results[0]!.outcome.content as any).address, ref)
    assert.deepEqual(loaded(input)[0].tools, [])
    return answer('Read without authority')
  })())
  const bytes = buildComposition([main({}, 'Read the input address.'), guide(), check()], 'main', ['guide'])
  const decoded = importBundle(bytes)
  ref = exportedReference(readComposition(value => decoded.memory.get(value), decoded.root), 'guide')!
  const b = bound(bytes, f.catalog), { control, history } = await setup(b.bindings)
  try {
    await history.admit(bytes)
    const entry = b.exports.find(entry => entry.name === 'main')!, id = await control.start(entry.target, ref, entry.permissions, limits)
    assert.deepEqual(await control.run(id), { status: 'completed', content: 'Read without authority' })
    assert.equal(control.executions.length, 1)
  } finally { await control.close() }
})

test('release changes the next context while accepted calls finish; retained reads do not leak across executions', async () => {
  const f = fixture((input, index) => {
    if (index === 0) return call({ name: 'load', args: { from: refIn(input) } })
    if (index === 1) return call({ name: 'load', args: { from: refIn(input), retain: false } }, { name: offered(input), args: 'Accepted' })
    // The earlier presentation stays in its historical turn; nothing is presented anew and no interface is offered.
    assert.deepEqual((input.messages ?? []).filter(message => message.id.startsWith('content:')), [])
    assert.deepEqual(input.tools.map(tool => tool.name), ['load'])
    return answer('Unretained')
  })
  const bytes = buildComposition([main(), guide(), check()], 'main'), b = bound(bytes, f.catalog)
  const { control, history } = await setup(b.bindings)
  try {
    await history.admit(bytes)
    for (let i = 0; i < 2; i++) {
      const entry = b.exports[0]!, id = await control.start(entry.target, '', entry.permissions, limits)
      assert.deepEqual(await control.run(id), { status: 'completed', content: 'Unretained' })
    }
    assert.equal(control.executions.filter(execution => execution.parentCallId).length, 1)
  } finally { await control.close() }
})

test('failed append and lost acknowledgement recover retained reads without repeating calls', async () => {
  for (const after of [false, true]) {
    const f = fixture((input, index) => index === 0 ? call({ name: 'load', args: { from: refIn(input) } }) : (() => {
      assert.equal(loaded(input).length, 1)
      assert.ok(offered(input))
      return answer('Recovered')
    })())
    const bytes = buildComposition([main(), guide(), check()], 'main'), b = bound(bytes, f.catalog)
    const store = new FaultStore(), first = await setup(b.bindings, store)
    await first.history.admit(bytes)
    const entry = b.exports[0]!, id = await first.control.start(entry.target, '', entry.permissions, limits)
    await until(first.control, () => first.control.view(id).calls.some(call => call.target?.definition.name === 'load' && call.outcome?.status === 'completed'))
    store.failAt = first.control.revision
    store.after = after
    await assert.rejects(() => until(first.control, () => first.control.view(id).outcome !== null), /Injected/)
    await first.control.close()
    const reopened = await setup(b.bindings, new MemoryStore(await Array.fromAsync(store.read())))
    try {
      assert.deepEqual(await reopened.control.run(id), { status: 'completed', content: 'Recovered' })
      assert.equal(f.requests.length, 2)
      assert.equal(reopened.control.view(id).calls.filter(call => call.target?.definition.name === 'load').length, 1)
    } finally { await reopened.control.close() }
  }
})

test('imported instruction content pins private code across revision, restart and standalone transfer', async t => {
  const f = fixture(input => {
    if (!loaded(input).length) return call({ name: 'load', args: { from: refIn(input) } })
    const name = offered(input)
    if (!input.turns.some(turn => turn.response.calls.some(call => call.name === name))) return call({ name, args: 'Task' })
    return answer(String(input.notifications?.at(-1)?.outcome.content ?? input.turns.findLast(turn => turn.results.length)?.results[0]?.outcome.content))
  })
  const library = (suffix: string) => buildComposition([source('guide', 'Load the checking interface.', { tools: ['check'] }), check(suffix)], null, ['guide'])
  const consumer = (bytes: Uint8Array) => buildComposition([main({}, 'Read these instructions.\n[[imported]]')], 'main', [], [], [{ name: 'imported', bundle: bytes, export: 'guide' }])
  const path = join(directory(t), 'state.sqlite'), options = { load: compositionLoader(f.catalog, ['model'], javascript) }
  const machine = await compose(path, f.catalog.bindings, 4, options)
  const original = consumer(library('original')), root = await machine.prepare(original, ['model'])
  const id = await machine.invoke(root, 'main', 'Task', budget())
  const revision = await machine.prepare(consumer(library('revised')), ['model'])
  await machine.close()
  const reopened = await compose(path, f.catalog.bindings, 4, options)
  try {
    assert.deepEqual(await reopened.run(id), { status: 'completed', content: 'Task original' })
    assert.deepEqual(await reopened.run(await reopened.invoke(revision, 'main', 'Task', budget())), { status: 'completed', content: 'Task revised' })
  } finally { await reopened.close() }
  const receiver = await compose(join(directory(t), 'receiver.sqlite'), f.catalog.bindings, 4, options)
  try {
    const installed = await receiver.prepare(original, ['model'])
    assert.deepEqual(await receiver.run(await receiver.invoke(installed, 'main', 'Task', budget())), { status: 'completed', content: 'Task original' })
  } finally { await receiver.close() }
})

test('superseded fields and denied host dependencies cannot create a usable installation', async t => {
  assert.throws(() => parseSource(main({ skills: ['guide'] }).content), /\$\.skills: unsupported native source field/)
  const f = fixture(() => answer('Unexpected'))
  const external = tool(async () => ({ isError: false, content: 'External' }), 'external')
  const machine = await compose(join(directory(t), 'state.sqlite'), [...f.catalog.bindings, external], 2,
    { load: compositionLoader(f.catalog, ['model', 'external'], javascript) })
  try {
    const bytes = buildComposition([main(), source('guide', 'External instructions', { tools: ['external'] })], 'main', [], ['external'])
    await assert.rejects(machine.prepare(bytes, ['model']), /not granted/)
    assert.equal(machine.installations.length, 0)
    assert.equal(f.requests.length, 0)
  } finally { await machine.close() }
})

test('nested imported reads retain content and reveal only pregranted transitive interfaces', async () => {
  const library = buildComposition([
    source('guide', 'Read the next description.\n[[next]]', { tools: ['load'] }),
    source('next', 'Use the checking interface.', { tools: ['check'] }), check(),
  ], null, ['guide'])
  const f = fixture((input, index) => {
    if (index === 0) return call({ name: 'load', args: { from: refIn(input) } })
    if (index === 1) {
      const description = loaded(input)[0]
      assert.equal(description.tools.length, 1)
      assert.equal(input.tools.some(tool => tool.description === 'Description of check'), false)
      const from = /reference: (sha256:[0-9a-f]{64})/.exec(description.value.source.instructions)![1]!
      return call({ name: description.tools[0].name, args: { from } })
    }
    assert.equal(loaded(input).length, 2)
    return index === 2 ? call({ name: offered(input), args: 'Nested' }) : answer('Done')
  })
  const bytes = buildComposition([main()], 'main', [], [], [{ name: 'guide', bundle: library, export: 'guide' }])
  const b = bound(bytes, f.catalog), { control, history } = await setup(b.bindings)
  try {
    await history.admit(bytes)
    const entry = b.exports[0]!, id = await control.start(entry.target, '', entry.permissions, limits)
    assert.deepEqual(await control.run(id), { status: 'completed', content: 'Done' })
    assert.equal(control.executions.filter(execution => execution.parentCallId).length, 1)
  } finally { await control.close() }
})

test('instruction-only libraries bind host interfaces through the same composition path', async () => {
  let calls = 0
  const echo = tool(async args => { calls++; return { isError: false, content: args as Json } })
  const library = buildComposition([source('guide', 'Use the echo interface.', { tools: ['echo'] })], null, ['guide'], ['echo'])
  const decodedLibrary = importBundle(library)
  assert.equal(readComposition(ref => decodedLibrary.memory.get(ref), decodedLibrary.root).routines.length, 0)
  const f = fixture((input, index) => {
    if (index === 0) return call({ name: 'load', args: { from: refIn(input) } })
    const interfaces = loaded(input)[0].tools
    assert.equal(interfaces.length, 1)
    assert.ok(input.tools.some(tool => tool.name === interfaces[0].name))
    if (index === 1) return call({ name: interfaces[0].name, args: 'Library result' })
    assert.deepEqual(input.turns.at(-1)!.results[0]!.outcome, { status: 'completed', content: 'Library result' })
    return answer('Done')
  })
  const bytes = buildComposition([main()], 'main', [], [], [{ name: 'guide', bundle: library, export: 'guide' }])
  const decoded = importBundle(bytes), read = (ref: string) => decoded.memory.get(ref)
  assert.throws(() => loadComposition(read, decoded.root, f.catalog, [echo], ['model']), /not granted/)
  const b = loadComposition(read, decoded.root, f.catalog, [echo], ['model', 'echo'])
  const { control, history } = await setup(b.bindings)
  try {
    await history.admit(bytes)
    const entry = b.exports[0]!, id = await control.start(entry.target, '', entry.permissions, limits)
    assert.deepEqual(await control.run(id), { status: 'completed', content: 'Done' })
    assert.equal(calls, 1)
    assert.equal(control.executions.length, 1)
  } finally { await control.close() }
})

test('load and a newly disclosed call cannot share a dependent batch', async () => {
  let name = ''
  const f = fixture(input => call({ name: 'load', args: { from: refIn(input) } }, { name, args: 'Too early' }))
  const bytes = buildComposition([main(), guide(), check()], 'main'), b = bound(bytes, f.catalog)
  name = contentToolName(targetOf(b.bindings.find(binding => targetOf(binding).definition.name === 'check')!))
  const { control, history } = await setup(b.bindings)
  try {
    await history.admit(bytes)
    const entry = b.exports[0]!, id = await control.start(entry.target, '', entry.permissions, limits)
    assert.deepEqual(await control.run(id), { status: 'failed', content: 'Model requested a tool that was not offered' })
    assert.equal(control.view(id).calls.length, 1)
  } finally { await control.close() }
})

test('retained addresses survive conversation continuation; explicit composition replacement clears the selection', async () => {
  for (const update of [false, true]) {
    const f = fixture((input, index) => index === 0 ? call({ name: 'load', args: { from: refIn(input) } }) : answer('Ready'))
    const sources = (revised: boolean) => [main({ conversation: true,
      port: { input: true, output: true, limits: { messages: 32, bytes: 16384, pending: 4 } } }),
    source('guide', revised ? 'REVISED' : 'ORIGINAL')]
    const bytes = buildComposition(sources(false), 'main'), b = bound(bytes, f.catalog, false)
    const first = await setup(b.bindings)
    await first.history.admit(bytes)
    const entry = b.exports[0]!, id = await first.control.start(entry.target, undefined, entry.permissions, limits)
    await first.control.send(id, { id: 'first', content: 'Read the reference' })
    await until(first.control, () => f.requests.length === 2 && first.control.view(id).waitingInput)
    await first.control.cancel(id)
    const records = await Array.fromAsync(first.store.read())
    await first.control.close()
    const nextBytes = update ? buildComposition(sources(true), 'main') : bytes
    const nextBindings = update ? bound(nextBytes, f.catalog, false) : b
    const reopened = await setup(nextBindings.bindings, new MemoryStore(records))
    try {
      await reopened.history.admit(nextBytes)
      const next = await reopened.control.resume(id, limits, ...(update ? [nextBindings.exports[0]!.permissions] : []))
      assert.equal(f.requests.length, 2)
      await reopened.control.send(next, { id: 'second', content: 'Continue' })
      await until(reopened.control, () => f.requests.length === 3 && reopened.control.view(next).waitingInput)
      // A replaced composition clears the selection: nothing is presented for the new context. The
      // unchanged composition keeps its retained presentation.
      if (update) assert.deepEqual((f.requests[2]!.messages ?? []).filter(message => message.id.startsWith('content:')), [])
      else assert.equal(loaded(f.requests[2]!).length, 1)
    } finally { await reopened.control.close() }
  }
})
