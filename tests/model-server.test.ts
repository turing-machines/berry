import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createServer} from 'node:http'
import {SecretVault} from './fixtures/secrets.ts'
import {ModelServerClient} from '../components/model-server/client.ts'
import {ModelServerTranscription} from '../components/model-server/transcription.ts'
import {modelServerPackage} from '../components/model-server/package.ts'
import {TranscriptionProfile} from '../components/model-server/profile.ts'
import {readComponentPackage} from '../components/package.ts'
import {buildDirectory} from '../adapters/workspace/directory.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {ModelResource, TranscriptionResource} from '../machine/models/resource.ts'
import {validateValue} from '../machine/control/tool-definition.ts'
import {address} from '../machine/memory/value.ts'

test('a model connection refuses changed contracts before dispatch and never retries a missing inference result', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-model-contract-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const vault = new SecretVault(join(directory, 'custody')), url = 'http://127.0.0.1:7777'
  await vault.set('MODEL', 'fixture-key', [url])
  let mode = 'ready', catalogs = 0
  const submissions: unknown[] = [], pcm16 = Buffer.alloc(640).toString('base64')
  const request: typeof fetch = async (input, options) => {
    assert.equal(new Headers(options?.headers).get('authorization'), 'Bearer fixture-key')
    assert.equal(options?.redirect, 'error')
    if (String(input).endsWith('/v1/models')) {
      catalogs++
      return Response.json({models: [{id: 'speech', ready: true, revision: mode === 'changed' ? 'v2' : 'v1', operations: [{name: 'transcription'}]}]})
    }
    submissions.push(JSON.parse(options!.body as string))
    if (mode === 'missing') throw new Error('Connection closed after submission')
    return Response.json({model: 'speech', revision: 'v1', operation: 'transcription',
      output: {samples: mode === 'invalid' ? 321 : 320, text: 'Controlled transcript'}, usage: {audioSeconds: 320 / 16000}})
  }
  const transcription = new ModelServerTranscription('server', 'speech', new ModelServerClient({url, secret: 'MODEL'}, vault, (await vault.use('MODEL', url)).version, request), 'speech', 'v1')
  assert.ok(transcription instanceof ModelResource && transcription instanceof TranscriptionResource)
  assert.equal('context_length' in transcription.descriptor, false)
  const binding = new ModelCatalog([transcription]).bindings[0]!
  assert.ok('tool' in binding)
  const signal = new AbortController().signal
  const transcribe = (pcm16: string) => binding.tool.execute({pcm16}, {id: 'transcription-' + mode, signal})
  assert.deepEqual(await transcribe('AA=='), {isError: true, content: {error: {type: 'invalid_audio',
    message: 'Supply one nonempty mono PCM16 segment of at most 15 seconds at 16000 Hz; segment longer recordings in the composition'}}})
  assert.equal(catalogs, 0, 'Invalid audio is refused without network access')
  mode = 'changed'
  assert.match(JSON.stringify((await transcribe(pcm16)).content), /no computation was submitted/)
  assert.equal(submissions.length, 0)
  mode = 'ready'
  assert.deepEqual(await transcribe(pcm16), {isError: false, content: {model: 'speech', revision: 'v1', samples: 320, text: 'Controlled transcript', usage: {audioSeconds: 0.02}}})
  assert.deepEqual(submissions[0], {model: 'speech', revision: 'v1', operation: 'transcription', input: {pcm16}})
  mode = 'invalid'
  await assert.rejects(transcribe(pcm16), /did not match the submitted segment/)
  mode = 'missing'
  await assert.rejects(transcribe(pcm16), /computation may have run/)
  assert.equal(submissions.length, 3, 'Neither invalid nor missing results are replayed')
})

