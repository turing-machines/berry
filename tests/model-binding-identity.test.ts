import {ControlledGeneration} from './fixtures/model-resource.ts'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {type GenerationDescriptor} from '../machine/models/descriptor.ts'
import {address, immutable, type Json} from '../machine/memory/value.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {compose} from '../composition/compose.ts'
import {compositionLoader} from '../composition/native.ts'
import {buildComposition} from '../native/build.ts'
import {Usage} from '../machine/usage.ts'
import {Secrets} from '../machine/secrets.ts'
import {SecretVault} from '../components/secrets/vault.ts'
import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {models} from '../composition/models.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {Resource} from '../machine/resource.ts'
import {Component} from '../machine/component.ts'
import {GenerationResource, ClassificationResource} from '../machine/models/resource.ts'

const descriptor: GenerationDescriptor = {connection: 'local.generate', version: 'fixture', provider: 'local', id: 'fixture',
  operation: 'generation', input_modalities: ['text'], output_modalities: ['text'], interaction: 'request', context_length: 4096,
  tools: false, structured_output: false, max_output_tokens: 128,
  settings: {type: 'object', properties: {max_output_tokens: {type: 'integer'}}, additionalProperties: false},
  defaults: {max_output_tokens: 128}, pricing: [{quantity: 'input_tokens', unit: 'million_tokens', currency: 'USD', amount: '1'}],
  source: 'controlled:original', observed_at: '2026-10-04'}
const limits = () => ({calls: 4, steps: 8, concurrency: 1, deadline: Date.now() + 10000})
const request = buildComposition([{path: 'reply.md', content: '---\nname: reply\ndescription: Reply through the selected resource.\nmodel: {provider: local, id: fixture}\n---\nReply.'}], 'reply')

test('catalog admission requires a concrete resource identity and registers no superseded binding alias', () => {
  const generation = {definition: {name: 'generate', description: 'Identity admission witness'}, prepare: () => null,
    execute: async () => ({isError: false, content: null})}
  for (const identity of [undefined, '', ' ', 1]) {
    assert.throws(() => new ControlledGeneration(descriptor, generation, {identity: identity as never}), /implementation-owned identity/)
  }
  const catalog = new ModelCatalog([new ControlledGeneration(descriptor, generation, {identity: 'local-account-one'})])
  assert.equal(catalog.bindings.length, 1)
  assert.notEqual(catalog.bindings[0]!.version, address(descriptor))
  assert.throws(() => new ModelCatalog([{descriptor, generation, identity: 'old-record'} as never]), /requires a model resource/)
  assert.equal(catalog.bindings[0]!.version, address({model: (({pricing: _pricing, source: _source, observed_at: _observed, ...execution}) => execution)(descriptor),
    connection: 'local-account-one'}), 'The resource migration preserves the existing binding representation')
})

test('restoration pins the original model connection even when a ready alternative becomes preferred', async t => {
  const effects: string[] = [], permissions = [descriptor.connection, 'alternative']
  const resource = (connection: string, identity: string) => new ControlledGeneration({...descriptor, connection}, {
    definition: {name: 'generate', description: 'Controlled retained model'}, prepare: input => immutable(input),
    execute: async () => {
      effects.push(connection)
      return {isError: false, content: {status: 'completed', text: connection, calls: [], continuation: null, usage: null, metadata: null}}
    },
  }, {identity})
  const original = resource(descriptor.connection, 'original-owner'), alternative = resource('alternative', 'other-owner')
  const store = new MemoryStore(), initial = new ModelCatalog([original], [descriptor.connection])
  const seeded = await compose(store, initial.bindings, 1, {load: compositionLoader(initial, permissions)})
  const root = await seeded.prepare(request, permissions), preparation = seeded.installations[0]!.installation
  const records = await Array.fromAsync(store.read())
  await seeded.close()
  const current = new ModelCatalog([alternative, original], ['alternative', descriptor.connection])
  const machine = await compose(new MemoryStore(records), current.bindings, 1, {load: compositionLoader(current, permissions)})
  t.after(() => machine.close())
  assert.equal(current.resolve({provider: descriptor.provider, id: descriptor.id}, {operation: 'generation', tools: false, structured_output: false}).resource, alternative)
  assert.equal(machine.installations[0]!.available, true)
  assert.deepEqual(machine.installations[0]!.installation, preparation)
  const id = await machine.invoke(root, 'reply', 'Original connection', limits())
  assert.deepEqual(await machine.run(id), {status: 'completed', content: descriptor.connection})
  assert.deepEqual(effects, [descriptor.connection])
})

