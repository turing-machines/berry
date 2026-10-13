import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {mkdtemp, mkdir, writeFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {stringify} from 'yaml'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {History} from '../machine/history/history.ts'
import {State} from '../machine/history/state.ts'
import {Usage} from '../machine/usage.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {TranscriptionResource, modelBindingVersion} from '../machine/models/resource.ts'
import {readModelDescriptor, type GenerationDescriptor} from '../machine/models/descriptor.ts'
import type {TranscriptionInput} from '../machine/models/transcription.ts'
import type {GenerationInput, GenerationResult} from '../machine/models/generation.ts'
import {ModelConstraintError} from '../machine/models/constraints.ts'
import {ModelServerClient} from '../components/model-server/client.ts'
import {modelServerPackage} from '../components/model-server/package.ts'
import {ModelServerTranscription} from '../components/model-server/transcription.ts'
import {ModelProviderComponent} from '../components/models/provider.ts'
import {ControlledGeneration} from './fixtures/model-resource.ts'
import {setup, limits} from './helpers.ts'
import {HostComponents} from '../composition/components.ts'
import {assemblyConfiguration, buildAssembly, openAssembly} from '../composition/assembly.ts'
import {Memory} from '../machine/memory/memory.ts'
import {exportBundle} from '../machine/memory/bundle.ts'
import {packageBundle} from '../machine/package.ts'
import {buildComposition} from '../native/build.ts'
import {SecretVault} from './fixtures/secrets.ts'
import type {ComponentSnapshot} from '../machine/components.ts'
import type {SecretsSnapshot} from '../machine/secrets.ts'
import {TestComponent} from './fixtures/component.ts'
import type {ComponentContribution} from '../components/contracts.ts'
import type {ComponentProfile} from '../components/profile.ts'

const pcm16 = Buffer.alloc(640).toString('base64')
const call = (id: string) => ({id, signal: AbortSignal.timeout(10000)})
const descriptor = {connection: 'independent.audio', provider: 'independent', id: 'speech', version: 'one', operation: 'transcription' as const,
  input_modalities: ['audio'], output_modalities: ['text'], interaction: 'request' as const,
  audio: {encoding: 'pcm_s16le', sample_rate: 16000, channels: 1, max_samples: 240000},
  settings: {type: 'object' as const, properties: {}, additionalProperties: false}, defaults: {}, pricing: null,
  source: 'Controlled independent implementation', observed_at: '2026-10-05'}

class IndependentTranscription extends TranscriptionResource {
  requests = 0
  missing = false
  readonly definition = {name: this.id, description: 'Controlled independent transcription',
    input: {type: 'object' as const, properties: {pcm16: {type: 'string' as const}}, required: ['pcm16'], additionalProperties: false}}
  constructor(component = 'independent', capability = 'audio') {
    super({...descriptor, connection: component + '.' + capability, provider: component}, {identity: component + ':' + capability + ':audio-scope'})
  }
  prepare(input: TranscriptionInput) {
    if (input.pcm16 !== pcm16) throw new ModelConstraintError({error: {type: 'invalid_audio', message: 'Use the controlled segment'}})
    return input
  }
  async execute() {
    this.requests++
    if (this.missing) throw new Error('Response lost after dispatch')
    return {isError: false, content: {model: 'speech', revision: 'one', samples: 320, text: 'Independent transcript', usage: {audioSeconds: 0.02}}}
  }
}

test('model admission captures exact validated owners and rejects undeclared models and callable collisions', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-model-admission-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const original = new IndependentTranscription('accepted'), foreign = new IndependentTranscription('other'),
    undeclared = new IndependentTranscription('undeclared'), collision = new IndependentTranscription('collision')
  let acceptedReads = 0, lateReads = 0
  const closed: string[] = [], cases = [
    {id: 'accepted', targets: [original.id], bindings: [], resources: () => ++acceptedReads === 1 ? [original] : [foreign]},
    {id: 'late', targets: [], bindings: [], resources: () => ++lateReads === 1 ? [] : [foreign]},
    {id: 'foreign', targets: [foreign.id], bindings: [], resources: () => [foreign]},
    {id: 'undeclared', targets: [], bindings: [], resources: () => [undeclared]},
    {id: 'collision', targets: [collision.id], bindings: [{id: collision.id, version: 'one', tool: {
      definition: {name: collision.id, description: 'Conflicting ordinary callable'}, execute: async () => ({isError: false, content: null}),
    }}], resources: () => [collision]},
  ]
  const declaration = join(directory, 'assembly.yaml')
  await writeFile(declaration, stringify({packages: Object.fromEntries(cases.map(({id}) => [id, {version: '1'}])), entry: null,
    permissions: [original.id, foreign.id, undeclared.id, collision.id], limits: {calls: 4, steps: 8, concurrency: 1, timeout: 10000}}))
  const bytes = await buildAssembly(declaration)
  const host = await new HostComponents(undefined, undefined, assemblyConfiguration(bytes), cases.map(item => ({targets: item.targets,
    component: new TestComponent<ComponentContribution, []>(item.id, [], () => ({value: {bind: () => ({value: {
      bindings: item.bindings, get resources() {return item.resources()},
    }, close: async () => {closed.push(item.id)}})}})),
  }))).open()
  const {machine, assembly} = await openAssembly(new MemoryStore(), bytes, host, {}, async () => {throw new Error('Unexpected network')}, host.code)
  t.after(async () => {await host.close(); await machine.close()})
  assert.deepEqual(host.admittedModels(machine), [original])
  assert.deepEqual(assembly.catalog.bindings.map(binding => binding.id), [original.id])
  const catalogResource = assembly.catalog.resolve({provider: 'accepted', id: 'speech'}, {operation: 'transcription'}).resource
  assert.equal(catalogResource, original)
  const observation = await host.channels(machine).find(channel => channel.name === 'components')!.read(call('observe').signal) as ComponentSnapshot
  const observed = (id: string) => observation.activation.bindings.find(item => item.id === id)!
  assert.match(observed('accepted').resourceError!, /supplied resource/)
  assert.deepEqual(observed('accepted').capabilities, [original.id])
  assert.match(observed('late').resourceError!, /supplied resource/)
  assert.equal(observed('late').status, 'ready', 'A later invalid observation cannot publish a model or rewrite admitted bindings')
  assert.match(observed('foreign').reason!, /supplied resource/)
  assert.match(observed('undeclared').reason!, /Undeclared component model/)
  assert.match(observed('collision').reason!, /capability name is already owned/)
  assert.deepEqual(closed, ['foreign', 'undeclared', 'collision'])
  assert.deepEqual(host.admittedModels(machine), [original], 'Reading observations cannot switch the catalog to a replacement object')
  const bound = assembly.catalog.bindings[0]!
  assert.ok('tool' in bound)
  assert.equal((await bound.tool.execute({pcm16}, call('original-model'))).isError, false)
  assert.deepEqual([original.requests, foreign.requests, undeclared.requests, collision.requests], [1, 0, 0, 0])
  assert.ok(!machine.targets.some(target => [foreign.id, undeclared.id, collision.id].includes(target.id)))
})

