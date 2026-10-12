import {after, test} from 'node:test'
import assert from 'node:assert/strict'
import {compose} from '../composition/compose.ts'
import {compositionLoader} from '../composition/native.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import {buildComposition} from '../native/build.ts'
import {packageBundle} from '../machine/package.ts'
import {importBundle} from '../machine/memory/bundle.ts'
import {Host} from '../composition/host.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {Api} from '../clients/shared/api.ts'
import {BundleInstaller} from '../clients/app/src/bundle-installer.ts'
import type {Environment} from '../clients/app/src/platform/contracts.ts'
import {tool} from './helpers.ts'
import type {Binding} from '../machine/control/step.ts'
import type {Json} from '../machine/memory/value.ts'
import {buildFile} from '../composition/build.ts'
import {ControlledGeneration} from './fixtures/model-resource.ts'

const code = new JavaScript()
after(() => code.close())
const source = (name: string, tools: string[], body: string) => ({path: name + '.md', content:
  `---\nname: ${name}\ndescription: Connection acceptance witness.\nlanguage: javascript\ntools: ${JSON.stringify(tools)}\n---\n${body}`})
const library = () => buildComposition([source('lookup', ['slot.read'], 'export default (input, tools) => tools["slot.read"](input)')], null, ['lookup'], ['slot.read'])
const application = () => buildComposition([source('main', ['lookup'], 'export default (input, tools) => tools.lookup(input)')], 'main', [], [], [{name: 'lookup', bundle: library(), export: 'lookup'}])
const open = (store: MemoryStore, bindings: Binding[], ceiling = bindings.map(item => item.id)) =>
  compose(store, bindings, 2, {load: compositionLoader(new ModelCatalog([]), ceiling, code)})
const limits = () => ({calls: 12, steps: 24, concurrency: 2, deadline: Date.now() + 10000})

test('absent and empty connection maps preserve predecessor construction exactly', async () => {
  const machine = await open(new MemoryStore(), [tool(async args => ({isError: false, content: args as Json}), 'slot.read')])
  try {
    const first = await machine.prepare(application(), ['slot.read'])
    const original = await machine.value(first), revision = machine.revision
    assert.equal(await machine.prepare(application(), ['slot.read'], {}), first)
    assert.equal(Object.hasOwn(original as object, 'connections'), false)
    assert.equal(machine.revision, revision)
  } finally {await machine.close()}
})

test('one immutable preparation map covers imports, real grants and exact restart targets', async () => {
  let actual = 0, trap = 0
  const personal = tool(async args => {actual++; return {isError: false, content: args as Json}}, 'personal.read')
  const other = tool(async () => {trap++; return {isError: false, content: 'WRONG'}}, 'slot.read')
  const store = new MemoryStore(), machine = await open(store, [personal, other])
  const chosen = {'slot.read': 'personal.read'}
  let prepared: string, records: string[]
  try {
    const pending = machine.prepare(application(), ['personal.read'], chosen)
    chosen['slot.read'] = 'slot.read'
    prepared = await pending
    const accepted = await machine.value(prepared) as any
    assert.deepEqual(accepted.connections, {'slot.read': 'personal.read'})
    assert.deepEqual(accepted.permissions, ['personal.read'])
    assert.ok(accepted.bindings.some((item: any) => item.id === 'personal.read'))
    assert.ok(!accepted.bindings.some((item: any) => item.id === 'slot.read'))
    assert.deepEqual(await machine.run(await machine.invoke(prepared, 'main', 'first', limits())), {status: 'completed', content: 'first'})
    records = await Array.fromAsync(store.read())
  } finally {await machine.close()}
  const reopened = await open(new MemoryStore(records!), [personal, other])
  try {
    assert.equal(reopened.installations.find(item => item.root === prepared!)!.available, true)
    assert.deepEqual(await reopened.run(await reopened.invoke(prepared!, 'main', 'second', limits())), {status: 'completed', content: 'second'})
  } finally {await reopened.close()}
  const unavailable = await open(new MemoryStore(records!), [other], ['personal.read', 'slot.read'])
  try {
    const result = await unavailable.run(await unavailable.invoke(prepared!, 'main', 'missing', limits()))
    assert.notEqual(result.status, 'completed')
  } finally {await unavailable.close()}
  assert.equal(actual, 2); assert.equal(trap, 0)
})

