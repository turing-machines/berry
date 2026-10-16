import {test} from 'node:test'
import {Resource} from '../machine/resource.ts'
import {GenerationResource} from '../machine/models/resource.ts'
import assert from 'node:assert/strict'
import {mkdtemp, writeFile, readFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {stringify} from 'yaml'
import {AnthropicComponent} from '../components/anthropic/component.ts'
import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {HostComponents} from '../composition/components.ts'
import {buildAssembly, openAssembly} from '../composition/assembly.ts'
import {models} from '../composition/models.ts'
import {modelBindingVersion} from '../machine/models/resource.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {buildDirectory} from '../adapters/workspace/directory.ts'
import {exportBundle, importBundle} from '../machine/memory/bundle.ts'
import {reference} from '../machine/memory/memory.ts'
import {type Json} from '../machine/memory/value.ts'
import {packageBundle} from '../machine/package.ts'
import type {ComponentSnapshot} from '../machine/components.ts'
import {buildComposition} from '../native/build.ts'

const noNetwork: typeof fetch = async () => {throw new Error('Unexpected network')}
const limits = {calls: 8, steps: 16, concurrency: 1, timeout: 10000}
const invocation = () => ({calls: 8, steps: 16, concurrency: 1, deadline: Date.now() + 10000})

test('configured provider instances namespace models and dispatch with their own credentials', async () => {
  for (const Type of [AnthropicComponent, OpenRouterComponent]) {
    const instances = ['personal', 'work'].map(id => new Type(undefined, {id, version: 1,
      selection: {package: Type.package, enabled: true, dependencies: {}, configuration: {}}}))
    const requested: string[] = []
    const catalog = models(instances, {personal: 'personal-key', work: 'work-key'}, async (_url, init) => {
      const headers = new Headers(init?.headers)
      requested.push(headers.get('x-api-key') ?? headers.get('authorization') ?? '')
      return Type === AnthropicComponent
        ? Response.json({id: 'fixture', type: 'message', role: 'assistant', model: 'claude-haiku-4-5-20251001',
          content: [{type: 'text', text: 'Account reply'}], stop_reason: 'end_turn', stop_sequence: null, usage: {input_tokens: 1, output_tokens: 1}})
        : Response.json({choices: [{finish_reason: 'stop', message: {role: 'assistant', content: 'Account reply'}}]})
    })
    assert.equal(new Set(catalog.bindings.map(binding => binding.id)).size, catalog.bindings.length)
    for (const owner of instances) {
      assert.ok(owner.describe().models.every(model => model.provider === owner.id && model.connection.startsWith(owner.id + '-')))
      const descriptor = owner.describe().models.find(model => model.connection === owner.id + '-haiku')!
      const selected = catalog.resolve({provider: owner.id, id: descriptor.id}, {operation: 'generation', tools: false, structured_output: false}, new Set([descriptor.connection]))
      assert.ok(selected.resource instanceof Resource && selected.resource instanceof GenerationResource)
      assert.equal(selected.resource.component, owner.id)
      assert.equal(selected.resource.id, descriptor.connection)
      const result = await selected.generation.execute(selected.generation.prepare({instructions: 'Reply.', tools: [], turns: []}, selected.settings),
        {id: owner.id, signal: AbortSignal.timeout(5000)})
      assert.equal(result.isError, false)
      assert.throws(() => instances[0]!.connect({...descriptor, provider: 'foreign'}, 'fixture', noNetwork, new SystemClock()), /another provider/)
    }
    assert.equal(requested.length, 2)
    assert.ok(requested[0]!.endsWith('personal-key'))
    assert.ok(requested[1]!.endsWith('work-key'))
  }
})

test('an independently acquired provider supplies two agents without a central model declaration and survives replacement/removal', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-provider-package-'))
  const declaration = join(directory, 'machine.yaml')
  await writeFile(declaration, stringify({packages: {}, capabilities: [], entry: null, permissions: ['local.reply'], limits}))
  const bytes = await buildAssembly(declaration)
  let store = new MemoryStore()
  const open = async (source = bytes) => {
    const host = await new HostComponents(undefined, undefined, {packages: [], capabilities: []}).open()
    try {return {...await openAssembly(store, source, host, {}, noNetwork, host.code), host}}
    catch (error) {await host.close(); throw error}
  }
  let owner = await open()
  t.after(async () => {await owner.host.close(); await owner.machine.close(); await rm(directory, {recursive: true, force: true})})
  const reopen = async (source = bytes) => {
    const records = await Array.fromAsync(store.read())
    await owner.host.close(); await owner.machine.close()
    store = new MemoryStore(records)
    owner = await open(source)
  }
  const admin = () => owner.host.channels(owner.machine).find(resource => resource.name === 'components')!
  const signal = () => AbortSignal.timeout(10000)
  const release = async (revision: string) => {
    const descriptor = {connection: 'local.reply', version: revision, provider: 'local', id: 'reply', operation: 'generation',
      input_modalities: ['text'], output_modalities: ['text'], interaction: 'request', context_length: 8192,
      max_output_tokens: 1024, tools: false, structured_output: false,
      settings: {type: 'object', properties: {max_output_tokens: {type: 'integer', minimum: 1, maximum: 1024}}, additionalProperties: false}, defaults: {max_output_tokens: 1024}, pricing: null,
      source: 'fixture:independent-local-provider', observed_at: '2026-10-04'}
    const source = `import {ModelProviderComponent, GenerationResource} from './berry-sdk.mjs';
export default class LocalModels extends ModelProviderComponent {
  constructor(host, record) {super(record.id);}
  describe() {return {models: [${JSON.stringify(descriptor)}], preference: ['local.reply']};}
  connect(descriptor) {
    return new class extends GenerationResource {
      definition = {name: 'generate', description: 'Controlled independent model'};
      constructor() {super(descriptor, {identity: 'local-fixture-resource'});}
      prepare(input) {return {instructions: input.instructions};}
      async execute() {return {isError: false, content: {status: 'completed', text: 'Reply ${revision}', calls: [], continuation: null, usage: null, metadata: null}};}
    }();
  }
}`
    const program = buildDirectory({type: 'directory', children: [{name: 'entry.mjs', value: {type: 'file', executable: false, blob: Buffer.from(source).toString('base64')}}]})
    const content = importBundle(program)
    const module = content.memory.put({implementation: 'host-module-v1', program: reference(content.root), entry: 'entry.mjs', dependencies: [], capabilities: [],
      presentation: {name: 'Independent Local Models', description: 'An independently distributed model provider.', publisher: 'Independent Vendor', version: revision, family: 'model-provider'}})
    const packaged = packageBundle(exportBundle(content.memory, module), {name: 'independent/local-models', version: revision})
    const file = join(directory, revision + '.bundle')
    await writeFile(file, packaged)
    return await admin().send({action: 'acquire', source: file, integrity: 'sha256:' + createHash('sha256').update(packaged).digest('hex')}, signal()) as {package: {id: string; revision: string}}
  }
  const first = await release('one')
  assert.equal(owner.assembly.catalog.bindings.length, 0, 'Acquisition does not activate code')
  await admin().send({id: 'local', version: 0, selection: {package: first.package.id, revision: first.package.revision, enabled: true, trusted: true}}, signal())
  await reopen()
  assert.equal(owner.assembly.catalog.bindings.length, 1, JSON.stringify((await admin().read(signal()) as ComponentSnapshot).activation))
  assert.ok(owner.machine.targets.some(target => target.id === 'local.reply'))
  const roots: string[] = [], executions: string[] = []
  for (const name of ['first_agent', 'second_agent']) {
    const bundle = buildComposition([{path: name + '.md', content: '---\nname: ' + name + '\ndescription: Independent provider consumer.\nmodel: {select: {operation: generation}}\n---\nReply to the request.'}], name)
    await assert.rejects(owner.machine.prepare(bundle, []), /permissions|granted/)
    const root = await owner.machine.prepare(bundle, ['local.reply'])
    await owner.machine.selectInstallation(name, 0, root)
    const id = await owner.machine.invoke(root, name, 'Controlled request', invocation())
    assert.deepEqual(await owner.machine.run(id), {status: 'completed', content: 'Reply one'})
    roots.push(root); executions.push(id)
  }
  await reopen()
  assert.ok(roots.every(root => owner.machine.installations.find(item => item.root === root)?.available))
  const second = await release('two')
  let record = (await admin().read(signal()) as ComponentSnapshot).selections.find(item => item.id === 'local')!
  await admin().send({id: 'local', version: record.version, selection: {package: second.package.id, revision: second.package.revision, enabled: true, trusted: true}}, signal())
  await reopen()
  // A model connection is bound by its ID: the replaced provider serves the same
  // preparations, and accepted work keeps its original outcome.
  assert.ok(roots.every(root => owner.machine.installations.find(item => item.root === root)?.available))
  for (const id of executions) assert.deepEqual(await owner.machine.outcome(owner.machine.inspect(id).outcome!), {status: 'completed', content: 'Reply one'})
  const renewed = await owner.machine.invoke(roots[0]!, 'first_agent', 'Controlled request', invocation())
  assert.deepEqual(await owner.machine.run(renewed), {status: 'completed', content: 'Reply two'})
  record = (await admin().read(signal()) as ComponentSnapshot).selections.find(item => item.id === 'local')!
  await admin().send({id: 'local', version: record.version, selection: null}, signal())
  await reopen()
  assert.equal(owner.assembly.catalog.bindings.length, 0)
  assert.deepEqual(owner.machine.selections.map(item => item.preparation), roots)
  for (const id of executions) assert.deepEqual(await owner.machine.outcome(owner.machine.inspect(id).outcome!), {status: 'completed', content: 'Reply one'})
})