test('a profile exports only its captured declared value while extra model resources remain observations', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-profile-model-admission-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const declared = new IndependentTranscription('speech', 'audio'), hidden = new IndependentTranscription('speech', 'hidden'),
    replacement = new IndependentTranscription('other', 'audio')
  let valueReads = 0, closed = 0
  const profile: ComponentProfile = {id: 'fixture.model-admission', validate() {}, bind(scope) {
    if (scope.id === 'audio') return {get value() {return ++valueReads === 1 ? declared : replacement}, close: async () => {closed++}}
    return {value: {id: scope.component + '.' + scope.id, version: 'one', tool: {
      definition: {name: scope.component + '.' + scope.id, description: 'Declared ordinary profile callable'},
      execute: async () => ({isError: false, content: 'Declared result'}),
    }}, resources: [hidden], close: async () => {closed++}}
  }}
  const declaration = join(directory, 'assembly.yaml')
  await writeFile(declaration, stringify({packages: {}, entry: null, permissions: [declared.id, hidden.id],
    limits: {calls: 4, steps: 8, concurrency: 1, timeout: 10000}}))
  const bytes = await buildAssembly(declaration)
  let storage = new MemoryStore()
  const open = async () => {
    const host = await new HostComponents(undefined, undefined, assemblyConfiguration(bytes), [], [profile]).open()
    return {host, ...await openAssembly(storage, bytes, host, {}, async () => {throw new Error('Unexpected network')}, host.code)}
  }
  let owner = await open()
  t.after(async () => {await owner.host.close(); await owner.machine.close()})
  const memory = new Memory(), root = memory.put({implementation: 'component-v1', dependencies: [], services: {},
    capabilities: {read: {profile: profile.id, definition: null}, audio: {profile: profile.id, definition: null}}})
  const bundle = packageBundle(exportBundle(memory, root), {name: 'fixture/model-admission', version: 'one'}), source = join(directory, 'component.bundle')
  await writeFile(source, bundle)
  const admin = owner.host.channels(owner.machine).find(channel => channel.name === 'components')!
  const acquired = await admin.send({action: 'acquire', source, integrity: 'sha256:' + createHash('sha256').update(bundle).digest('hex')}, call('acquire').signal) as {package: {id: string; revision: string}}
  await admin.send({id: 'speech', version: 0, selection: {package: acquired.package.id, revision: acquired.package.revision, enabled: true}}, call('select').signal)
  const records = await Array.fromAsync(storage.read())
  await owner.host.close(); await owner.machine.close(); storage = new MemoryStore(records); owner = await open()
  assert.deepEqual(owner.host.admittedModels(owner.machine), [declared])
  assert.deepEqual(owner.assembly.catalog.bindings.map(binding => binding.id), [declared.id])
  const observed = (await owner.host.channels(owner.machine).find(channel => channel.name === 'components')!.read(call('observe').signal) as ComponentSnapshot)
    .activation.bindings.find(item => item.id === 'speech')!
  assert.equal(observed.status, 'ready', observed.reason)
  assert.deepEqual(observed.resources!.map(resource => resource.id), [declared.id, hidden.id])
  assert.deepEqual(observed.capabilities, ['speech.read', declared.id])
  assert.equal(valueReads, 1, 'Admission and later observations use the original profile value, never a second getter result')
  assert.ok(!owner.machine.targets.some(target => target.id === hidden.id || target.id === replacement.id))
  const bound = owner.assembly.catalog.bindings[0]!
  assert.ok('tool' in bound)
  assert.equal((await bound.tool.execute({pcm16}, call('declared-model'))).isError, false)
  assert.deepEqual([declared.requests, hidden.requests, replacement.requests], [1, 0, 0])
  await owner.host.close()
  assert.equal(closed, 2, 'The package still owns both profile lifetimes')
})