test('model access pins a gateway mount independently of deployment and retains origin-scoped custody', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-model-route-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const observed: string[] = [], pcm16 = Buffer.alloc(640).toString('base64')
  const server = createServer(async (request, response) => {
    observed.push(request.url!)
    assert.equal(request.headers.authorization, 'Bearer route-key')
    response.setHeader('content-type', 'application/json')
    if (request.url === '/tenant/speech/v1/models') {
      response.end(JSON.stringify({models: [{id: 'speech', ready: true, revision: 'one', operations: [{name: 'transcription'}]}]})); return
    }
    assert.equal(request.url, '/tenant/speech/v1/infer')
    for await (const _ of request) { /* The controlled service consumes one finite request. */ }
    response.end(JSON.stringify({model: 'speech', revision: 'one', operation: 'transcription', output: {samples: 320, text: 'Mounted service'}, usage: {audioSeconds: 0.02}}))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => {server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()))})
  const origin = 'http://127.0.0.1:' + (server.address() as {port: number}).port, vault = new SecretVault(directory)
  await vault.set('MODEL', 'route-key', [origin])
  const credential = (await vault.use('MODEL', origin)).version
  const root = new ModelServerClient({url: origin, secret: 'MODEL'}, vault, credential)
  assert.equal(root.version, address({implementation: 'inference-client-v1', connection: {url: origin, secret: 'MODEL'}, custody: vault.version, credential}),
    'Existing origin-only scopes retain their exact identity')
  const url = origin + '/tenant/speech'
  const client = new ModelServerClient({url: url + '/', secret: 'MODEL'}, vault, credential)
  assert.notEqual(client.version, root.version)
  const peer = new ModelServerClient({url: origin + '/tenant/another', secret: 'MODEL'}, vault, credential)
  assert.notEqual(peer.version, client.version, 'Two routes on one origin are different access scopes')
  const profile = new TranscriptionProfile(), definition = {connection: 'server', model: 'speech', revision: 'one'}
  const instance = await profile.bind({component: 'mounted', id: 'speech', identity: 'exact-installation'}, definition,
    {server: {url, secret: 'MODEL'}}, vault, async () => {})
  t.after(() => instance.close?.())
  assert.deepEqual(profile.credentials(definition, {server: {url, secret: 'MODEL'}}), [{name: 'MODEL', destination: origin}])
  const binding = new ModelCatalog([instance.value as ModelServerTranscription]).bindings[0]!; assert.ok('tool' in binding)
  assert.equal((await binding.tool.execute({pcm16}, {id: 'mounted', signal: AbortSignal.timeout(10000)})).isError, false)
  assert.deepEqual(observed, ['/tenant/speech/v1/models', '/tenant/speech/v1/infer'])
  for (const route of ['https://models.lan/team/asr', 'https://192.168.1.20:8443/asr', 'https://provider.example/accounts/one/asr']) {
    let reads = 0
    const connection = new ModelServerClient({url: route, secret: 'MODEL'}, {version: 'controlled-custody', use: async (_name, destination) => {
      assert.equal(destination, new URL(route).origin); return {version: 'one', value: 'route-key'}
    }}, 'one', async input => {
      assert.equal(String(input), route + '/v1/models'); reads++; return Response.json({models: []})
    })
    await connection.catalog(AbortSignal.timeout(10000)); assert.equal(reads, 1); connection.close()
  }
})

test('the model server is distributed through the ordinary component package with multiple exact capabilities', () => {
  const program = buildDirectory({type: 'directory', children: [{name: 'server.py', value: {type: 'file', executable: false,
    blob: Buffer.from('raise RuntimeError("Controlled package only")').toString('base64')}}]})
  const bytes = modelServerPackage({kind: 'process', program}, [{capability: 'english', model: 'speech-en', revision: 'exact-en'},
    {capability: 'multilingual', model: 'speech-multi', revision: 'exact-multi'}])
  const {descriptor, definition} = readComponentPackage(bytes, [new TranscriptionProfile()])
  assert.equal(descriptor.id, 'berry/model-server')
  assert.deepEqual(descriptor.dependencies, ['computer'])
  assert.deepEqual(descriptor.capabilities, ['english', 'multilingual'])
  assert.ok(definition.implementation === 'component-v1')
  assert.equal((definition.services.server!.configuration as {program: {entry: string}}).program.entry, 'server.py')
  assert.deepEqual(definition.capabilities.multilingual!.definition, {connection: 'server', model: 'speech-multi', revision: 'exact-multi'})
  assert.ok(descriptor.configuration)
  const image = 'example.com/model-server@sha256:' + 'a'.repeat(64)
  const container = readComponentPackage(modelServerPackage({kind: 'container', image}, [{capability: 'transcribe', model: 'speech', revision: 'exact'}]), [new TranscriptionProfile()])
  assert.deepEqual(container.descriptor.dependencies, ['container'])
  assert.ok(container.definition.implementation === 'component-v1')
  assert.deepEqual(container.definition.services.server, {driver: 'container', configuration: {image}})
})