test('model resources pin immutable descriptions and derive their interfaces from the implemented operation', () => {
  const input = structuredClone(descriptor)
  const resource = new ControlledGeneration(input, {definition: {name: 'generate', description: 'Resource witness'},
    prepare: () => null, execute: async () => ({isError: false, content: null})}, {identity: 'account-one'})
  assert.ok(resource instanceof Resource)
  assert.ok(resource instanceof GenerationResource)
  assert.ok(!(resource instanceof Component))
  assert.equal(resource.id, descriptor.connection)
  assert.equal(resource.component, descriptor.provider)
  assert.deepEqual(resource.interfaces, [{name: 'berry.generation', version: 1}])
  assert.ok(Object.isFrozen(resource.interfaces) && Object.isFrozen(resource.interfaces[0]))
  Object.assign(input, {connection: 'replacement', provider: 'replacement', pricing: null})
  assert.deepEqual(resource.descriptor, descriptor)
  assert.throws(() => Object.assign(resource.descriptor, {provider: 'replacement'}), TypeError)
  assert.throws(() => Object.assign(resource, {identity: 'replacement'}), TypeError)
  assert.throws(() => new ControlledGeneration({...descriptor, operation: 'classification'} as never, resource), /descriptor|resource/)
  const owner = new OpenRouterComponent()
  const classification = owner.describe().models.find(item => item.operation === 'classification')!
  const classifier = owner.connect(classification, 'controlled-key', async () => {throw new Error('Construction must not dispatch')}, new SystemClock())!
  assert.ok(classifier instanceof ClassificationResource)
  assert.deepEqual(classifier.interfaces, [{name: 'berry.classification', version: 1}])
  assert.equal(classifier.component, owner.id)
})

test('price observations preserve prepared execution across reopen; a changed resource identity records new work under its own binding', async t => {
  let calls = 0, store = new MemoryStore()
  const open = async (current: GenerationDescriptor, identity = 'local-account-one') => {
    let catalog: ModelCatalog, usage: Usage
    const load: ReturnType<typeof compositionLoader> = (...args) => compositionLoader(catalog, ['local.generate'])(...args)
    load.describe = (...args) => compositionLoader(catalog, ['local.generate']).describe!(...args)
    load.inspect = (...args) => compositionLoader(catalog, ['local.generate']).inspect(...args)
    const machine = await compose(store, machine => {
      usage = new Usage(machine.state!, machine.revision)
      catalog = new ModelCatalog([new ControlledGeneration(current, {
        definition: {name: 'generate', description: 'Controlled finite model'}, prepare: input => immutable(input),
        execute: async () => {calls++; return {isError: false, content: {status: 'completed', text: 'Observed reply', calls: [],
          continuation: null, metadata: null, usage: {input_tokens: 1000000, output_tokens: 0}}}}}, {identity: identity}),
      ], [], usage)
      return catalog.bindings
    }, 1, {load})
    return {machine, catalog: catalog!, usage: usage!}
  }
  let owner = await open(descriptor)
  t.after(() => owner.machine.close())
  const root = await owner.machine.prepare(request, ['local.generate'])
  await owner.machine.selectInstallation('reply', 0, root)
  const first = await owner.machine.invoke(root, 'reply', null, limits())
  assert.deepEqual(await owner.machine.run(first), {status: 'completed', content: 'Observed reply'})
  const original = await owner.machine.details(first)
  const firstCall = original.calls[0]!.id
  const receipt = (await owner.machine.state!.get('model-usage', address(firstCall))).value
  assert.deepEqual((receipt as {pricing: Json}).pricing, {rates: descriptor.pricing, source: descriptor.source, observed_at: descriptor.observed_at})
  const selected = owner.machine.selections
  const reopen = async (current: GenerationDescriptor, identity?: string) => {
    const records = await Array.fromAsync(store.read())
    await owner.machine.close()
    store = new MemoryStore(records)
    owner = await open(current, identity)
  }
  const refreshed = {...descriptor, pricing: [{...descriptor.pricing![0]!, amount: '2'}], source: 'controlled:refresh', observed_at: '2026-10-05'}
  await reopen(refreshed)
  assert.deepEqual(owner.machine.selections, selected)
  assert.equal(owner.machine.installations.find(item => item.root === root)?.available, true)
  assert.deepEqual(await owner.machine.outcome(owner.machine.inspect(first).outcome!), original.outcome)
  assert.deepEqual((await owner.machine.state!.get('model-usage', address(firstCall))).value, receipt)
  const second = await owner.machine.invoke(root, 'reply', null, limits())
  assert.equal((await owner.machine.run(second)).status, 'completed')
  assert.equal((await owner.usage.read() as {usd: string}).usd, '3')
  await reopen(refreshed, 'local-account-two')
  // Model connections are bound by connection ID (42d9467b): a changed resource
  // identity keeps the preparation. New work is recorded against the current
  // binding; accepted calls, outcomes and receipts keep the original identity.
  assert.equal(owner.machine.installations.find(item => item.root === root)?.available, true)
  assert.deepEqual(owner.machine.selections, selected)
  assert.deepEqual(await owner.machine.outcome(owner.machine.inspect(first).outcome!), original.outcome)
  assert.deepEqual((await owner.machine.state!.get('model-usage', address(firstCall))).value, receipt)
  const third = await owner.machine.invoke(root, 'reply', null, limits())
  assert.equal((await owner.machine.run(third)).status, 'completed')
  const recorded = original.calls[0]!.target!, renewed = (await owner.machine.details(third)).calls[0]!.target!
  assert.equal(renewed.id, recorded.id)
  assert.notEqual(renewed.version, recorded.version, 'The changed identity is recorded as a different binding')
  assert.deepEqual((await owner.machine.details(first)).calls[0]!.target, recorded)
  assert.equal(calls, 3)
})