test('finite transcription shares catalog selection and Usage without requiring token or context fields', async t => {
  const history = await History.open(new MemoryStore(), () => 'transcription'), usage = new Usage(new State(history), history.revision, '1')
  t.after(() => history.close())
  const resource = new IndependentTranscription(), catalog = new ModelCatalog([resource], [], usage)
  const bound = catalog.bindings[0]!
  assert.ok('tool' in bound)
  const selected = catalog.resolve({select: {operation: 'transcription', input_modalities: ['audio']}}, {operation: 'transcription'})
  assert.equal(selected.resource, resource)
  assert.equal(selected.descriptor, resource.descriptor)
  assert.equal('context_length' in selected.descriptor, false)
  assert.throws(() => catalog.resolve({provider: 'independent', id: 'speech'}, {tools: false, structured_output: false}), /No configured model/)
  assert.throws(() => readModelDescriptor({...descriptor, context_length: 1}), /Invalid model descriptor/)
  assert.throws(() => readModelDescriptor({...descriptor, interaction: 'stream'}), /Finite transcription/)
  assert.throws(() => readModelDescriptor({...descriptor, audio: {...descriptor.audio, sample_rate: 0}}), /Finite transcription/)
  assert.equal((await bound.tool.execute({pcm16: 'invalid'}, call('refused'))).isError, true)
  assert.equal(resource.requests, 0)
  assert.equal((await usage.read() as {completed: number; unknown: number}).unknown, 0)
  assert.equal((await bound.tool.execute({pcm16}, call('accepted'))).isError, false)
  assert.equal(resource.requests, 1)
  const observed = await usage.read() as {completed: number; unpriced: number; unknown: number; usd: string}
  assert.equal(observed.completed, 1); assert.equal(observed.unpriced, 1); assert.equal(observed.unknown, 1)
  assert.equal((await bound.tool.execute({pcm16}, call('threshold'))).isError, true)
  assert.equal(resource.requests, 1, 'Unknown audio price stops an explicit estimate threshold; it is never assumed free')
  assert.equal(bound.tool.recover, undefined)
})