test('external model packages cannot acquire deployment authority through installation settings', () => {
  const models = [{capability: 'transcribe', model: 'speech', revision: 'exact'}]
  const {descriptor, definition} = readComponentPackage(modelServerPackage({kind: 'external'}, models), [new TranscriptionProfile()])
  assert.deepEqual(descriptor.dependencies, [])
  assert.equal(descriptor.presentation?.name, 'Berry Model Server Connection')
  assert.equal(definition.implementation, 'component-v1')
  assert.ok(definition.implementation === 'component-v1')
  assert.deepEqual(definition.services, {})
  assert.equal('service' in definition.capabilities.transcribe!, false)
  const configuration = {connections: {server: {url: 'https://models.example.com', secret: 'MODEL'}}}
  validateValue(configuration, descriptor.configuration!)
  assert.throws(() => validateValue({...configuration, services: {server: {command: ['python']}}}, descriptor.configuration!))
  assert.throws(() => modelServerPackage({kind: 'container', image: 'vendor/model:latest'}, models), /immutable/)
  assert.throws(() => modelServerPackage({kind: 'external', image: 'sha256:' + 'a'.repeat(64)} as never, models), /Select external/)
  assert.throws(() => modelServerPackage({kind: 'external'}, [{...models[0]!, operation: 'embedding'}] as never), /transcription capabilities/)
  assert.throws(() => modelServerPackage({kind: 'external'}, [models[0]!, models[0]!]), /uniquely/)
  assert.throws(() => modelServerPackage({kind: 'external'}, [{...models[0]!, revision: '  '}]), /exact/)
})

test('two borrowed model connections keep independent custody and closing one does not stop their shared server', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-borrowed-model-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const observed: string[] = [], pcm16 = Buffer.alloc(640).toString('base64')
  const server = createServer(async (request, response) => {
    const credential = request.headers.authorization ?? ''
    observed.push(credential + ' ' + request.url)
    response.setHeader('content-type', 'application/json')
    if (!['Bearer first-key', 'Bearer second-key'].includes(credential)) {response.writeHead(401); response.end('{}'); return}
    if (request.url === '/v1/models') {
      response.end(JSON.stringify({models: [{id: 'speech', revision: 'one', ready: true, operations: [{name: 'transcription'}]}]})); return
    }
    if (request.url !== '/v1/infer') {response.writeHead(404); response.end('{}'); return}
    for await (const _ of request) { /* Drain the finite controlled input. */ }
    response.end(JSON.stringify({model: 'speech', revision: 'one', operation: 'transcription',
      output: {samples: 320, text: credential}, usage: {audioSeconds: 0.02}}))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => {server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()))})
  const url = 'http://127.0.0.1:' + (server.address() as {port: number}).port
  const vaults = [new SecretVault(join(directory, 'first')), new SecretVault(join(directory, 'second'))]
  const resources: ModelServerTranscription[] = []
  t.after(() => {for (const resource of resources) resource.close()})
  for (const [index, vault] of vaults.entries()) {
    await vault.set('MODEL', index ? 'second-key' : 'first-key', [url])
    resources.push(new ModelServerTranscription('connection', 'transcribe',
      new ModelServerClient({url, secret: 'MODEL'}, vault, (await vault.use('MODEL', url)).version), 'speech', 'one'))
  }
  assert.notEqual(resources[0]!.identity, resources[1]!.identity, 'The same logical model and endpoint do not merge independent credential scopes')
  const bindings = resources.map(resource => new ModelCatalog([resource]).bindings[0]!)
  const invoke = async (index: number) => {
    const binding = bindings[index]!; assert.ok('tool' in binding)
    return binding.tool.execute({pcm16}, {id: 'use-' + observed.length, signal: AbortSignal.timeout(10000)})
  }
  assert.equal((await invoke(0)).isError, false)
  resources[0]!.close()
  const before = observed.length
  assert.equal((await invoke(0)).isError, true)
  assert.equal(observed.length, before, 'Closed access refuses before any catalog read or computation')
  assert.equal((await invoke(1)).isError, false)
  assert.deepEqual(observed, ['Bearer first-key /v1/models', 'Bearer first-key /v1/infer',
    'Bearer second-key /v1/models', 'Bearer second-key /v1/infer'])
  await vaults[1]!.set('MODEL', 'rotated-key', [url])
  assert.equal((await invoke(1)).isError, true)
  assert.equal(observed.length, 4, 'Credential rotation does not redirect an accepted resource to replacement authority')
})