test('mapping rejects ambiguous names and unavailable authority without recording a preparation', async () => {
  const machine = await open(new MemoryStore(), [tool(async args => ({isError: false, content: args as Json}), 'personal.read')])
  try {
    for (const connections of [{unused: 'personal.read'}, {main: 'personal.read'}, {lookup: 'personal.read'},
      {'slot.read': 'lookup'}, {'slot.read': 'personal.read', 'personal.read': 'elsewhere'}, {'slot.read': ''}]) {
      const revision = machine.revision
      await assert.rejects(machine.prepare(application(), ['personal.read'], connections))
      assert.equal(machine.revision, revision)
    }
    await assert.rejects(machine.prepare(application(), ['slot.read'], {'slot.read': 'personal.read'}), /machine grant/)
    await assert.rejects(machine.prepare(application(), [], {'slot.read': 'personal.read'}), /not granted/)
    const pair = buildComposition([source('pair', ['first', 'second'], 'export default async (_, tools) => [await tools.first(null), await tools.second(null)]')], 'pair', [], ['first', 'second'])
    await assert.rejects(machine.prepare(pair, ['personal.read'], {first: 'personal.read', second: 'personal.read'}), /distinct/)
    await assert.rejects(machine.prepare(pair, ['personal.read'], {first: 'second'}), /distinct/)
  } finally {await machine.close()}
})

test('connection snapshots never interpret inherited keys or execute caller accessors', async () => {
  const machine = await open(new MemoryStore(), ['personal.read', 'toString'].map(id => tool(async () => ({isError: false, content: id}), id)))
  try {
    const bytes = buildComposition([source('inspect_keys', ['slot.read', 'toString'], 'export default () => "ready"')], 'inspect_keys', [], ['slot.read', 'toString'])
    const root = await machine.prepare(bytes, ['personal.read', 'toString'], {'slot.read': 'personal.read'})
    assert.deepEqual((await machine.value(root) as any).permissions, ['personal.read', 'toString'])
    let accessed = false
    const unsafe = Object.defineProperty({}, 'slot.read', {enumerable: true, get() {accessed = true; return 'personal.read'}})
    await assert.rejects(machine.prepare(application(), ['personal.read'], unsafe), /accessors/)
    assert.equal(accessed, false)
  } finally {await machine.close()}
})

test('swapping authored dependencies changes captured identity even with the same real Target set', async () => {
  const machine = await open(new MemoryStore(), ['red', 'blue'].map(id => tool(async () => ({isError: false, content: id}), id)))
  try {
    const pair = buildComposition([source('pair', ['first', 'second'], 'export default async (_, tools) => [await tools.first(null), await tools.second(null)]')], 'pair', [], ['first', 'second'])
    const first = await machine.prepare(pair, ['red', 'blue'], {first: 'red', second: 'blue'})
    const second = await machine.prepare(pair, ['red', 'blue'], {first: 'blue', second: 'red'})
    assert.notEqual(first, second)
    assert.deepEqual(await machine.run(await machine.invoke(first, 'pair', null, limits())), {status: 'completed', content: ['red', 'blue']})
    assert.deepEqual(await machine.run(await machine.invoke(second, 'pair', null, limits())), {status: 'completed', content: ['blue', 'red']})
  } finally {await machine.close()}
})

test('HTTP library inspection and preparation agree on authored names and real permissions', async () => {
  const machine = await open(new MemoryStore(), [tool(async args => ({isError: false, content: args as Json}), 'personal.read')])
  const token = 'connections-controlled-token-at-least-32'
  const host = new Host(machine, {token, limits: {calls: 12, steps: 24, concurrency: 2, timeout: 10000}}, new SystemClock())
  const api = new Api({url: await host.listen(), token}, fetch), signal = AbortSignal.timeout(10000)
  try {
    const bytes = packageBundle(library(), {name: 'test/lookup', version: '1'})
    const root = await api.admit(bytes, signal), revision = machine.revision
    const unmapped = await api.inspectBundle(root, signal)
    assert.deepEqual(unmapped.permissions.filter(item => !item.optional).map(item => [item.id, item.available]), [['slot.read', false]])
    const mapped = await api.inspectBundle(root, signal, {'slot.read': 'personal.read'})
    assert.equal(mapped.package.agents, undefined)
    assert.deepEqual(mapped.exports, ['lookup'])
    assert.deepEqual(mapped.requirements, [{name: 'slot.read', binding: 'personal.read'}])
    assert.deepEqual(mapped.permissions.map(item => [item.id, item.available]), [['personal.read', true]])
    assert.equal(machine.revision, revision)
    const prepared = await api.prepare(root, ['personal.read'], signal, {'slot.read': 'personal.read'})
    assert.deepEqual((await machine.value(prepared.root) as any).connections, {'slot.read': 'personal.read'})
    const imported = importBundle(bytes)
    assert.equal(imported.root, root)
  } finally {await host.close(); await machine.close()}
})