test('invalid audio is a proved pre-dispatch refusal through Control and creates no usage reservation', async t => {
  let requests = 0
  const resolver = {version: 'scope', async use() {return {value: 'controlled-key', version: 'one'}}}
  const resource = new ModelServerTranscription('server', 'transcribe', new ModelServerClient({url: 'http://127.0.0.1:7777', secret: 'KEY'}, resolver, 'one',
    async () => {requests++; throw new Error('No network is permitted for invalid audio')}), 'speech', 'one')
  const history = await History.open(new MemoryStore(), () => 'audio-usage'), usage = new Usage(new State(history), history.revision)
  t.after(() => history.close())
  const catalog = new ModelCatalog([resource], [], usage), {control} = await setup([...catalog.bindings, {
    id: 'invalid-audio', version: 'one', definition: {name: 'invalid_audio', description: 'Controlled invalid segment submission'},
    step: ({state, results}) => state === null
      ? {state: 'waiting', calls: [{target: resource.id, args: {pcm16: 'AA=='}}], consume: []}
      : {state, calls: [], consume: results.map(result => result.id), ...(results[0] ? {result: results[0].outcome} : {})},
  }])
  t.after(() => control.close())
  const id = await control.start('invalid-audio', undefined, [resource.id], limits)
  const outcome = await control.run(id)
  assert.equal(outcome.status, 'failed')
  assert.match(JSON.stringify(outcome), /invalid_audio/)
  assert.equal(requests, 0)
  const observed = await usage.read() as {completed: number; outstanding: number; unknown: number}
  assert.deepEqual([observed.completed, observed.outstanding, observed.unknown], [0, 0, 0])
  assert.equal(control.view(id).calls.some(item => item.outcome === null), false)
})

test('transcription authorization precedes Usage while a missing dispatch outcome retains one uncertain charge', async t => {
  const history = await History.open(new MemoryStore(), () => 'audio-authorization'), state = new State(history)
  t.after(() => history.close())
  const usage = new Usage(state, history.revision)
  let revision = 'one', requests = 0
  const resolver = {version: 'scope', async use() {return {value: 'controlled-key', version: revision}}}
  const resource = new ModelServerTranscription('server', 'transcribe', new ModelServerClient({url: 'http://127.0.0.1:7777', secret: 'KEY'}, resolver, 'one',
    async input => {
      if (String(input).endsWith('/v1/models')) return Response.json({models: [{id: 'speech', revision: 'one', ready: true, operations: [{name: 'transcription'}]}]})
      requests++; throw new Error('Response lost after transcription dispatch')
    }), 'speech', 'one')
  const binding = new ModelCatalog([resource], [], usage).bindings[0]!
  assert.ok('tool' in binding)
  revision = 'two'
  const denied = await binding.tool.execute({pcm16}, call('changed-credential'))
  assert.equal(denied.isError, true); assert.match(JSON.stringify(denied), /connection_unavailable/)
  assert.equal((await usage.read() as {outstanding: number}).outstanding, 0)
  assert.equal(requests, 0)
  revision = 'one'
  await assert.rejects(binding.tool.execute({pcm16}, call('lost-response')), /computation may have run/)
  assert.equal((await usage.read() as {unknown: number}).unknown, 1)
  assert.equal(requests, 1)
  const restored = new ModelCatalog([resource], [], new Usage(state, history.revision)).bindings[0]!
  assert.ok('tool' in restored)
  assert.equal((await restored.tool.execute({pcm16}, call('lost-response'))).isError, true)
  assert.equal(restored.tool.recover, undefined)
  assert.equal(requests, 1, 'Retained usage refuses replay after a missing response')
  resource.close()
  assert.equal((await restored.tool.execute({pcm16}, call('closed'))).isError, true)
  assert.equal((await usage.read() as {unknown: number}).unknown, 1)
})

const textDescriptor: GenerationDescriptor = {connection: 'fixture.text', provider: 'fixture', id: 'text', version: 'one', operation: 'generation',
  input_modalities: ['text'], output_modalities: ['text'], interaction: 'request', context_length: 8192, tools: true, structured_output: false, max_output_tokens: 128,
  settings: {type: 'object', properties: {max_output_tokens: {type: 'integer'}}, additionalProperties: false}, defaults: {max_output_tokens: 128}, pricing: null,
  source: 'Controlled generation', observed_at: '2026-10-05'}