test('retained assembly model snapshots preserve exact bindings while installed components supply the catalog', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-provider-history-')), path = join(directory, 'machine.yaml')
  await writeFile(path, stringify({packages: {"berry/openrouter": {version: "2"}}, capabilities: [], entry: null, permissions: ['openrouter-haiku'], limits}))
  const current = await buildAssembly(path), captured = importBundle(current)
  const original = JSON.parse(await readFile(new URL('./fixtures/model-catalog-before-components.json', import.meta.url), 'utf8'))
  const root = captured.memory.put({...captured.memory.get(captured.root) as Record<string, Json>, models: reference(captured.memory.put(original))})
  const historical = exportBundle(captured.memory, root)
  let store = new MemoryStore(), host = await new HostComponents(undefined, undefined, {packages: [], capabilities: []}).open()
  let opened = await openAssembly(store, historical, host, {openrouter: 'fixture-no-inference'}, noNetwork)
  t.after(async () => {await host.close(); await opened.machine.close(); await rm(directory, {recursive: true, force: true})})
  const originalVersion = modelBindingVersion(opened.assembly.catalog.resolve({provider: 'openrouter', id: original.models[0].id},
    {operation: 'generation', tools: false, structured_output: false}, new Set(['openrouter-haiku'])))
  assert.equal(opened.machine.targets.find(target => target.id === 'openrouter-haiku')!.version, originalVersion)
  const bundle = buildComposition([{path: 'agent.md', content: '---\nname: agent\ndescription: Retain an accepted provider binding.\nmodel: {select: {operation: generation}}\n---\nReply.'}], 'agent')
  const prepared = await opened.machine.prepare(bundle, ['openrouter-haiku'])
  await opened.machine.selectInstallation('agent', 0, prepared)
  const selected = opened.machine.selections[0]!
  const records = await Array.fromAsync(store.read())
  await host.close(); await opened.machine.close()
  store = new MemoryStore(records)
  host = await new HostComponents(undefined, undefined, {packages: [], capabilities: []}).open()
  opened = await openAssembly(store, current, host, {openrouter: 'fixture-no-inference'}, noNetwork)
  assert.deepEqual(opened.machine.selections[0], selected)
  assert.equal(opened.machine.installations.find(item => item.root === prepared)?.available, true)
  assert.equal(opened.machine.targets.find(target => target.id === 'openrouter-haiku')!.version, originalVersion)
  assert.deepEqual((await opened.machine.state!.get('machine.configuration', 'source')).value, reference(root))
  assert.deepEqual(Buffer.from(await opened.machine.export(root)), Buffer.from(historical))
  assert.ok(opened.assembly.catalog.bindings.length > original.models.length, 'The retained table is evidence, not a second resource registry')
})