test('custody observations are atomic, stable across unrelated changes and fenced before dispatch or recovery', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-model-identity-'))
  const machine = await compose(new MemoryStore(), [], 1), vault = new SecretVault('vault', join(directory, 'vault'))
  const secrets = new Secrets(machine.state!, vault.storeIdentity), clock = new SystemClock()
  secrets.admit('vault', 'Controlled vault', vault)
  t.after(async () => {await machine.close(); vault.close(); await rm(directory, {recursive: true, force: true})})
  const reference = {store: 'vault', identity: vault.storeIdentity, item: 'key'}
  const value = 'controlled-private-key'
  await secrets.create('key', reference, (await vault.inspect()).revision, {value, uses: ['model:router'], hint: ''})
  const record = {id: 'router', version: 1, selection: {package: OpenRouterComponent.package, enabled: true, dependencies: {}, configuration: {secret: 'key'}}}
  const host = {clock, environment: {}, secrets: secrets.consumer(record)}
  const firstUse = await host.secrets.use('key', 'model:router')
  await secrets.create('unrelated', {...reference, item: 'unrelated'}, (await vault.inspect()).revision,
    {value: 'unrelated-private-value', uses: ['process'], hint: ''})
  await secrets.rename('key', 'renamed')
  assert.deepEqual(await host.secrets.use('key', 'model:router'), firstUse)
  const owner = new OpenRouterComponent(host, record)
  await owner.start()
  t.after(() => owner.close())
  let dispatches = 0
  const send: typeof fetch = async () => {dispatches++; return Response.json({choices: [{finish_reason: 'stop', message: {role: 'assistant', content: 'Reply'}}],
    usage: {prompt_tokens: 1, completion_tokens: 1}})}
  const usage = new Usage(machine.state!, machine.revision)
  const catalog = models([owner], {}, send, ['router-haiku'], usage)
  const selected = catalog.resolve({provider: 'router', id: 'anthropic/claude-haiku-4.5'}, {operation: 'generation', tools: false, structured_output: false})
  const args = selected.generation.prepare({instructions: 'Reply.', tools: [], turns: []}, selected.settings)
  const call = (id: string) => ({id, signal: AbortSignal.timeout(10000)})
  assert.equal((await selected.generation.execute(args, call('before'))).isError, false)
  const charged = await usage.read()
  await secrets.change('key', (await vault.inspect()).revision, {value: value + '-rotated', uses: ['model:router'], hint: ''})
  const refused = await selected.generation.execute(args, call('after'))
  assert.equal(refused.isError, true)
  assert.match(JSON.stringify(refused.content), /No model request was dispatched/)
  assert.equal(dispatches, 1)
  assert.deepEqual(await usage.read(), charged, 'Refusal precedes the single dispatch receipt')
  assert.equal(await selected.generation.recover!(args, call('lost')), undefined, 'Lack of current authority cannot erase earlier uncertainty')
  const replacement = new OpenRouterComponent(host, record)
  await replacement.start()
  t.after(() => replacement.close())
  const changed = models([replacement], {}, send, ['router-haiku'])
  assert.notEqual(changed.bindings[0]!.version, catalog.bindings[0]!.version)
  assert.ok(!JSON.stringify(catalog.bindings[0]).includes(value))
  assert.ok(!Buffer.from(await machine.export()).includes(Buffer.from(value)))
  await secrets.change('key', (await vault.inspect()).revision, {value: value + '-rotated', uses: ['process'], hint: ''})
  const current = changed.resolve({provider: 'router', id: 'anthropic/claude-haiku-4.5'}, {operation: 'generation', tools: false, structured_output: false})
  assert.equal((await current.generation.execute(args, call('revoked'))).isError, true)
  assert.equal(dispatches, 1)
})

test('unknown authorization during recovery preserves uncertainty and never invokes a foreign owner', async () => {
  let allowed = true, recovered = 0
  const catalog = new ModelCatalog([new ControlledGeneration(descriptor, {definition: {name: 'generate', description: 'Recovery witness'}, prepare: () => null,
      execute: async () => {throw new Error('Lost acknowledgement')},
      recover: async () => {recovered++; return {isError: false, content: 'Observed original result'}}}, {identity: 'original-resource', authorize: async () => {if (!allowed) throw new Error('Unavailable')}})])
  const model = catalog.resolve({provider: 'local', id: 'fixture'}, {operation: 'generation', tools: false, structured_output: false})
  const call = {id: 'unknown-call', signal: AbortSignal.timeout(1000)}
  allowed = false
  assert.equal(await model.generation.recover!(null, call), undefined)
  assert.equal(recovered, 0)
  allowed = true
  assert.deepEqual(await model.generation.recover!(null, call), {isError: false, content: 'Observed original result'})
  assert.equal(recovered, 1)
})