class TextProvider extends ModelProviderComponent {
  describe() {return {models: [textDescriptor], preference: [textDescriptor.connection]}}
  connect() {
    return new ControlledGeneration(textDescriptor, {definition: {name: 'generate', description: 'Controlled Tool caller'}, prepare: input => input,
      execute: async input => {
        const request = input as GenerationInput
        const response: GenerationResult = {status: 'completed', text: 'Transcribed through offered Tool', calls: [], continuation: null, usage: null, metadata: null}
        if (!request.turns.length) {
          assert.deepEqual(request.tools[0]!.input?.required, ['pcm16'])
          return {isError: false, content: {...response, status: 'tool_calls', text: '', calls: [{id: 'audio', name: request.tools[0]!.name, args: {pcm16}}]}}
        }
        assert.match(JSON.stringify(request.turns), /Controlled transcript/)
        return {isError: false, content: response}
      }})
  }
}

test('a packaged transcription owner supplies code and offered Tools through one catalog and retains results after update and removal', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-transcription-package-')), workspace = join(directory, 'workspace')
  await mkdir(workspace)
  let requests = 0
  const server = createServer(async (request, response) => {
    assert.equal(request.headers.authorization, 'Bearer controlled-model-key')
    response.setHeader('content-type', 'application/json')
    if (request.url === '/v1/models') {response.end(JSON.stringify({models: [{id: 'speech', revision: 'one', ready: true, operations: [{name: 'transcription'}]}]})); return}
    const chunks = []; for await (const chunk of request) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString())
    assert.deepEqual(body, {model: 'speech', revision: 'one', operation: 'transcription', input: {pcm16}})
    requests++
    response.end(JSON.stringify({model: 'speech', revision: 'one', operation: 'transcription', output: {samples: 320, text: 'Controlled transcript'}, usage: {audioSeconds: 0.02}}))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const url = 'http://127.0.0.1:' + (server.address() as {port: number}).port, state = join(directory, 'machine')
  const vault = new SecretVault(state + '.secrets'); await vault.set('MODEL', 'controlled-model-key', [url])
  const declaration = join(directory, 'assembly.yaml')
  await writeFile(declaration, stringify({packages: {"berry/vault": {version: "1"}, "fixture": {version: "1"}}, entry: null,
    permissions: ['speech.transcribe', 'fixture.text'], limits: {calls: 12, steps: 24, concurrency: 2, timeout: 10000}}))
  const bytes = await buildAssembly(declaration)
  let storage = new MemoryStore()
  const open = async () => {
    const host = await new HostComponents({workspace, state, environment: {}}, undefined, {packages: [], capabilities: []}, [{targets: [], component: new TextProvider('fixture')}]).open()
    return {host, ...await openAssembly(storage, bytes, host, {}, async () => {throw new Error('Unexpected provider transport')}, host.code)}
  }
  let owner = await open()
  t.after(async () => {await owner.host.close(); await owner.machine.close(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(directory, {recursive: true, force: true})})
  const reopen = async () => {
    const records = await Array.fromAsync(storage.read()); await owner.host.close(); await owner.machine.close()
    storage = new MemoryStore(records); owner = await open()
  }
  const admin = () => owner.host.channels(owner.machine).find(channel => channel.name === 'components')!
  const release = async (version: string) => {
    const memory = new Memory(), root = memory.put({implementation: 'component-v1', dependencies: [], services: {},
      capabilities: {transcribe: {profile: 'inference.transcription.v1', definition: {connection: 'server', model: 'speech', revision: 'one'}}},
      configuration: {type: 'object', properties: {connections: {type: 'object'}}, required: ['connections'], additionalProperties: false}})
    const data = version === 'one'
      ? modelServerPackage({kind: 'external'}, [{capability: 'transcribe', model: 'speech', revision: 'one'}])
      : packageBundle(exportBundle(memory, root), {name: 'independent/audio', version})
    const path = join(directory, version + '.bundle')
    await writeFile(path, data)
    return (await admin().send({action: 'acquire', source: path, integrity: 'sha256:' + createHash('sha256').update(data).digest('hex')}, call('acquire').signal) as {package: {id: string; revision: string}}).package
  }
  const select = async (version: number, pkg: {id: string; revision: string}) => admin().send({id: 'speech', version,
    selection: {package: pkg.id, revision: pkg.revision, enabled: true, configuration: {connections: {server: {url, secret: 'MODEL'}}}}}, call('select').signal)
  await select(0, await release('one')); await reopen()
  const unavailable = (await admin().read(call('inspect').signal) as ComponentSnapshot).activation.bindings.find(item => item.id === 'speech')!
  assert.equal(unavailable.status, 'failed')
  assert.match(unavailable.reason!, /Secret MODEL is unavailable/)
  assert.equal(owner.host.admittedModels(owner.machine).filter(resource => resource instanceof TranscriptionResource).length, 0)
  assert.equal(requests, 0, 'Stored ciphertext alone cannot authorize model dispatch')
  const secrets = owner.host.channels(owner.machine).find(channel => channel.name === 'secrets')!
  const observed = await secrets.read(call('inspect').signal) as SecretsSnapshot
  assert.deepEqual(observed.entries, [])
  const store = observed.stores.find(item => item.id === 'vault')!
  await secrets.send({action: 'bind', name: 'MODEL', store: store.id, identity: store.identity, item: 'MODEL', revision: store.revision}, call('bind').signal)
  await reopen()
  const resources = owner.host.admittedModels(owner.machine).filter(resource => resource instanceof TranscriptionResource)
  assert.equal(resources.length, 1, JSON.stringify(await admin().read(call('inspect').signal)))
  const resource = resources[0]!, original = modelBindingVersion(resource)
  assert.equal(owner.assembly.catalog.resolve({provider: 'speech', id: 'speech'}, {operation: 'transcription'}).resource, resource)
  assert.equal(owner.machine.targets.filter(target => target.id === 'speech.transcribe').length, 1)
  assert.equal(owner.machine.targets.find(target => target.id === 'speech.transcribe')!.version, original)
  assert.deepEqual(owner.machine.state!.keys('machine.services'), [], 'A borrowed server creates no machine-owned service intent')
  const roots: string[] = [], executions: string[] = []
  for (const [name, source] of [
    ['direct', 'language: javascript\ntools: [speech.transcribe]\n---\nexport default (input, tools) => tools["speech.transcribe"](input)'],
    ['offered', 'model: {provider: fixture, id: text}\ntools: [speech.transcribe]\n---\nTranscribe the provided segment.'],
  ]) {
    const bundle = buildComposition([{path: name + '.md', content: `---\nname: ${name}\ndescription: Controlled audio consumer\n${source}`}], name!, [], ['speech.transcribe'])
    const root = await owner.machine.prepare(bundle, ['speech.transcribe', 'fixture.text'])
    const execution = await owner.machine.invoke(root, name!, {pcm16}, {calls: 12, steps: 24, concurrency: 2, deadline: Date.now() + 10000})
    const outcome = await owner.machine.run(execution)
    assert.equal(outcome.status, 'completed', JSON.stringify(outcome))
    assert.match(JSON.stringify(outcome), name === 'direct' ? /Controlled transcript/ : /offered Tool/)
    roots.push(root); executions.push(execution)
  }
  assert.equal(requests, 2)
  const usageKeys = owner.machine.state!.keys('model-usage')
  const receipts = await Promise.all(usageKeys.filter(key => key !== 'total').map(key => owner.machine.state!.get('model-usage', key)))
  assert.equal(receipts.filter(item => (item.value as {connection: string}).connection === 'speech.transcribe').length, 2)
  assert.equal((await owner.assembly.usage.read() as {unpriced: number}).unpriced, 4)
  const outcomes = await Promise.all(executions.map(id => owner.machine.outcome(owner.machine.inspect(id).outcome!)))
  let record = (await admin().read(call('inspect').signal) as ComponentSnapshot).selections.find(item => item.id === 'speech')!
  await select(record.version, await release('two')); await reopen()
  assert.notEqual(owner.machine.targets.find(target => target.id === 'speech.transcribe')!.version, original, 'Changed package release cannot reuse an accepted access identity')
  assert.ok(roots.every(root => owner.machine.installations.find(item => item.root === root)?.available === false))
  assert.deepEqual(await Promise.all(executions.map(id => owner.machine.outcome(owner.machine.inspect(id).outcome!))), outcomes)
  record = (await admin().read(call('inspect').signal) as ComponentSnapshot).selections.find(item => item.id === 'speech')!
  await admin().send({id: 'speech', version: record.version, selection: null}, call('remove').signal); await reopen()
  assert.equal(owner.assembly.catalog.bindings.some(binding => binding.id === 'speech.transcribe'), false)
  assert.deepEqual(await Promise.all(executions.map(id => owner.machine.outcome(owner.machine.inspect(id).outcome!))), outcomes)
  assert.equal(requests, 2, 'Update, removal and reopening never replay an accepted inference')
  const probe = new ModelServerClient({url, secret: 'MODEL'}, vault, (await vault.use('MODEL', url)).version)
  t.after(() => probe.close())
  assert.equal((await probe.catalog(call('observe-after-removal').signal)).length, 1, 'Removing the connector does not stop the independently managed server')
})