test('published callable-library forms retain selected connections and discard obsolete review on change', async () => {
  const machine = await open(new MemoryStore(), ['personal.read', 'work.read'].map(id => tool(async args => ({isError: false, content: args as Json}), id)))
  const bytes = packageBundle(library(), {name: 'test/lookup', version: '1'})
  let captures = 0
  const token = 'connections-controlled-token-at-least-32'
  const host = new Host(machine, {token, limits: {calls: 12, steps: 24, concurrency: 2, timeout: 10000}}, new SystemClock(), [{name: 'configuration',
    read: async () => ({bundles: ['test/lookup@1']}), subscribe: async function* () {},
    send: async input => {assert.deepEqual(input, {action: 'capture', package: 'test/lookup@1'}); captures++; return {root: await machine.admit(bytes), package: 'test/lookup@1'}}}])
  const api = new Api({url: await host.listen(), token}, fetch), values = new Map<string, string>()
  const environment = {identity: () => 'library-proposal', storage: {
    read: async (key: string) => values.get(key) ?? null,
    write: async (key: string, value: string) => {values.set(key, value)},
  }} satisfies Pick<Environment, 'storage' | 'identity' | 'pickBundle'>
  const form = new BundleInstaller(api, environment, machine.id, machine.generation)
  let reopened: BundleInstaller | undefined
  try {
    await form.load(); assert.equal(captures, 0)
    await form.choosePublished('test/lookup@1'); assert.equal(captures, 1)
    assert.equal(form.snapshot().inspection?.permissions[0]?.available, false)
    await form.connection('slot.read', 'personal.read')
    assert.deepEqual(form.snapshot().proposal?.permissions, [])
    await form.permission('personal.read'); await form.review()
    assert.ok(form.snapshot().proposal?.prepared, form.snapshot().error)
    assert.ok(form.snapshot().proposal?.review)
    await form.connection('slot.read', 'work.read')
    assert.deepEqual(form.snapshot().proposal?.permissions, [])
    assert.equal(form.snapshot().proposal?.prepared, undefined); assert.equal(form.snapshot().proposal?.review, undefined)
    form.close()
    reopened = new BundleInstaller(api, environment, machine.id, machine.generation)
    await reopened.load()
    assert.deepEqual(reopened.snapshot().proposal?.connections, {'slot.read': 'work.read'})
    assert.deepEqual(reopened.snapshot().inspection?.permissions.filter(item => !item.optional).map(item => item.id), ['work.read'])
    await reopened.permission('work.read'); await reopened.review(); await reopened.confirm()
    assert.equal(reopened.snapshot().installed, true, reopened.snapshot().error)
    assert.equal(machine.selections.length, 1); assert.equal(machine.executions.length, 0); assert.equal(captures, 1)
    const selected = machine.selections[0]!.preparation!
    assert.deepEqual((await machine.value(selected) as any).connections, {'slot.read': 'work.read'})
  } finally {form.close(); reopened?.close(); await host.close(); await machine.close()}
})

test('the opt-in Recall Assistant builds its imported closure and prepares only explicitly granted concrete connections', async () => {
  const bytes = await buildFile('bundles/recall-assistant/package.yaml', [])
  let dispatches = 0
  const catalog = new ModelCatalog([new ControlledGeneration({connection: 'assistant-model', version: '1', provider: 'controlled', id: 'assistant', operation: 'generation',
    input_modalities: ['text'], output_modalities: ['text'], interaction: 'stream', tools: true, structured_output: true,
    port: {input: false, output: true, limits: {messages: 64, bytes: 1048576, pending: 1}},
    context_length: 100000, max_output_tokens: 10000, settings: {type: 'object', properties: {max_output_tokens: {type: 'integer'}}, additionalProperties: false},
    defaults: {max_output_tokens: 1000}, pricing: null, source: 'Controlled preparation only', observed_at: '2026-10-07'}, {
    definition: {name: 'generate', description: 'Preparation only', input: {}, output: {}}, prepare: input => input as Json,
    async execute() {dispatches++; throw new Error('Preparation must not invoke a model')},
  })])
  const connections = Object.fromEntries(['inspect', 'page', 'update', 'search'].map(operation => ['index.' + operation, 'notes.' + operation]))
  connections['vectors-embedding'] = 'localvectors-embedding'
  const permissions = [...Object.values(connections), "computer.read_text", 'assistant-model']
  const bindings = [...catalog.bindings, ...permissions.filter(id => id !== 'assistant-model')
    .map(id => tool(async () => {dispatches++; throw new Error('Preparation must not invoke a Tool')}, id))]
  const machine = await compose(new MemoryStore(), bindings, 2, {load: compositionLoader(catalog, permissions, code)})
  try {
    const inspected = await machine.inspectBundle(await machine.admit(bytes), connections)
    assert.deepEqual(new Set(inspected.permissions.map(item => item.id)), new Set(permissions))
    assert.deepEqual(inspected.problems, [])
    const root = await machine.prepare(bytes, permissions, connections)
    const prepared = machine.installations.find(item => item.root === root)!
    assert.equal(prepared.available, true)
    assert.deepEqual(prepared.installation.connections, connections)
    assert.equal(prepared.installation.exports.find(entry => entry.name === 'recall_assistant')?.conversation, true)
    assert.equal(machine.selections.length, 0); assert.equal(machine.executions.length, 0); assert.equal(dispatches, 0)
  } finally {await machine.close()}
})
